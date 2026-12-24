import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import {
  type RedisReply,
  RespReader,
  replyText
} from '@sidecar/providers/redis/client/redisReplies';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { RD_SEED_TTL_MS } from '@tests/helpers/servers/redisFixture';
import { RESP3_TYPES, redisChecks } from '../../../../../../scripts/harness/redis/checks';
import {
  type ReplyServer,
  SEED_PREFIXES,
  startReplyServer
} from '../../../../../../scripts/harness/redis/reply-server';
import { REDIS_SEED_FILES } from '../../../../../../scripts/lib/fixtures/redisFixtureControl';

/**
 * The Redis reply server: the harness's checks pass against it over plain TCP and TLS, as CI's
 * Windows target runs them; a command with no exact rule answers an unknown command; Stop's
 * commands act as a server's do; and the recordings and the seed formula it reads have not drifted
 * from the harness and the seed.
 */

const ROOT = REPO_ROOT;
const USERS = {
  HARNESS_REDIS_USER: 'reply_admin',
  HARNESS_REDIS_PASSWORD: 'monghoul-fixture-reply-admin',
  HARNESS_REDIS_READER_USER: 'reply_reader',
  HARNESS_REDIS_READER_PASSWORD: 'monghoul-fixture-reply-reader'
};
let server: ReplyServer;
beforeAll(async () => {
  server = await startReplyServer(USERS, { port: 0 });
});
afterAll(() => server.stop());

async function run(env: Record<string, string>): Promise<{ pass: string[]; fail: string[] }> {
  const pass: string[] = [];
  const fail: string[] = [];
  await redisChecks(
    async (group, name, body) => {
      try {
        await body();
        pass.push(`${group} ${name}`);
      } catch (error) {
        fail.push(`${group} ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    () => {},
    { ...USERS, HARNESS_REDIS_REQUIRED: '1', ...env }
  );
  return { pass, fail };
}

const open = (user = USERS.HARNESS_REDIS_USER, password = USERS.HARNESS_REDIS_PASSWORD) =>
  RedisConnection.open(
    {
      dialHost: '127.0.0.1',
      port: server.port,
      serverName: 'localhost',
      tls: null,
      username: user,
      password
    },
    { connectTimeoutMs: 5000 }
  );

describe('the Redis reply server', () => {
  it('passes the fifteen checks over plain TCP and TLS, and thirteen with no TLS', async () => {
    const all = await run({
      HARNESS_REDIS_PORT: String(server.port),
      HARNESS_REDIS_TLS_PORT: String(server.tlsPort),
      HARNESS_REDIS_CA: join(ROOT, 'docker/redis/certs/ca.crt'),
      HARNESS_REDIS_OTHER_CA: join(ROOT, 'docker/redis/certs/other-ca.crt')
    });
    expect(all.fail).toEqual([]);
    expect(all.pass).toHaveLength(15);
    const plain = await run({ HARNESS_REDIS_PORT: String(server.port) });
    expect(plain.fail).toEqual([]);
    expect(plain.pass).toHaveLength(13);
  }, 60_000);

  it('a command with no exact rule answers an unknown command; the reader gets NOPERM', async () => {
    const connection = await open();
    try {
      for (const command of [
        ['FLUSHALL'],
        ['SCAN', '0', 'MATCH', 'user:*'],
        ['SET', 'a', 'b', 'EX', '10'],
        ['DEBUG', 'PROTOCOL', 'false'],
        ['COMMAND', 'INFO', 'GET']
      ]) {
        const reply = await connection.send(command);
        expect(reply.kind).toBe('error');
        expect(replyText(reply)).toStartWith('ERR unknown command');
      }
    } finally {
      connection.close();
    }
    const reader = await open(USERS.HARNESS_REDIS_READER_USER, USERS.HARNESS_REDIS_READER_PASSWORD);
    try {
      const refused = await reader.send(['CONFIG', 'GET', 'databases']);
      expect(replyText(refused)).toStartWith(`NOPERM User ${USERS.HARNESS_REDIS_READER_USER} `);
    } finally {
      reader.close();
    }
    const wrong = await open(USERS.HARNESS_REDIS_READER_USER, 'monghoul-fixture-wrong').catch(
      (error: Error) => error
    );
    expect((wrong as Error).message).toStartWith('WRONGPASS');
  });

  it('a kill from another connection waits behind DEBUG SLEEP inside MULTI', async () => {
    const run = await open();
    const killer = await open();
    try {
      const id = replyText(await run.call(['CLIENT', 'ID']));
      await run.call(['MULTI']);
      await run.call(['DEBUG', 'SLEEP', '0.5']);
      const exec = run.send(['EXEC']);
      await Bun.sleep(30);
      const started = performance.now();
      expect(replyText(await killer.call(['CLIENT', 'KILL', 'ID', id]))).toBe('1');
      expect(performance.now() - started).toBeGreaterThan(400);
      expect((await exec).kind).toBe('array');
    } finally {
      run.close();
      killer.close();
    }
  });
});

describe('the recordings and the seed formula have not drifted', () => {
  const recordings = JSON.parse(
    readFileSync(join(ROOT, 'tests/fixtures/redis/reply-recordings.json'), 'utf8')
  ) as { protocol: Record<string, string>; hello: { head: string; tail: string } };

  const readAll = (bytes: Buffer): RedisReply[] => {
    const reader = new RespReader();
    reader.push(bytes);
    const out: RedisReply[] = [];
    for (let reply = reader.next(); reply; reply = reader.next()) out.push(reply);
    return out;
  };

  it('every DEBUG PROTOCOL type the harness asks for is recorded as one reply of its kind', () => {
    const kinds = RESP3_TYPES.map((type) => {
      const recorded = recordings.protocol[type];
      if (!recorded) throw new Error(`${type} is not recorded`);
      const replies = readAll(Buffer.from(recorded, 'base64'));
      expect(replies).toHaveLength(1);
      return (replies[0] as RedisReply).kind;
    });
    expect(kinds.join(' ')).toBe('bulk integer double bignum null array set map verbatim boolean');
    const attrib = readAll(Buffer.from(recordings.protocol['attrib'] ?? '', 'base64'));
    expect(attrib[0]?.attributes).toHaveLength(1);
    const push = readAll(Buffer.from(recordings.protocol['push'] ?? '', 'base64'));
    // Redis 8 answers the command first and sends the push frame after it.
    expect(push.map((reply) => reply.kind)).toEqual(['bulk', 'push']);
  });

  it('HELLO rebuilt with an id is a map that names the server and its mode', () => {
    const [hello] = readAll(
      Buffer.concat([
        Buffer.from(recordings.hello.head, 'base64'),
        Buffer.from('42'),
        Buffer.from(recordings.hello.tail, 'base64')
      ])
    );
    const pairs = hello?.kind === 'map' ? hello.entries : [];
    const fields = Object.fromEntries(pairs.map(([k, v]) => [replyText(k), replyText(v)]));
    expect(fields).toMatchObject({ server: 'redis', id: '42', mode: 'standalone' });
  });

  it("the seed's last line still makes database 1 by the formula the server copies", () => {
    expect(REDIS_SEED_FILES).toContain('tests/fixtures/redis/seed.redis');
    const lines = readFileSync(join(ROOT, 'tests/fixtures/redis/seed.redis'), 'utf8')
      .trim()
      .split(/\r?\n/);
    expect(lines.at(-2)).toBe('SELECT 1');
    const last = lines.at(-1) ?? '';
    expect(last).toContain(`{${SEED_PREFIXES.map((prefix) => `'${prefix}'`).join(', ')}}`);
    expect(last).toContain(
      "for i = 1, 200000 do redis.call('SET', p[(i % 10) + 1] .. ':' .. i, i)"
    );
  });

  it('every TTL in the seeds is the one the live cases bound, a year', () => {
    const ttls: string[] = [];
    for (const file of REDIS_SEED_FILES) {
      const text = readFileSync(join(ROOT, file), 'utf8');
      for (const match of text.matchAll(/\b(?:EX|EXPIRE \S+|HEXPIRE \S+) ([0-9]+)/g)) {
        ttls.push(match[1] ?? '');
      }
    }
    // ttl:session, ttl:hash, and the field TTL of hash:fieldttl on Redis 7.4 and 8.
    expect(ttls).toEqual(['31536000', '31536000', '31536000', '31536000']);
    expect(Number(ttls[0]) * 1000).toBe(RD_SEED_TTL_MS);
  });
});
