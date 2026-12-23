import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisBulkAction, RedisBulkReview } from '@shared/providers/redis/redisBulk';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { READ_ONLY_TEXT } from '@sidecar/providers/sql/writes/sqlWriteRules';
import { BULK_REVIEW_INVALID_TEXT } from '@sidecar/query/redisTabs/redisBulkRouter';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * The key browser's bulk actions on each fixture server: Delete and Set TTL on selected keys,
 * Delete Keys Matching Pattern with its count first, the token every action needs, a read-only
 * profile refused, NOPERM per key, and the log row. Every key lives in database 6 under a prefix of
 * its own run, and only those keys are written or deleted. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 6;

let app: TestApp;
const opened: RedisConnection[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-bulk-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});
afterAll(() => {
  for (const connection of opened) connection.close();
});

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
const opId = () => `bulk-${Math.random().toString(36).slice(2, 10)}`;

function profile(
  server: RdFixtureServer,
  options: { readOnly?: boolean; protect?: boolean; user?: Exclude<RdFixtureUser, 'default'> } = {}
): RedisProfileInput {
  const user = options.user ?? 'admin';
  return {
    providerId: 'redis',
    name: `Bulk ${server} ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: options.protect === true },
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: options.readOnly ? 'read-only' : 'read-write',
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

async function browser(server: RdFixtureServer, options?: Parameters<typeof profile>[1]) {
  const { id } = await app.caller.providerProfiles.create({ profile: profile(server, options) });
  const { tab } = await app.caller.redisTabs.open({ connectionId: id, database: DB });
  const prepare = (action: RedisBulkAction) =>
    app.caller.redisBulk.prepare({ tabId: tab.id, action, operationId: opId() });
  const run = (action: RedisBulkAction, writeReviewToken?: string) => {
    const operationId = opId();
    return app.caller.redisBulk
      .run({
        tabId: tab.id,
        action,
        operationId,
        ...(writeReviewToken === undefined ? {} : { writeReviewToken })
      })
      .then((summary) => ({ summary, operationId }));
  };
  /** The review, then the run with its token. */
  const confirmAndRun = async (action: RedisBulkAction) => {
    const review = (await prepare(action)) as RedisBulkReview;
    return { review, ...(await run(action, review.token)) };
  };
  return { prepare, run, confirmAndRun };
}

describe.skipIf(!up)('Bulk actions in the key browser on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      let prefix: string;
      const key = (name: string) => `${prefix}${name}`;
      /** Each key this run wrote, by its prefix: the case's own keys only. */
      const unlinkMine = async (mine: string) => {
        let cursor = '0';
        do {
          const page = await raw.call(['SCAN', cursor, 'MATCH', `${mine}*`, 'COUNT', '1000']);
          if (page.kind !== 'array') break;
          cursor = page.items[0] ? replyText(page.items[0]) : '0';
          const keys = page.items[1]?.kind === 'array' ? page.items[1].items : [];
          const names = keys.map((one) => (one.kind === 'bulk' ? one.bytes : new Uint8Array()));
          if (names.length > 0) await raw.call(['UNLINK', ...names]);
        } while (cursor !== '0');
      };
      beforeAll(async () => {
        raw = await admin(server);
      });
      beforeEach(() => {
        prefix = `bulk:${Math.random().toString(36).slice(2, 8)}:`;
      });
      afterEach(async () => {
        await unlinkMine(prefix);
        await unlinkMine(`app:${prefix}`);
      });

      it('deletes the selected keys after the review, counts a gone key, and logs one row', async () => {
        await raw.call(['SET', key('a'), '1']);
        await raw.call(['HSET', key('b'), 'f', 'v']);
        await raw.call(['RPUSH', key('c'), 'x']);
        const keys = ['a', 'b', 'c', 'missing'].map((name) => b64(key(name)));
        const tab = await browser(server);
        const action: RedisBulkAction = { kind: 'delete', keys };
        const missing = await rejection<TRPCError>(tab.run(action));
        expect((missing.cause as { reason?: string } | undefined)?.reason).toBe(
          'write-review-required'
        );
        expect(text(await raw.call(['EXISTS', key('a')]))).toBe('1');
        const { review, summary, operationId } = await tab.confirmAndRun(action);
        expect(review).toMatchObject({
          kind: 'delete',
          keys: 4,
          counted: 'all',
          reasons: ['bulk-delete'],
          writeProtected: false,
          database: String(DB)
        });
        expect(review.sample).toEqual(keys);
        expect(summary).toMatchObject({
          done: 3,
          gone: 1,
          failed: 0,
          reached: 4,
          ended: 'complete'
        });
        expect(text(await raw.call(['EXISTS', key('a'), key('b'), key('c')]))).toBe('0');
        const row = app.sqlite
          .query(
            'SELECT status, category, action, source, activity_metadata FROM operation_logs WHERE operation_id = ?'
          )
          .get(operationId) as Record<string, string>;
        expect(row).toMatchObject({
          status: 'success',
          category: 'mutation',
          action: 'apply',
          source: 'tab'
        });
        const metadata = JSON.parse(row['activity_metadata'] ?? '{}');
        expect(metadata.command).toBe('UNLINK of 4 selected keys');
        expect(metadata.counts).toEqual({ affected: '3' });
        // No key name in the row.
        expect(JSON.stringify(row)).not.toContain(prefix);
      });

      it('sets the TTL of the selected keys; a token never runs another TTL', async () => {
        await raw.call(['SET', key('a'), '1']);
        await raw.call(['SADD', key('b'), 'm']);
        const keys = [b64(key('a')), b64(key('b'))];
        const tab = await browser(server);
        const review = (await tab.prepare({
          kind: 'expire',
          keys,
          seconds: '3600'
        })) as RedisBulkReview;
        const other = await rejection<TRPCError>(
          tab.run({ kind: 'expire', keys, seconds: '60' }, review.token)
        );
        expect(other.message).toBe(BULK_REVIEW_INVALID_TEXT);
        const { summary } = await tab.confirmAndRun({ kind: 'expire', keys, seconds: '3600' });
        expect(summary).toMatchObject({ kind: 'expire', done: 2, ended: 'complete' });
        for (const name of ['a', 'b']) {
          const ttl = Number(text(await raw.call(['TTL', key(name)])));
          expect(ttl).toBeGreaterThan(3500);
          expect(ttl).toBeLessThanOrEqual(3600);
        }
      });

      it('counts the keys of a pattern and type first, then deletes only them', async () => {
        for (let i = 0; i < 1_200; i++) await raw.call(['SET', key(`u:${i}`), String(i)]);
        await raw.call(['HSET', key('u:hash'), 'f', 'v']);
        await raw.call(['SET', key('other'), 'stays']);
        const tab = await browser(server);
        const action: RedisBulkAction = { kind: 'pattern', pattern: key('u:*'), type: 'string' };
        const review = (await tab.prepare(action)) as RedisBulkReview;
        expect(review).toMatchObject({
          kind: 'pattern',
          keys: 1_200,
          counted: 'all',
          reasons: ['pattern-delete']
        });
        expect(review.sample).toHaveLength(5);
        const { summary } = await tab.run(action, review.token);
        expect(summary).toMatchObject({
          kind: 'pattern',
          done: 1_200,
          failed: 0,
          ended: 'complete'
        });
        expect(text(await raw.call(['EXISTS', key('u:0'), key('u:1199')]))).toBe('0');
        expect(text(await raw.call(['TYPE', key('u:hash')]))).toBe('hash');
        expect(text(await raw.call(['GET', key('other')]))).toBe('stays');
        // A pattern that matches nothing asks nothing.
        expect(await tab.prepare({ kind: 'pattern', pattern: key('none:*') })).toEqual({
          kind: 'pattern',
          keys: 0,
          counted: 'all'
        });
      });

      it('a write-protected profile asks with its protection; a read-only one is refused first', async () => {
        await raw.call(['SET', key('a'), '1']);
        const keys = [b64(key('a'))];
        const tab = await browser(server, { protect: true });
        const review = (await tab.prepare({ kind: 'delete', keys })) as RedisBulkReview;
        expect(review.writeProtected).toBe(true);
        const reader = await browser(server, { readOnly: true });
        const refused = await rejection<TRPCError>(reader.prepare({ kind: 'delete', keys }));
        expect([refused.code, refused.message]).toEqual(['FORBIDDEN', READ_ONLY_TEXT]);
        expect(text(await raw.call(['EXISTS', key('a')]))).toBe('1');
      });

      it('NOPERM fails one key and the others go, and the log row is an error', async () => {
        await raw.call(['SET', `app:${key('mine')}`, '1']);
        await raw.call(['SET', key('theirs'), '1']);
        const tab = await browser(server, { user: 'scoped' });
        const keys = [b64(`app:${key('mine')}`), b64(key('theirs'))];
        const { summary, operationId } = await tab.confirmAndRun({ kind: 'delete', keys });
        const row = app.sqlite
          .query('SELECT status, error FROM operation_logs WHERE operation_id = ?')
          .get(operationId) as Record<string, string>;
        expect(row['status']).toBe('error');
        expect(row['error']).toBe('1 key not written (NOPERM).');
        expect(summary).toMatchObject({ done: 1, failed: 1, ended: 'complete' });
        expect(summary.failedKeys).toEqual([{ at: 1, prefix: 'NOPERM' }]);
        expect(text(await raw.call(['EXISTS', key('theirs')]))).toBe('1');
        expect(text(await raw.call(['EXISTS', `app:${key('mine')}`]))).toBe('0');
      });
    });
  }
});
