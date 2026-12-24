import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisKeyPlan, RedisNewKey } from '@shared/providers/redis/redisKeyPlans';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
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
 * The key browser's key actions on each fixture server: New key of each type with its TTL, a name
 * that exists refused with the old key as it was, Set TTL, Persist, Rename by RENAMENX and by
 * RENAME after the review, and Delete by UNLINK after the review. Every key lives in database 11
 * under its own prefix and goes after each case. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 11;

let app: TestApp;
const opened: RedisConnection[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-keys-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});
afterAll(() => {
  for (const connection of opened) connection.close();
});

/** A raw admin connection on database 11: the setup and the checks. */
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

function profile(server: RdFixtureServer, options: { protect?: boolean } = {}): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Keys ${server} ${Math.random().toString(36).slice(2, 8)}`,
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
      accessMode: 'read-write',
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

async function browser(server: RdFixtureServer, options?: { protect?: boolean }) {
  const { id } = await app.caller.providerProfiles.create({ profile: profile(server, options) });
  const { tab } = await app.caller.redisTabs.open({ connectionId: id, database: DB });
  return {
    apply: (plan: RedisKeyPlan, writeReviewToken?: string) =>
      app.caller.redisTabs.applyPlan({
        tabId: tab.id,
        plan,
        operationId: app.runtime.queryRunCoordinator.newOperationId(),
        ...(writeReviewToken === undefined ? {} : { writeReviewToken })
      }),
    prepare: (plan: RedisKeyPlan) => app.caller.redisTabs.prepareApply({ tabId: tab.id, plan }),
    /** The inspector's first read of a key, as the window reads it after a rename. */
    read: (key: string) =>
      app.caller.redisInspector.read({ connectionId: id, database: DB, key, cursor: '0' })
  };
}

/** The first part of each type, the type word TYPE answers, and the read of that part. */
const KINDS: {
  content: RedisNewKey;
  type: string;
  read: (key: string) => string[];
  want: string;
}[] = [
  {
    content: { kind: 'string', value: b64('v') },
    type: 'string',
    read: (k) => ['GET', k],
    want: 'v'
  },
  {
    content: { kind: 'list', value: b64('a') },
    type: 'list',
    read: (k) => ['LINDEX', k, '0'],
    want: 'a'
  },
  {
    content: { kind: 'set', member: b64('m') },
    type: 'set',
    read: (k) => ['SISMEMBER', k, 'm'],
    want: '1'
  },
  {
    content: { kind: 'hash', field: b64('f'), value: b64('v') },
    type: 'hash',
    read: (k) => ['HGET', k, 'f'],
    want: 'v'
  },
  {
    content: { kind: 'zset', member: b64('m'), score: '1.5' },
    type: 'zset',
    read: (k) => ['ZSCORE', k, 'm'],
    want: '1.5'
  },
  {
    content: { kind: 'stream', id: '1-1', field: b64('f'), value: b64('v') },
    type: 'stream',
    read: (k) => ['XLEN', k],
    want: '1'
  },
  {
    content: { kind: 'json', value: b64('{"a":1}') },
    type: 'ReJSON-RL',
    read: (k) => ['JSON.GET', k, '$.a'],
    want: '[1]'
  }
];

describe.skipIf(!up)('the key actions on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      let prefix: string;
      /** Redis 7.4 in the fixture has no JSON module. */
      let json = true;
      const key = (name: string) => `${prefix}${name}`;
      const ttl = async (name: string) => Number(text(await raw.call(['TTL', key(name)])));
      beforeAll(async () => {
        raw = await admin(server);
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
        json = await raw.call(['JSON.GET', 'sq03:probe']).then(
          () => true,
          (error: unknown) => !String(error).includes('unknown command')
        );
      });
      beforeEach(() => {
        prefix = `sq03:${Math.random().toString(36).slice(2, 8)}:`;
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

      it('New key of each type with its TTL; a name that exists keeps the old key as it was', async () => {
        const b = await browser(server);
        for (const kind of KINDS) {
          const name = `new:${kind.type}`;
          const plan = (seconds?: string): RedisKeyPlan => ({
            key: b64(key(name)),
            expect: kind.type,
            type: 'create',
            content: kind.content,
            ...(seconds === undefined ? {} : { seconds })
          });
          const done = await b.apply(plan('600'));
          if (kind.type === 'ReJSON-RL' && !json) {
            // No module: the server's command list refuses it, and nothing is sent.
            expect(done).toMatchObject({ state: 'notSent' });
            continue;
          }
          expect([kind.type, done.state, done.message]).toEqual([
            kind.type,
            'committed',
            'The key was created.'
          ]);
          expect(text(await raw.call(['TYPE', key(name)]))).toBe(kind.type);
          expect(text(await raw.call(kind.read(key(name))))).toBe(kind.want);
          const left = await ttl(name);
          expect(left > 590 && left <= 600).toBe(true);
          // The same name again: refused, and the old key keeps its part and its TTL.
          await raw.call(['PERSIST', key(name)]);
          const again = await b.apply(plan('60'));
          expect([kind.type, again.state]).toEqual([kind.type, 'exists']);
          expect(again.message).toBe('A key with this name exists. Nothing was written.');
          expect(await ttl(name)).toBe(-1);
          expect(text(await raw.call(kind.read(key(name))))).toBe(kind.want);
        }
      });

      it('Set TTL and Persist; a Set TTL of a gone key; a Persist with no TTL', async () => {
        const b = await browser(server);
        await raw.call(['HSET', key('h'), 'f', 'v']);
        const at = { key: b64(key('h')), expect: 'hash' };
        expect(await b.apply({ ...at, type: 'expire', seconds: '3600' })).toMatchObject({
          state: 'committed',
          message: 'The TTL was set.'
        });
        expect(await ttl('h')).toBeGreaterThan(3590);
        expect((await b.apply({ ...at, type: 'persist' })).message).toBe('The TTL was removed.');
        expect(await ttl('h')).toBe(-1);
        expect((await b.apply({ ...at, type: 'persist' })).message).toBe(
          'The key had no TTL. The server answered 0.'
        );
        const gone = { key: b64(key('gone')), expect: 'hash' };
        expect((await b.apply({ ...gone, type: 'expire', seconds: '60' })).state).toBe('gone');
        // A key whose type changed since the inspector read it is not touched.
        expect(
          (await b.apply({ ...at, expect: 'string', type: 'expire', seconds: '60' })).state
        ).toBe('changed');
        expect(await ttl('h')).toBe(-1);
      });

      it('Rename: to a free name, the TTL moves; onto a key, RENAMENX stops and RENAME runs after the review', async () => {
        const b = await browser(server);
        await raw.call(['SET', key('a'), 'one', 'EX', '600']);
        await raw.call(['SET', key('taken'), 'two']);
        const at = { key: b64(key('a')), expect: 'string' };
        expect(
          await b.apply({ ...at, type: 'rename', to: b64(key('b')), replace: false })
        ).toMatchObject({ state: 'committed', message: 'The key was renamed.' });
        expect(text(await raw.call(['EXISTS', key('a')]))).toBe('0');
        expect(text(await raw.call(['GET', key('b')]))).toBe('one');
        expect(await ttl('b')).toBeGreaterThan(590);
        const moved = { key: b64(key('b')), expect: 'string' };
        const nx = { ...moved, type: 'rename', to: b64(key('taken')), replace: false } as const;
        expect(await b.apply(nx)).toMatchObject({
          state: 'exists',
          message: 'A key with the new name exists. Nothing was written.'
        });
        expect(text(await raw.call(['GET', key('taken')]))).toBe('two');
        const replace = { ...nx, replace: true };
        expect(reasonOf(await rejection(b.apply(replace)))).toBe('write-review-required');
        const review = await b.prepare(replace);
        expect(review.reasons).toEqual(['rename-existing']);
        expect((await b.apply(replace, review.token)).state).toBe('committed');
        expect(text(await raw.call(['GET', key('taken')]))).toBe('one');
        expect(text(await raw.call(['EXISTS', key('b')]))).toBe('0');
      });

      it("the inspector reads a renamed hash's field TTLs, and Valkey 8's HPTTL refusal is no error", async () => {
        const b = await browser(server);
        // Redis 7.4 and newer keep field TTLs; Valkey 8.1 has no HEXPIRE and no HPTTL.
        const fieldTtls = server !== 'valkey8';
        await raw.call(['HSET', key('h'), 'a', '1', 'b', '2']);
        if (fieldTtls) await raw.call(['HEXPIRE', key('h'), '600', 'FIELDS', '1', 'a']);
        const plan = {
          key: b64(key('h')),
          expect: 'hash',
          type: 'rename',
          replace: false
        } as const;
        expect((await b.apply({ ...plan, to: b64(key('h2')) })).state).toBe('committed');
        const answer = await b.read(b64(key('h2')));
        expect(answer.state).toBe('ok');
        if (answer.state !== 'ok' || answer.value.shape !== 'table') throw new Error('no table');
        const ttls = new Map(answer.value.table.rows.map((row) => [row[0], row[2]]));
        if (fieldTtls) {
          expect(answer.value.extra).toMatchObject({ fieldTtls: 'read' });
          expect(Number(ttls.get('a'))).toBeGreaterThan(590_000);
          expect(ttls.get('b')).toBeNull();
        } else {
          expect(answer.value.extra).toMatchObject({ fieldTtls: 'unavailable' });
          expect(answer.value.table.columns.map((column) => column.name)).toEqual([
            'field',
            'value'
          ]);
        }
      });

      it('Delete: asks, then UNLINK of a big hash; a key already gone answers gone', async () => {
        const b = await browser(server);
        const fields = Array.from({ length: 5000 }, (_, i) => [`f${i}`, 'v']).flat();
        await raw.call(['HSET', key('big'), ...fields]);
        const plan: RedisKeyPlan = { key: b64(key('big')), expect: 'hash', type: 'delete' };
        expect(reasonOf(await rejection(b.apply(plan)))).toBe('write-review-required');
        const review = await b.prepare(plan);
        expect(review).toMatchObject({
          reasons: ['delete-key'],
          checked: 'key',
          text: expect.stringContaining('UNLINK')
        });
        const done = await b.apply(plan, review.token);
        expect(done).toMatchObject({ state: 'committed', message: 'The key was deleted.' });
        expect(app.runtime.writeReceipts.get(done.operationId as string)?.phase).toBe('committed');
        expect(text(await raw.call(['EXISTS', key('big')]))).toBe('0');
        // The key went before the run: the check says so and nothing runs.
        const again = await b.prepare(plan);
        expect((await b.apply(plan, again.token)).state).toBe('gone');
      });

      it('a protected profile asks for a TTL too; the token of one action reviews no other', async () => {
        const b = await browser(server, { protect: true });
        await raw.call(['SET', key('p'), 'v']);
        const expire: RedisKeyPlan = {
          key: b64(key('p')),
          expect: 'string',
          type: 'expire',
          seconds: '60'
        };
        expect(reasonOf(await rejection(b.apply(expire)))).toBe('write-review-required');
        const review = await b.prepare(expire);
        expect(review).toMatchObject({ writeProtected: true, reasons: [], checked: 'key' });
        const persist: RedisKeyPlan = { key: b64(key('p')), expect: 'string', type: 'persist' };
        expect(reasonOf(await rejection(b.apply(persist, review.token)))).toBe(
          'write-review-invalid'
        );
        const fresh = await b.prepare(expire);
        expect((await b.apply(expire, fresh.token)).state).toBe('committed');
        expect(await ttl('p')).toBeGreaterThan(50);
      });
    });
  }
});
