import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { type broadcastEvent, subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';
import { startCommitDropProxy } from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * Writes through Run (`providerTabs.execute`): the access mode and the protection refuse before
 * any lease, a write commits once with its receipt and its log row, another Run of its tab and a
 * move of its target wait, an ID the registry no longer keeps answers from its receipt, a lost
 * COMMIT reply is unknown, and a write says what it changed. The admin role makes the schema
 * `sd_route`; the writer role runs every case.
 */

const up = await postgresFixtureUp();
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-wroute-${RUN}-${++operations}`;
const WRITER = FIXTURE_ROLES.writer;
const SERVERS = ['pg15', 'pg18'] as const;

/** The server of the case that runs (both servers run every case). */
let current: (typeof SERVERS)[number] = 'pg18';

async function admin<T>(
  run: (client: pg.Client) => Promise<T>,
  server: (typeof SERVERS)[number] = current
): Promise<T> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const observe = async (sql: string) => admin(async (client) => (await client.query(sql)).rows);

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(
      (client) =>
        client.query(`
DROP SCHEMA IF EXISTS sd_route CASCADE;
CREATE SCHEMA sd_route;
CREATE TABLE sd_route.items (id integer PRIMARY KEY, v integer NOT NULL);
GRANT USAGE, CREATE ON SCHEMA sd_route TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sd_route TO ${WRITER.user};
`),
      server
    );
  }
});

afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin((client) => client.query('DROP SCHEMA IF EXISTS sd_route CASCADE'), server);
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-wroute-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: unknown };

async function profile(
  options: {
    accessMode?: PostgresqlConfig['accessMode'];
    writeProtection?: boolean;
    port?: number;
  } = {}
): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `writes-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: options.writeProtection ? { enabled: true } : null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: options.port ?? FIXTURE_SERVERS[current].port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: options.accessMode ?? 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

function draft(connectionId: string, text: string): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: 'sd_route',
      text,
      parameters: []
    }
  });
}

function execute(
  tab: ProviderQueryTab,
  operationId = nextId(),
  writeReviewToken?: string
): Promise<ProviderRunAnswer> {
  return app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId,
    ...(writeReviewToken ? { writeReviewToken } : {})
  });
}

/** The review a Run's confirm asks for. */
function prepareReview(tab: ProviderQueryTab) {
  return app.caller.providerTabs.prepareWriteReview({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0
  });
}

/** The reason a refused statement carries (`trpc.ts` sends it as `data.reason`). */
const reasonOf = (error: TrpcError) => (error.cause as { reason?: string } | undefined)?.reason;

async function tabResult(tabId: string): Promise<SqlResult | undefined> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error('not a provider tab');
  const result = tab.result;
  if (result && 'unavailable' in result) throw new Error(`unavailable: ${result.unavailable}`);
  return result;
}

const receiptOf = (operationId: string) => app.runtime.writeReceipts.get(operationId);

function logRow(operationId: string) {
  return app.sqlite
    .query('SELECT status, activity_metadata FROM operation_logs WHERE operation_id = ?')
    .get(operationId) as { status: string; activity_metadata: string | null } | null;
}

function watch() {
  const seen: Parameters<typeof broadcastEvent>[0][] = [];
  const stop = subscribe((event) => seen.push(event));
  return { seen, stop };
}

const countOf = async (where: string) =>
  (
    (await observe(`SELECT count(*)::int AS n FROM sd_route.items WHERE ${where}`))[0] as {
      n: number;
    }
  ).n;

/** Waits until the run's statement is active on the server: by its label, never by time. */
async function untilActive(text: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const rows = await observe(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query = '${text.replaceAll("'", "''")}'`
    );
    if ((rows[0] as { n: number }).n > 0) return;
    await Bun.sleep(25);
  }
  throw new Error('the write never became active');
}

describe.skipIf(!up)('a write through Run', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      beforeEach(() => {
        current = server;
      });
      it('a read-only profile refuses a write before any lease; nothing is written', async () => {
        // A read-only profile refuses before any review, also a destructive write.
        for (const text of ['INSERT INTO items VALUES (1, 1)', 'DELETE FROM items']) {
          const tab = await draft(await profile({ accessMode: 'read-only' }), text);
          const operationId = nextId();
          const answer = await execute(tab, operationId);
          expect(answer).toMatchObject({
            status: 'rejected',
            result: {
              status: 'error',
              writeOutcome: 'not-dispatched',
              error: { code: 'WRITE_DISABLED' }
            }
          });
          expect(receiptOf(operationId)).toBeNull();
          expect(await tabResult(tab.id)).toMatchObject({ error: { code: 'WRITE_DISABLED' } });
        }
        expect(await countOf('id = 1')).toBe(0);
        // A read on a read-only profile still runs.
        const read = await draft(
          await profile({ accessMode: 'read-only' }),
          'SELECT count(*) FROM items'
        );
        expect((await execute(read)).status).toBe('success');
      });

      it('commits once, with its receipt, its log row and what it changed', async () => {
        const connectionId = await profile();
        const tab = await draft(
          connectionId,
          'INSERT INTO items VALUES (10, 1), (11, 2) RETURNING id'
        );
        const events = watch();
        const operationId = nextId();
        const answer = await execute(tab, operationId);
        events.stop();
        expect(answer).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', affectedRows: '2', command: 'INSERT' }
        });
        expect(await tabResult(tab.id)).toMatchObject({ operationId, writeOutcome: 'committed' });
        expect(receiptOf(operationId)).toMatchObject({
          phase: 'committed',
          command: 'INSERT',
          affectedRows: '2',
          requesterId: 'user',
          sourceTabId: tab.id
        });
        const row = logRow(operationId);
        expect(row?.status).toBe('success');
        expect(JSON.parse(row?.activity_metadata ?? '{}')).toMatchObject({
          writeOutcome: 'committed',
          counts: { affected: '2' }
        });
        expect(events.seen).toContainEqual({
          type: 'providerData:changed',
          payload: { connectionId, database: FIXTURE_DATABASE, operationId }
        });
        // DML leaves the catalog alone.
        expect(events.seen.some((e) => e.type === 'providerCatalog:invalidate')).toBe(false);
        expect(await countOf('id IN (10, 11)')).toBe(2);
        // The operation turned Cancel off when COMMIT went out.
        expect(app.operationsModel.getAll().find((op) => op.id === operationId)?.cancellable).toBe(
          false
        );
      });

      it('DDL makes the catalog stale', async () => {
        const connectionId = await profile();
        const tab = await draft(connectionId, `CREATE TABLE made_${RUN} (x integer)`);
        const events = watch();
        expect((await execute(tab)).status).toBe('success');
        events.stop();
        expect(events.seen).toContainEqual({
          type: 'providerCatalog:invalidate',
          payload: { connectionId, listing: 'postgresql', parentKey: '', ddl: true }
        });
      });

      it('a destructive write runs only with its review token, once', async () => {
        await admin((client) => client.query('INSERT INTO sd_route.items VALUES (60, 1), (61, 1)'));
        const tab = await draft(await profile(), 'DELETE FROM items');
        // A direct route call without the token runs nothing.
        const bare = await rejection<TrpcError>(execute(tab));
        expect([bare.code, reasonOf(bare)]).toEqual(['BAD_REQUEST', 'write-review-required']);
        expect(app.operationsModel.getAll()).toEqual([]);
        const review = await prepareReview(tab);
        expect(review).toMatchObject({
          text: 'DELETE FROM items',
          command: 'DELETE',
          statementClass: 'dml',
          reasons: ['no-where'],
          writeProtected: false,
          database: FIXTURE_DATABASE,
          schema: 'sd_route'
        });
        const operationId = nextId();
        expect(await execute(tab, operationId, review.token)).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', command: 'DELETE' }
        });
        expect(await countOf('id IN (60, 61)')).toBe(0);
        // The token is spent.
        const again = await rejection<TrpcError>(execute(tab, nextId(), review.token));
        expect([again.code, reasonOf(again)]).toEqual(['BAD_REQUEST', 'write-review-invalid']);
      });

      it('a token does not review another source, revision or tab', async () => {
        const connectionId = await profile();
        const tab = await draft(connectionId, 'DELETE FROM items');
        const review = await prepareReview(tab);
        // A changed source is a new revision: the old token reviews nothing.
        const saved = await app.caller.providerTabs.updateRequest({
          tabId: tab.id,
          expectedRequestRevision: tab.requestRevision,
          request: { ...tab.request, text: 'DELETE FROM items -- other' }
        });
        expect(saved.status).toBe('saved');
        const moved = { ...tab, requestRevision: tab.requestRevision + 1 };
        const stale = await rejection<TrpcError>(execute(moved, nextId(), review.token));
        expect([stale.code, reasonOf(stale)]).toEqual(['BAD_REQUEST', 'write-review-invalid']);
        // A token of one tab does not run another tab's same text.
        const first = await draft(connectionId, 'DELETE FROM items');
        const second = await draft(connectionId, 'DELETE FROM items');
        const own = await prepareReview(first);
        const other = await rejection<TrpcError>(execute(second, nextId(), own.token));
        expect(reasonOf(other)).toBe('write-review-invalid');
        expect(app.operationsModel.getAll()).toEqual([]);
      });

      it('every destructive form names its reasons; a plain write needs no review', async () => {
        const connectionId = await profile();
        const cases: Array<[string, string[]]> = [
          ['UPDATE items SET v = 0', ['no-where']],
          ['TRUNCATE items', ['truncate']],
          ['DROP TABLE items', ['drop']],
          ['DROP TABLE items CASCADE', ['drop', 'cascade']],
          ['ALTER TABLE items DROP COLUMN v', ['drop-column']],
          ['ALTER TABLE items ALTER COLUMN v TYPE bigint', ['alter-column-type']]
        ];
        for (const [text, reasons] of cases) {
          const review = await prepareReview(await draft(connectionId, text));
          const named: string[] = [...review.reasons].sort();
          expect([text, named]).toEqual([text, [...reasons].sort()]);
        }
        const plain = await rejection<TrpcError>(
          prepareReview(await draft(connectionId, 'INSERT INTO items VALUES (70, 1)'))
        );
        expect(plain.code).toBe('BAD_REQUEST');
      });

      it('a protected profile asks before any write, then runs it with the token', async () => {
        const tab = await draft(
          await profile({ writeProtection: true }),
          'INSERT INTO items VALUES (80, 1)'
        );
        const bare = await rejection<TrpcError>(execute(tab));
        expect(reasonOf(bare)).toBe('write-review-required');
        const review = await prepareReview(tab);
        expect(review).toMatchObject({ writeProtected: true, reasons: [], command: 'INSERT' });
        expect((await execute(tab, nextId(), review.token)).result).toMatchObject({
          writeOutcome: 'committed'
        });
        expect(await countOf('id = 80')).toBe(1);
        // A read on a protected profile asks nothing.
        const read = await draft(await profile({ writeProtection: true }), 'SELECT 1');
        expect((await execute(read)).status).toBe('success');
      });

      it('another Run of the tab and a move of its target wait; a text edit saves', async () => {
        const connectionId = await profile();
        const text = 'INSERT INTO items SELECT 20, 1 FROM (SELECT pg_sleep(2)) AS s';
        const tab = await draft(connectionId, text);
        const operationId = nextId();
        const running = execute(tab, operationId);
        await untilActive(text);
        const busy = await rejection<TrpcError>(execute(tab));
        expect([busy.code, busy.message]).toEqual([
          'FORBIDDEN',
          'A write still runs on this tab. Wait until it ends.'
        ]);
        const move = await rejection<TrpcError>(
          app.caller.providerTabs.updateRequest({
            tabId: tab.id,
            expectedRequestRevision: tab.requestRevision,
            request: { ...tab.request, schema: 'public' }
          })
        );
        expect(move.code).toBe('CONFLICT');
        const edit = await app.caller.providerTabs.updateRequest({
          tabId: tab.id,
          expectedRequestRevision: tab.requestRevision,
          request: { ...tab.request, text: `${text} -- edited` }
        });
        expect(edit.status).toBe('saved');
        // The write was not superseded: it commits, and its result is on the tab.
        expect((await running).result).toMatchObject({ writeOutcome: 'committed' });
        expect(await countOf('id = 20')).toBe(1);
      });

      it('a review asked while a write runs on the tab is refused before its token', async () => {
        const text = 'INSERT INTO items SELECT 21, 1 FROM (SELECT pg_sleep(2)) AS s';
        const tab = await draft(await profile({ writeProtection: true }), text);
        const first = await prepareReview(tab);
        const running = execute(tab, nextId(), first.token);
        await untilActive(text);
        const busy = await rejection<TrpcError>(prepareReview(tab));
        expect([busy.code, busy.message]).toEqual([
          'FORBIDDEN',
          'A write still runs on this tab. Wait until it ends.'
        ]);
        expect((await running).result).toMatchObject({ writeOutcome: 'committed' });
        // Once the write ends, the review is issued.
        expect((await prepareReview(tab)).writeProtected).toBe(true);
      });

      it("the review names the statement's target schema, the draft's for a name with none", async () => {
        const connectionId = await profile();
        // The draft's schema is sd_route; nothing runs, so the other schema need not exist.
        const other = await prepareReview(await draft(connectionId, `DELETE FROM other_${RUN}.t`));
        expect(other.schema).toBe(`other_${RUN}`);
        const own = await prepareReview(await draft(connectionId, 'TRUNCATE items'));
        expect(own.schema).toBe('sd_route');
      });

      it('Stop before COMMIT rolls back; the receipt says so', async () => {
        const text = 'INSERT INTO items SELECT 30, 1 FROM (SELECT pg_sleep(5)) AS s';
        const tab = await draft(await profile(), text);
        const operationId = nextId();
        const running = execute(tab, operationId);
        await untilActive(text);
        await app.caller.tab.stopOperation({ operationId });
        expect((await running).result).toMatchObject({
          status: 'cancelled',
          writeOutcome: 'rolled-back'
        });
        expect(receiptOf(operationId)?.phase).toBe('rolled-back');
        expect(await countOf('id = 30')).toBe(0);
      });

      it('an ID the registry no longer keeps answers from its receipt; nothing runs again', async () => {
        const tab = await draft(await profile(), 'INSERT INTO items VALUES (40, 1)');
        const operationId = nextId();
        expect((await execute(tab, operationId)).status).toBe('success');
        // The kept outcome goes, as after five minutes.
        app.runtime.queryRunCoordinator.forgetResults({ tabId: tab.id });
        const again = await execute(tab, operationId);
        expect(again).toMatchObject({
          status: 'success',
          result: { writeOutcome: 'committed', payload: { kind: 'command', command: 'INSERT' } }
        });
        expect(await countOf('id = 40')).toBe(1);
        // Other input under the ID is a conflict.
        const other = await draft(await profile(), 'INSERT INTO items VALUES (41, 1)');
        const error = await rejection<TrpcError>(execute(other, operationId));
        expect(error.code).toBe('CONFLICT');
        expect(await countOf('id = 41')).toBe(0);
      });

      it('a lost COMMIT reply is unknown on the tab, in the receipt and in the log', async () => {
        const proxy = await startCommitDropProxy({
          host: fixtureHost(),
          port: FIXTURE_SERVERS[current].port
        });
        try {
          const connectionId = await profile({ port: proxy.port });
          const tab = await draft(connectionId, 'INSERT INTO items VALUES (50, 1)');
          const events = watch();
          const operationId = nextId();
          const answer = await execute(tab, operationId);
          events.stop();
          expect(proxy.dropped()).toBe(true);
          expect(answer).toMatchObject({
            status: 'unknown',
            result: { writeOutcome: 'unknown', error: { code: 'WRITE_OUTCOME_UNKNOWN' } }
          });
          expect(await tabResult(tab.id)).toMatchObject({ status: 'unknown' });
          expect(receiptOf(operationId)?.phase).toBe('unknown');
          expect(logRow(operationId)?.status).toBe('unknown');
          // An unknown write invalidates as a committed one would.
          expect(events.seen.some((e) => e.type === 'providerData:changed')).toBe(true);
          expect(await countOf('id = 50')).toBe(1);

          // After a restart the draft still says unknown, from its receipt, and nothing ran
          // again.
          const restarted = await createTestApp('pg-wroute-restart', { storePath: app.dbPath });
          try {
            const reopened = await restarted.caller.tab.get({ id: tab.id });
            expect(reopened?.type === 'provider-query' && reopened.result).toMatchObject({
              status: 'unknown',
              writeOutcome: 'unknown'
            });
            expect(restarted.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
            expect(await countOf('id = 50')).toBe(1);
          } finally {
            await restarted.cleanup();
          }
        } finally {
          await proxy.close();
        }
      });
    });
  }
});
