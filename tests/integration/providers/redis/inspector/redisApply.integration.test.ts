import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { PART_EXISTS_TEXT } from '@sidecar/providers/redis/inspector/redisApplyCheck';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * The key inspector's Apply on each fixture server: a plan of each type commits with WATCH and
 * MULTI, and a change by a second client between the read and Apply is a conflict that writes
 * nothing. Every key lives in database 12 under its own prefix and goes after each case; database
 * 13 belongs to the console's write tests. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 12;

let app: TestApp;
const opened: RedisConnection[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-apply-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});
afterAll(() => {
  for (const connection of opened) connection.close();
});

/** A raw admin connection on database 12: the setup, the checks and the second client. */
async function admin(server: RdFixtureServer): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  await connection.call(['SELECT', String(DB)]);
  opened.push(connection);
  return connection;
}

const text = (reply: RedisReply) => (reply.kind === 'null' ? null : replyText(reply));
const b64 = (value: string) => Buffer.from(value).toString('base64');
const reasonOf = (error: TRPCError) => (error.cause as { reason?: string } | undefined)?.reason;

function profile(
  server: RdFixtureServer,
  options: { protect?: boolean; readOnly?: boolean } = {}
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Apply ${server} ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: options.protect === true },
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS.admin.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: options.readOnly ? 'read-only' : 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: { action: 'set', value: RD_FIXTURE_USERS.admin.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

/** A key browser tab on database 12, and its Apply. */
async function browser(
  server: RdFixtureServer,
  options?: { protect?: boolean; readOnly?: boolean }
) {
  const { id } = await app.caller.providerProfiles.create({ profile: profile(server, options) });
  const { tab } = await app.caller.redisTabs.open({ connectionId: id, database: DB });
  return {
    tabId: tab.id,
    apply: (plan: RedisChangePlan, writeReviewToken?: string) =>
      app.caller.redisTabs.applyPlan({
        tabId: tab.id,
        plan,
        operationId: app.runtime.queryRunCoordinator.newOperationId(),
        ...(writeReviewToken === undefined ? {} : { writeReviewToken })
      }),
    prepare: (plan: RedisChangePlan) => app.caller.redisTabs.prepareApply({ tabId: tab.id, plan })
  };
}

describe.skipIf(!up)('the key inspector Apply on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      let other: RedisConnection;
      let prefix: string;
      const key = (name: string) => `${prefix}${name}`;
      beforeAll(async () => {
        raw = await admin(server);
        other = await admin(server);
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });
      beforeEach(() => {
        prefix = `sq02:${Math.random().toString(36).slice(2, 8)}:`;
      });
      afterEach(async () => {
        const page = await raw.call(['SCAN', '0', 'MATCH', `${prefix}*`, 'COUNT', '1000']);
        const keys =
          page.kind === 'array' && page.items[1]?.kind === 'array' ? page.items[1].items : [];
        const names = keys.map((one) => text(one) ?? '');
        if (names.length > 0) await raw.call(['UNLINK', ...names]);
      });
      afterAll(async () => {
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });

      it('hash: a set, an add and a delete in one plan; a field another client set', async () => {
        const b = await browser(server);
        await raw.call(['HSET', key('h'), 'a', '1', 'b', '2']);
        const plan: RedisChangePlan = {
          key: b64(key('h')),
          expect: 'hash',
          type: 'hash',
          fields: [
            { field: b64('a'), before: b64('1'), after: b64('10') },
            { field: b64('b'), before: b64('2'), after: null },
            { field: b64('c'), before: null, after: b64('3') }
          ]
        };
        const done = await b.apply(plan);
        expect(done.state).toBe('committed');
        expect(app.runtime.writeReceipts.get(done.operationId as string)?.phase).toBe('committed');
        const all = await raw.call(['HGETALL', key('h')]);
        const pairs = all.kind === 'map' ? all.entries.map(([f, v]) => [text(f), text(v)]) : [];
        expect(Object.fromEntries(pairs.length > 0 ? pairs : [])).toEqual({ a: '10', c: '3' });
        // The second client sets a while the plan still holds the old value.
        await other.call(['HSET', key('h'), 'a', '99']);
        const stale = await b.apply({
          ...plan,
          fields: [
            { field: b64('a'), before: b64('10'), after: b64('11') },
            { field: b64('c'), before: b64('3'), after: b64('4') }
          ]
        });
        expect(stale).toMatchObject({ state: 'conflict' });
        expect(stale.message).toBe(
          'Another client changed 1 of the 2 values you edited. Nothing was written.'
        );
        expect(text(await raw.call(['HGET', key('h'), 'a']))).toBe('99');
        expect(text(await raw.call(['HGET', key('h'), 'c']))).toBe('3');
        expect(app.runtime.writeReceipts.get(stale.operationId as string)?.phase).toBe(
          'not-dispatched'
        );
      });

      it('a field keeps its TTL after Edit Value; an add of a part that exists', async () => {
        const b = await browser(server);
        await raw.call(['HSET', key('t'), 'a', '1', 'b', '2']);
        // Valkey 8 has no field TTLs: the HPEXPIRE is an error there, and the add case still runs.
        const ttls = await raw.call(['HPEXPIRE', key('t'), '600000', 'FIELDS', '1', 'a']).then(
          () => true,
          () => false
        );
        const done = await b.apply({
          key: b64(key('t')),
          expect: 'hash',
          type: 'hash',
          fields: [{ field: b64('a'), before: b64('1'), after: b64('5') }]
        });
        expect(done.state).toBe('committed');
        expect(text(await raw.call(['HGET', key('t'), 'a']))).toBe('5');
        if (ttls) {
          const left = await raw.call(['HPTTL', key('t'), 'FIELDS', '1', 'a']);
          const ms = left.kind === 'array' && left.items[0] ? Number(text(left.items[0])) : -1;
          expect(ms).toBeGreaterThan(500_000);
        }
        const added = await b.apply({
          key: b64(key('t')),
          expect: 'hash',
          type: 'hash',
          fields: [{ field: b64('b'), before: null, after: b64('9') }]
        });
        expect(added).toMatchObject({ state: 'error', message: PART_EXISTS_TEXT });
        expect(text(await raw.call(['HGET', key('t'), 'b']))).toBe('2');
        await raw.call(['SADD', key('s'), 'm']);
        const member = await b.apply({
          key: b64(key('s')),
          expect: 'set',
          type: 'set',
          members: [{ member: b64('m'), present: false, make: 'add' }]
        });
        expect(member).toMatchObject({ state: 'error', message: PART_EXISTS_TEXT });
      });

      it('list: LSET by index; a push moved the indexes', async () => {
        const b = await browser(server);
        await raw.call(['RPUSH', key('l'), 'a', 'b', 'c']);
        const plan: RedisChangePlan = {
          key: b64(key('l')),
          expect: 'list',
          type: 'list',
          length: '3',
          items: [{ index: '1', before: b64('b'), after: b64('B') }]
        };
        expect((await b.apply(plan)).state).toBe('committed');
        expect(text(await raw.call(['LINDEX', key('l'), '1']))).toBe('B');
        await other.call(['LPUSH', key('l'), 'z']);
        const stale = await b.apply({
          ...plan,
          items: [{ index: '1', before: b64('B'), after: b64('x') }]
        });
        expect(stale.state).toBe('conflict');
        expect(text(await raw.call(['LINDEX', key('l'), '1']))).toBe('a');
        // A push that keeps the same item at the index: only the length shows the move.
        await raw.call(['RPUSH', key('same'), 'a', 'a', 'a']);
        const same: RedisChangePlan = {
          key: b64(key('same')),
          expect: 'list',
          type: 'list',
          length: '3',
          items: [{ index: '1', before: b64('a'), after: b64('b') }]
        };
        await other.call(['LPUSH', key('same'), 'a']);
        expect((await b.apply(same)).state).toBe('conflict');
        expect(text(await raw.call(['LINDEX', key('same'), '1']))).toBe('a');
      });

      it('set: SADD and SREM; a member another client removed', async () => {
        const b = await browser(server);
        await raw.call(['SADD', key('s'), 'm1', 'm2']);
        const plan: RedisChangePlan = {
          key: b64(key('s')),
          expect: 'set',
          type: 'set',
          members: [
            { member: b64('m3'), present: false, make: 'add' },
            { member: b64('m1'), present: true, make: 'remove' }
          ]
        };
        expect((await b.apply(plan)).state).toBe('committed');
        expect(text(await raw.call(['SCARD', key('s')]))).toBe('2');
        await other.call(['SREM', key('s'), 'm2']);
        const stale = await b.apply({
          ...plan,
          members: [{ member: b64('m2'), present: true, make: 'remove' }]
        });
        expect(stale.state).toBe('conflict');
        expect(text(await raw.call(['SISMEMBER', key('s'), 'm3']))).toBe('1');
      });

      it('zset: a score as typed, and inf; a score another client changed', async () => {
        const b = await browser(server);
        await raw.call(['ZADD', key('z'), '1', 'a', '2', 'b']);
        const plan: RedisChangePlan = {
          key: b64(key('z')),
          expect: 'zset',
          type: 'zset',
          members: [
            { member: b64('a'), before: '1', after: '0.10' },
            { member: b64('c'), before: null, after: 'inf' }
          ]
        };
        expect((await b.apply(plan)).state).toBe('committed');
        expect(text(await raw.call(['ZSCORE', key('z'), 'a']))).toBe('0.1');
        expect(text(await raw.call(['ZSCORE', key('z'), 'c']))).toBe('inf');
        await other.call(['ZADD', key('z'), '7', 'b']);
        const stale = await b.apply({
          ...plan,
          members: [{ member: b64('b'), before: '2', after: '3' }]
        });
        expect(stale.state).toBe('conflict');
        expect(text(await raw.call(['ZSCORE', key('z'), 'b']))).toBe('7');
      });

      it('stream: XADD and XDEL; an entry another client deleted', async () => {
        const b = await browser(server);
        await raw.call(['XADD', key('x'), '1-0', 'f', 'v']);
        await raw.call(['XADD', key('x'), '2-0', 'g', 'w']);
        const plan: RedisChangePlan = {
          key: b64(key('x')),
          expect: 'stream',
          type: 'stream',
          add: [{ id: '*', fields: [[b64('n'), b64('new')]] }],
          del: [{ id: '1-0', before: [[b64('f'), b64('v')]] }]
        };
        expect((await b.apply(plan)).state).toBe('committed');
        expect(text(await raw.call(['XLEN', key('x')]))).toBe('2');
        await other.call(['XDEL', key('x'), '2-0']);
        const stale = await b.apply({
          ...plan,
          add: [],
          del: [{ id: '2-0', before: [[b64('g'), b64('w')]] }]
        });
        expect(stale.state).toBe('conflict');
      });

      it('string: SET keeps the TTL; a value another client appended to', async () => {
        const b = await browser(server);
        await raw.call(['SET', key('s'), 'hello', 'EX', '3600']);
        const plan: RedisChangePlan = {
          key: b64(key('s')),
          expect: 'string',
          type: 'string',
          before: b64('hello'),
          after: b64('world')
        };
        expect((await b.apply(plan)).state).toBe('committed');
        expect(text(await raw.call(['GET', key('s')]))).toBe('world');
        expect(Number(text(await raw.call(['PTTL', key('s')])))).toBeGreaterThan(0);
        await other.call(['APPEND', key('s'), '!']);
        const stale = await b.apply({ ...plan, before: b64('world'), after: b64('again') });
        expect(stale.state).toBe('conflict');
        expect(text(await raw.call(['GET', key('s')]))).toBe('world!');
      });

      // Redis 7.4 runs no JSON module in the fixture, so the case skips there.

      it.skipIf(server === 'redis74')(
        'JSON: the whole document; a document another client changed',
        async () => {
          const b = await browser(server);
          await raw.call(['JSON.SET', key('j'), '$', '{"a":1}']);
          const before = text(await raw.call(['JSON.GET', key('j')])) ?? '';
          const type = text(await raw.call(['TYPE', key('j')])) ?? '';
          const plan: RedisChangePlan = {
            key: b64(key('j')),
            expect: type,
            type: 'json',
            before: b64(before),
            after: b64('{"a":2}')
          };
          expect((await b.apply(plan)).state).toBe('committed');
          expect(text(await raw.call(['JSON.GET', key('j'), '$.a']))).toBe('[2]');
          await other.call(['JSON.SET', key('j'), '$.a', '5']);
          const now = text(await raw.call(['JSON.GET', key('j')])) ?? '';
          expect(now).not.toBe(before);
          const stale = await b.apply({ ...plan, before: b64(before), after: b64('{"a":3}') });
          expect(stale.state).toBe('conflict');
          expect(text(await raw.call(['JSON.GET', key('j'), '$.a']))).toBe('[5]');
        }
      );

      it('a key whose type changed, and a key that is gone, write nothing', async () => {
        const b = await browser(server);
        await raw.call(['SET', key('t'), 'v']);
        const changed = await b.apply({
          key: b64(key('t')),
          expect: 'hash',
          type: 'hash',
          fields: [{ field: b64('a'), before: null, after: b64('1') }]
        });
        expect(changed).toMatchObject({
          state: 'changed',
          message: 'This key is now of type string. Nothing was written.'
        });
        const gone = await b.apply({
          key: b64(key('none')),
          expect: 'hash',
          type: 'hash',
          fields: [{ field: b64('a'), before: null, after: b64('1') }]
        });
        expect(gone).toMatchObject({
          state: 'gone',
          message: 'This key no longer exists. Nothing was written.'
        });
        expect(text(await raw.call(['EXISTS', key('none')]))).toBe('0');
      });

      it('a protected profile needs its token; a read-only profile is refused', async () => {
        await raw.call(['SET', key('p'), 'a']);
        const plan: RedisChangePlan = {
          key: b64(key('p')),
          expect: 'string',
          type: 'string',
          before: b64('a'),
          after: b64('b')
        };
        const b = await browser(server, { protect: true });
        expect(reasonOf(await rejection<TRPCError>(b.apply(plan)))).toBe('write-review-required');
        const review = await b.prepare(plan);
        expect(review).toMatchObject({
          writeProtected: true,
          checked: 'values',
          commandNames: ['SET']
        });
        // A token of this plan never reviews another plan of the same key.
        expect(
          reasonOf(await rejection<TRPCError>(b.apply({ ...plan, after: b64('c') }, review.token)))
        ).toBe('write-review-invalid');
        const again = await b.prepare(plan);
        expect((await b.apply(plan, again.token)).state).toBe('committed');
        const readOnly = await browser(server, { readOnly: true });
        expect(await readOnly.apply({ ...plan, before: b64('b'), after: b64('c') })).toEqual({
          state: 'refused',
          message: 'This connection is read-only. Change its access mode to run a write.'
        });
        expect(text(await raw.call(['GET', key('p')]))).toBe('b');
      });
    });
  }
});
