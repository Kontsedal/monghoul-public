import { afterEach, describe, expect, it } from 'bun:test';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { freePort } from '@tests/helpers/servers/privateContainers';
import {
  RD_FIXTURE_USERS,
  RD_ROOT,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  rdEndpoint,
  rdPem,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { redisSeedSha } from '../../../../../scripts/lib/fixtures/redisFixtureControl';

/**
 * Our own Redis client against the fixture's three servers, from source: HELLO 3 with an ACL user
 * and with a password only, a wrong password with no echo, every RESP3 type from the server, bytes
 * that are not UTF-8 through SET, GET, SCAN MATCH and DEL, TLS with the CA, the client certificate
 * and the server name, pipelining, and a close that fails the commands still waiting.
 */

const up = await redisFixtureUp();
const opened: RedisConnection[] = [];

async function open(
  server: RdFixtureServer,
  user: keyof typeof RD_FIXTURE_USERS = 'admin',
  tls = false
): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, user, { tls }), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  opened.push(connection);
  return connection;
}

afterEach(() => {
  for (const connection of opened.splice(0)) connection.close();
});

const bytesOf = (reply: RedisReply) =>
  'bytes' in reply ? Buffer.from(reply.bytes) : Buffer.alloc(0);

const rejection = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('no rejection');
};

describe.skipIf(!up)('our own Redis client on the fixture', () => {
  for (const server of RD_SERVER_NAMES) {
    const spec = RD_SERVERS[server];

    it(`${server}: HELLO 3 names the server and its version; the seed is the files' seed`, async () => {
      const connection = await open(server);
      expect(connection.protocol).toBe(3);
      expect(connection.hello).toMatchObject({
        server: spec.server,
        version: spec.version,
        proto: '3'
      });
      expect(connection.hello['mode']).toBe('standalone');
      await connection.call(['SELECT', '15']);
      const seed = await connection.call(['GET', 'monghoul:fixture:seed']);
      expect(replyText(seed)).toBe(redisSeedSha(RD_ROOT));
      const name = await connection.call(['CLIENT', 'GETNAME']);
      expect(replyText(name)).toBe('monghoul-test');
    });

    it(`${server}: a password alone is the default user's; a wrong one echoes no secret`, async () => {
      const connection = await open(server, 'default');
      expect(replyText(await connection.call(['ACL', 'WHOAMI']))).toBe('default');
      const wrong = await rejection(
        RedisConnection.open(
          { ...rdEndpoint(server, 'reader'), password: 'monghoul-wrong-secret-x1' },
          { connectTimeoutMs: 5000 }
        )
      );
      expect(wrong).toBeInstanceOf(RedisServerError);
      expect((wrong as RedisServerError).prefix).toBe('WRONGPASS');
      expect(wrong.message).not.toContain('monghoul-wrong-secret-x1');
    });

    it(`${server}: every RESP3 type comes as its kind, with numbers as text`, async () => {
      const connection = await open(server);
      const kinds: Record<string, string> = {};
      for (const type of [
        'string',
        'integer',
        'double',
        'bignum',
        'null',
        'array',
        'set',
        'map',
        'verbatim',
        'true',
        'false'
      ]) {
        kinds[type] = (await connection.call(['DEBUG', 'PROTOCOL', type])).kind;
      }
      expect(kinds).toEqual({
        string: 'bulk',
        integer: 'integer',
        double: 'double',
        bignum: 'bignum',
        null: 'null',
        array: 'array',
        set: 'set',
        map: 'map',
        verbatim: 'verbatim',
        true: 'boolean',
        false: 'boolean'
      });
      expect(await connection.call(['DEBUG', 'PROTOCOL', 'bignum'])).toEqual({
        kind: 'bignum',
        text: '1234567999999999999999999999999999999'
      });
      // The attribute stays on its reply; the push frame answers no command and is dropped.
      const attributed = await connection.call(['DEBUG', 'PROTOCOL', 'attrib']);
      expect(attributed.attributes?.length).toBe(1);
      const afterPush = await connection.call(['DEBUG', 'PROTOCOL', 'push']);
      expect(afterPush.kind).toBe('bulk');
      // A score of 17 digits and the seeded counter past 2^53 keep their text.
      await connection.call(['SELECT', '0']);
      expect(await connection.call(['ZSCORE', 'zset:scores', 'top'])).toEqual({
        kind: 'double',
        text: 'inf'
      });
      expect(replyText(await connection.call(['GET', 'str:counter']))).toBe('9007199254740993');
    });

    it(`${server}: a key and a value that are not UTF-8 go through SET, GET, SCAN and DEL as bytes`, async () => {
      const connection = await open(server);
      await connection.call(['SELECT', '2']);
      const key = Buffer.concat([
        Buffer.from(`monghoul-test:${crypto.randomUUID()}:`),
        Buffer.from([0, 0xff, 0xc3, 0x28])
      ]);
      const value = Buffer.from([0xff, 0xfe, 0, 0x0d, 0x0a, 0x80]);
      try {
        await connection.call(['SET', key, value]);
        expect(bytesOf(await connection.call(['GET', key]))).toEqual(value);
        const prefix = key.subarray(0, key.indexOf(0));
        const scan = await connection.call([
          'SCAN',
          '0',
          'MATCH',
          Buffer.concat([prefix, Buffer.from('*')]),
          'COUNT',
          '1000'
        ]);
        const keys = scan.kind === 'array' ? (scan.items[1] as RedisReply) : null;
        expect(keys?.kind === 'array' ? keys.items.map(bytesOf) : []).toContainEqual(key);
      } finally {
        expect(await connection.call(['DEL', key])).toEqual({ kind: 'integer', text: '1' });
      }
      // The seeded key with a NUL and 0xff reads back as its bytes.
      await connection.call(['SELECT', '0']);
      expect(bytesOf(await connection.call(['GET', Buffer.from('bin:\u0000ÿ', 'latin1')]))).toEqual(
        Buffer.from([0xff, 0xfe, 0, 0x62, 0x79, 0x74, 0x65, 0x73])
      );
    });

    it(`${server}: TLS with the fixture CA and the saved host's name; another CA is refused`, async () => {
      const connection = await open(server, 'admin', true);
      expect(replyText(await connection.call(['PING']))).toBe('PONG');
      const base = rdEndpoint(server, 'admin', { tls: true });
      const otherCa = await rejection(
        RedisConnection.open(
          {
            ...base,
            tls: { ...(base.tls as NonNullable<typeof base.tls>), caPem: rdPem('other-ca.crt') }
          },
          { connectTimeoutMs: 5000 }
        )
      );
      expect(otherCa).toBeInstanceOf(RedisConnectionError);
      expect((otherCa as RedisConnectionError).failure).toBe('tls');
      // The certificate must name the saved host, not the address the socket dials.
      const wrongName = await rejection(
        RedisConnection.open(
          { ...base, serverName: 'not-the-server.example' },
          { connectTimeoutMs: 5000 }
        )
      );
      expect((wrongName as RedisConnectionError).failure).toBe('tls');
      // A saved host that is an address sends no SNI, so only the check of the saved host
      // refuses a certificate that names the dialed address but not the saved one.
      const wrongAddress = await rejection(
        RedisConnection.open({ ...base, serverName: '10.9.9.9' }, { connectTimeoutMs: 5000 })
      );
      expect((wrongAddress as RedisConnectionError).failure).toBe('tls');
      // An address the certificate names is taken, though the socket dials another one.
      const named = await RedisConnection.open(
        { ...base, serverName: '::1' },
        { connectTimeoutMs: 5000 }
      );
      opened.push(named);
      expect(replyText(await named.call(['PING']))).toBe('PONG');
      if (spec.clientCertificate) {
        // This server asks for a client certificate: none, and the connection ends.
        const noCertificate = await rejection(
          RedisConnection.open(
            { ...base, tls: { caPem: rdPem('ca.crt'), certPem: null, keyPem: null } },
            { connectTimeoutMs: 5000 }
          )
        );
        expect(noCertificate).toBeInstanceOf(RedisConnectionError);
      }
    });

    it(`${server}: replies come in the order of the commands; a close fails the waiting ones`, async () => {
      const connection = await open(server);
      const [a, b, c] = await Promise.all([
        connection.send(['ECHO', 'one']),
        connection.send(['NOSUCHCOMMAND']),
        connection.send(['ECHO', 'three'])
      ]);
      expect([
        replyText(a as RedisReply),
        (b as RedisReply).kind,
        replyText(c as RedisReply)
      ]).toEqual(['one', 'error', 'three']);
      await connection.call(['SELECT', '2']);
      const blocked = connection.send(['BLPOP', `monghoul-test:never:${crypto.randomUUID()}`, '0']);
      // Let BLPOP reach the server before the close; a PING here would wait behind it.
      await Bun.sleep(100);
      connection.close();
      const ended = await rejection(blocked);
      expect(ended).toBeInstanceOf(RedisConnectionError);
      expect(connection.open).toBe(false);
      expect((await rejection(connection.send(['PING']))).name).toBe('RedisConnectionError');
    });
  }

  it('a port with no server fails to connect, and names no secret', async () => {
    // A port the system gives as free: 56399 is the demo server's once `demo:up` ran.
    const port = await freePort();
    const error = await rejection(
      RedisConnection.open({ ...rdEndpoint('redis74'), port }, { connectTimeoutMs: 3000 })
    );
    expect(error).toBeInstanceOf(RedisConnectionError);
    expect((error as RedisConnectionError).failure).toBe('connect');
    expect(error.message).not.toContain(RD_FIXTURE_USERS.admin.password);
  });
});
