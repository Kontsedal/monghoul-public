import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type {
  RedisInspectorRead,
  RedisInspectorRequest
} from '@shared/providers/redis/redisInspector';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { SqlCell } from '@shared/providers/tabular';
import type { RedisRead } from '@sidecar/providers/redis/catalog/redisCatalog';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { replyText } from '@sidecar/providers/redis/client/redisReplies';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SEED_TTL_MS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { type RedisLossyProxy, startRedisProxy } from '@tests/helpers/servers/redisLossyProxy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The key inspector's read through the real route on the fixture: every type of the seed on Redis
 * 7.4, Redis 8 and Valkey 8, the scoped and the read-only users, the walk of a 100,000-field hash
 * with no full-key command, a key that is gone or changed, and each reader once more on RESP2 after
 * `HELLO 2` on a raw connection. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';

let app: TestApp;
const opened: RedisConnection[] = [];
const proxies: RedisLossyProxy[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-inspector-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  for (const connection of opened.splice(0)) connection.close();
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
  for (const proxy of proxies.splice(0)) await proxy.close();
});

type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;
const b64 = (key: string | Uint8Array) => Buffer.from(key).toString('base64');
const BIN_KEY = Buffer.from([...Buffer.from('bin:'), 0x00, 0xff]);

function profile(
  server: RdFixtureServer,
  user: RdFixtureUser,
  at: { host: string; port: number } = { host, port: RD_SERVERS[server].port }
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Inspector ${server} ${user} ${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host: at.host,
      port: at.port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: { action: 'set', value: RD_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

/** A route reader of one profile of `server` as `user`. */
async function inspector(
  server: RdFixtureServer,
  user: RdFixtureUser = 'admin',
  at?: { host: string; port: number }
) {
  const { id } = await app.caller.providerProfiles.create({ profile: profile(server, user, at) });
  const read = (key: string | Uint8Array, more: Partial<RedisInspectorRequest> = {}) =>
    app.caller.redisInspector.read({ connectionId: id, database: 0, key: b64(key), ...more });
  return { id, read };
}

/** A raw admin connection, for commands the test sends itself. */
async function admin(server: RdFixtureServer): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  opened.push(connection);
  return connection;
}

const rowsOf = (answer: RedisInspectorRead): SqlCell[][] =>
  answer.state === 'ok' && answer.value.shape === 'table' ? answer.value.table.rows : [];
const columnsOf = (answer: RedisInspectorRead): string[] =>
  answer.state === 'ok' && answer.value.shape === 'table'
    ? answer.value.table.columns.map((column) => column.name)
    : [];
const bulkOf = (answer: RedisInspectorRead): Buffer => {
  if (
    answer.state !== 'ok' ||
    answer.value.shape !== 'reply' ||
    answer.value.reply.kind !== 'bulk'
  ) {
    throw new Error(`not a bulk: ${JSON.stringify(answer).slice(0, 200)}`);
  }
  return Buffer.from(answer.value.reply.bytes.base64, 'base64');
};
const hasFieldTtls = (server: RdFixtureServer) => server !== 'valkey8';
const hasJson = (server: RdFixtureServer) => server !== 'redis74';

describe.skipIf(!up)('the key inspector on the fixture', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      it('strings: exact bytes, the digits of a counter, and str:big in two pages', async () => {
        const { read } = await inspector(server);
        const plain = (await read('str:plain')) as Ok;
        expect(bulkOf(plain).toString()).toBe('hello');
        expect(plain.fact.size).toEqual({ command: 'STRLEN', count: '5' });
        expect(plain.page.next).toBeNull();
        expect(bulkOf(await read('str:counter')).toString()).toBe('9007199254740993');
        expect([...bulkOf(await read(BIN_KEY))]).toEqual([
          0xff,
          0xfe,
          0x00,
          ...Buffer.from('bytes')
        ]);
        expect([...bulkOf(await read(Buffer.from([...Buffer.from('bad:'), 0xc3, 0x28])))]).toEqual([
          ...Buffer.from('invalid '),
          0xc3,
          0x28,
          ...Buffer.from(' utf8')
        ]);
        for (const key of ['emoji:😀', 'a::b', ':lead', 'trail:', 'space key']) {
          expect((await read(key)).state).toBe('ok');
        }
        const first = (await read('str:big')) as Ok;
        expect(first.page).toMatchObject({ kept: 1_048_576, next: '1048576' });
        const second = (await read('str:big', { cursor: '1048576', expect: 'string' })) as Ok;
        expect(second.page).toMatchObject({ kept: 51_424, next: null });
        expect(bulkOf(second).every((byte) => byte === 0x78)).toBe(true);
        for (const key of ['hll:visitors', 'bits:flags']) {
          expect((await read(key)).fact.type).toBe('string');
        }
        const session = (await read('ttl:session')) as Ok;
        expect(Number(session.fact.pttl)).toBeGreaterThan(0);
        expect(Number(session.fact.pttl)).toBeLessThanOrEqual(RD_SEED_TTL_MS);
      });

      it('Check them reads the staged fields only and writes nothing', async () => {
        const { id } = await inspector(server);
        const plan = (before: string) => ({
          type: 'hash' as const,
          key: b64('hash:user'),
          expect: 'hash',
          fields: [
            { field: b64('name'), before: b64(before), after: b64('Grace') },
            { field: b64('nope'), before: null, after: b64('x') }
          ]
        });
        const check = (before: string) =>
          app.caller.redisInspector.checkParts({
            connectionId: id,
            database: 0,
            plan: plan(before)
          });
        expect(await check('Ada')).toEqual({ state: 'same' });
        expect(await check('Bob')).toEqual({
          state: 'conflict',
          message: 'Another client changed 1 of the 2 values you edited.'
        });
        const gone = await app.caller.redisInspector.checkParts({
          connectionId: id,
          database: 0,
          plan: { ...plan('Ada'), key: b64('no:such:key') }
        });
        expect(gone.state).toBe('gone');
        // Nothing was written: the field still reads as the seed has it.
        const { read } = await inspector(server);
        const user = (await read('hash:user')) as Ok;
        expect(new Map(rowsOf(user).map((row) => [row[0], row[1]])).get('name')).toBe('Ada');
      });

      it('hashes: the table, the field TTLs where the server has them', async () => {
        const { read } = await inspector(server);
        const user = (await read('hash:user')) as Ok;
        expect(user.fact.size).toEqual({ command: 'HLEN', count: '3' });
        const byField = new Map(rowsOf(user).map((row) => [row[0], row[1]]));
        expect(byField).toEqual(
          new Map<SqlCell, SqlCell>([
            ['name', 'Ada'],
            ['email', 'ada@example.com'],
            ['visits', '42']
          ])
        );
        if (hasFieldTtls(server)) {
          expect(user.value).toMatchObject({ extra: { fieldTtls: 'read' } });
          const ttl = (await read('hash:fieldttl')) as Ok;
          const ttls = new Map(rowsOf(ttl).map((row) => [row[0], row[2]]));
          expect(Number(ttls.get('a'))).toBeGreaterThan(0);
          expect(ttls.get('b')).toBeNull();
          const plainTtl = (await read('ttl:hash')) as Ok;
          expect(Number(plainTtl.fact.pttl)).toBeGreaterThan(0);
          expect(rowsOf(plainTtl).every((row) => row[2] === null)).toBe(true);
        } else {
          expect(user.value).toMatchObject({ extra: { fieldTtls: 'unavailable' } });
          expect(columnsOf(user)).toEqual(['field', 'value']);
        }
      });

      it('walks hash:big by cursor with no HGETALL or HVALS', async () => {
        // A proxy counts this profile's commands only: the server's INFO commandstats counts
        // every client of the shared fixture.
        const proxy = await startRedisProxy({ host, port: RD_SERVERS[server].port });
        proxies.push(proxy);
        const { read } = await inspector(server, 'admin', { host: '127.0.0.1', port: proxy.port });
        const fields = new Set<SqlCell>();
        let cursor: string | null = '0';
        for (let calls = 0; cursor !== null && calls < 1_000; calls++) {
          const answer = (await read('hash:big', {
            cursor,
            ...(cursor === '0' ? {} : { expect: 'hash' })
          })) as Ok;
          for (const row of rowsOf(answer)) fields.add(row[0] as SqlCell);
          cursor = answer.page.next;
        }
        expect(cursor).toBeNull();
        expect(fields.size).toBe(100_000);
        expect(proxy.commands).toContain('HSCAN');
        expect(proxy.commands.filter((name) => name === 'HGETALL' || name === 'HVALS')).toEqual([]);
      }, 60_000);

      it('lists, sets and sorted sets', async () => {
        const { read } = await inspector(server);
        expect(rowsOf(await read('list:small'))).toEqual([
          ['0', 'a'],
          ['1', 'b'],
          ['2', 'c']
        ]);
        const big = (await read('list:big')) as Ok;
        expect(big.fact.size).toEqual({ command: 'LLEN', count: '100000' });
        expect(big.page).toMatchObject({ kept: 1_000, next: '1000' });
        const last = (await read('list:big', { cursor: '99000', expect: 'list' })) as Ok;
        expect(last.page).toMatchObject({ kept: 1_000, next: null });
        expect(rowsOf(last)[999]).toEqual(['99999', 'item100000']);
        expect(new Set(rowsOf(await read('set:tags')).map((row) => row[0]))).toEqual(
          new Set(['red', 'green', 'blue'])
        );
        const scores = (await read('zset:scores')) as Ok;
        expect(rowsOf(scores).map((row) => row[1])).toEqual([
          'bottom',
          'tenth',
          'one',
          'big',
          'top'
        ]);
        expect(rowsOf(scores).map((row) => row[2])).toEqual([
          '-inf',
          '0.1',
          '1.5',
          rowsOf(scores)[3]?.[2],
          'inf'
        ]);
        // The big score is the server's own text: the one ZSCORE answers.
        const connection = await admin(server);
        const raw = replyText(await connection.call(['ZSCORE', 'zset:scores', 'big']));
        expect(rowsOf(scores)[3]?.[2]).toBe(raw);
        expect((await read('geo:places')).fact.type).toBe('zset');
      });

      it('the stream, its groups and its consumers', async () => {
        const { read } = await inspector(server);
        const events = (await read('stream:events')) as Ok;
        expect(columnsOf(events)).toEqual(['id', 'kind', 'order']);
        expect(rowsOf(events)).toEqual([
          ['1-1', 'created', '1'],
          ['1-2', 'paid', '1'],
          ['1-3', 'shipped', '1']
        ]);
        if (events.value.shape !== 'table') throw new Error('not a table');
        const extra = events.value.extra;
        expect(extra?.groupsState).toBe('read');
        const groups = new Map(extra?.groups?.rows.map((row) => [row[0], row]));
        expect(groups.get('billing')?.slice(1, 3)).toEqual(['1', '2']);
        expect(groups.get('shipping')?.slice(1, 3)).toEqual(['0', '0']);
        expect(extra?.consumers?.rows.map((row) => row.slice(0, 3))).toEqual([
          ['billing', 'worker-1', '2']
        ]);
      });

      it('JSON on the servers with the module; none on Redis 7.4', async () => {
        const { read } = await inspector(server);
        const doc = await read('json:doc');
        if (!hasJson(server)) {
          expect(doc.state).toBe('gone');
          return;
        }
        expect(doc).toMatchObject({ state: 'ok', value: { extra: { jsonType: 'object' } } });
        expect(bulkOf(doc).toString()).toContain('12345678901234567890');
      });

      it('a JSON-like string is a plain bulk with no JSON fields', async () => {
        const connection = await admin(server);
        await connection.call(['SELECT', '14']);
        await connection.call(['SET', 'json:text', '{"a":1}']);
        try {
          const { read } = await inspector(server);
          const answer = await read('json:text', { database: 14 });
          expect(bulkOf(answer).toString()).toBe('{"a":1}');
          expect(
            answer.state === 'ok' && answer.value.shape === 'reply' && answer.value.extra
          ).toBe(undefined);
        } finally {
          await connection.call(['DEL', 'json:text']);
        }
      });

      it('the unknown type: a vector set on Redis 8 only', async () => {
        const { read } = await inspector(server);
        const answer = await read('vset:items');
        if (server !== 'redis8') {
          expect(answer.state).toBe('gone');
          return;
        }
        expect(answer).toMatchObject({
          state: 'ok',
          fact: { type: 'vectorset' },
          value: { shape: 'none', infoCommand: 'VINFO' }
        });
      });

      it('the scoped user: denied outside app:*, ok inside', async () => {
        const { read } = await inspector(server, 'scoped');
        expect((await read('str:plain')).state).toBe('denied');
        expect(bulkOf(await read('app:allowed')).toString()).toBe('the scoped user reads this');
      });

      it('the read-only user reads every type', async () => {
        const { read } = await inspector(server, 'reader');
        for (const key of [
          'str:plain',
          'hash:user',
          'list:small',
          'set:tags',
          'zset:scores',
          'stream:events'
        ]) {
          expect((await read(key)).state).toBe('ok');
        }
        if (hasJson(server)) expect((await read('json:doc')).state).toBe('ok');
      });

      it('changed, gone, a cursor of the wrong type and a database out of range', async () => {
        const { read } = await inspector(server);
        expect(await read('hash:user', { cursor: '5', expect: 'string' })).toMatchObject({
          state: 'changed',
          was: 'string',
          fact: { type: 'hash', size: { command: 'HLEN', count: '3' } }
        });
        expect((await read('nokey:none')).state).toBe('gone');
        expect((await read('hash:user', { cursor: '1-2', expect: 'hash' })).state).toBe('error');
        const out = await rejection<{ code: string; message: string }>(
          read('str:plain', { database: 65_000 })
        );
        expect(out.code).toBe('BAD_REQUEST');
        expect(out.message).toContain('DB index is out of range');
      });

      it('a pinned key goes unavailable after it is deleted and read again', async () => {
        const connection = await admin(server);
        await connection.call(['SELECT', '14']);
        await connection.call(['SET', 'pin:soon', 'x']);
        const { id, read } = await inspector(server);
        const locator = {
          version: 1,
          providerId: 'redis',
          kind: 'key',
          database: 14,
          key: { base64: b64('pin:soon') }
        } as const;
        await app.caller.providerCatalog.redisPin({ connectionId: id, locator });
        const stateOf = async () =>
          (
            (await app.caller.providerCatalog.listPins()).find((pin) => pin.connectionId === id) as
              | { state?: string }
              | undefined
          )?.state;
        await read('pin:soon', { database: 14 });
        expect(await stateOf()).toBe('available');
        await connection.call(['DEL', 'pin:soon']);
        expect((await read('pin:soon', { database: 14 })).state).toBe('gone');
        expect(await stateOf()).toBe('unavailable');
      });

      it('RESP2: each reader gives the same answer after HELLO 2', async () => {
        const three = await admin(server);
        const two = await admin(server);
        await two.call(['HELLO', '2']);
        const readOf =
          (connection: RedisConnection): RedisRead =>
          async (database, commands) =>
            (await connection.pipeline([['SELECT', String(database)], ...commands])).slice(1);
        const keys = [
          'str:plain',
          'hash:user',
          'list:small',
          'set:tags',
          'zset:scores',
          'stream:events',
          ...(hasJson(server) ? ['json:doc'] : []),
          ...(server === 'redis8' ? ['vset:items'] : [])
        ];
        for (const key of keys) {
          const request = { connectionId: 'raw', database: 0, key: b64(key), cursor: '0' };
          const now = () => 0;
          const resp3 = await readRedisKey(readOf(three), request, now);
          const resp2 = await readRedisKey(readOf(two), request, now);
          expect(resp3.state).toBe('ok');
          // The memory and a consumer's idle time move between two reads of a key; the rest,
          // the column type names and the stream info, is the same on both protocols (rd11 N13).
          const same = (answer: RedisInspectorRead) => ({
            ...answer,
            fact: { ...answer.fact, memory: null },
            ...(answer.state === 'ok' && answer.value.shape === 'table'
              ? {
                  value: {
                    ...answer.value,
                    extra: {
                      ...answer.value.extra,
                      consumers: answer.value.extra?.consumers?.rows.map((row) => row.slice(0, 3))
                    }
                  }
                }
              : {})
          });
          expect(same(resp2)).toEqual(same(resp3));
        }
      });
    });
  }
});
