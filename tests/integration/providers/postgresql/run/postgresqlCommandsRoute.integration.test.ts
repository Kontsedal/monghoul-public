import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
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

/**
 * The PostgreSQL commands through the tab's Run on PostgreSQL 15 and 18: routine development
 * (sequences, types, domains, functions, triggers, rules, CREATE TABLE AS, a materialized view, OR
 * REPLACE) and the maintenance that runs in a transaction block (ANALYZE, REINDEX, REFRESH,
 * CLUSTER). A command with a review reason runs only with its token. VACUUM and the CONCURRENTLY
 * forms run outside a transaction, and a whole-database rewrite stays refused; Manual commit rolls
 * a CREATE back. The admin role makes the schema `ud122_cmd` and lets the writer create in it; the
 * writer runs every case and owns what it creates.
 */

const up = await postgresFixtureUp();
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-cmd-${RUN}-${++operations}`;
const WRITER = FIXTURE_ROLES.writer;
const SCHEMA = 'ud122_cmd';
const SERVERS = ['pg15', 'pg18'] as const;

/** The server of the cases that run now (S7: each case runs on both). */
let current: (typeof SERVERS)[number] = 'pg18';

async function observe(sql: string): Promise<Record<string, unknown>[]> {
  const client = new pg.Client(fixtureConfig(current, 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

const reset = () =>
  observe(`
DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
CREATE SCHEMA ${SCHEMA};
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
ALTER SCHEMA ${SCHEMA} OWNER TO ${WRITER.user};
`);

afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    current = server;
    await observe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-cmd-${Math.random().toString(36).slice(2, 8)}`);
  if (up) await reset();
});
afterEach(async () => {
  await app.runtime.postgresqlSessions.closeAll();
  app.cleanup();
});

type TrpcError = { code: string; message: string };

async function profile(): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `cmd-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS[current].port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

function draft(connectionId: string): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: SCHEMA,
      text: 'SELECT 1',
      parameters: []
    }
  });
}

/** Saves `text` in the tab; answers the saved revision. */
async function save(tab: ProviderQueryTab, text: string): Promise<number> {
  const fresh = (await app.caller.tab.get({ id: tab.id })) as unknown as ProviderQueryTab;
  const saved = await app.caller.providerTabs.updateRequest({
    tabId: tab.id,
    expectedRequestRevision: fresh.requestRevision,
    request: { ...tab.request, text }
  });
  return saved.requestRevision;
}

const place = (revision: number, tabId: string) => ({
  tabId,
  expectedRequestRevision: revision,
  selectionStart: 0,
  selectionEnd: 0,
  cursorOffset: 0
});

/** Runs `text` with the tab's Run, with no review token. */
async function run(
  tab: ProviderQueryTab,
  text: string,
  options: { manualCommit?: boolean } = {}
): Promise<ProviderRunAnswer> {
  const revision = await save(tab, text);
  return app.caller.providerTabs.execute({
    ...place(revision, tab.id),
    operationId: nextId(),
    ...(options.manualCommit ? { manualCommit: true } : {})
  });
}

/** Runs `text` after its review, as the confirm's Execute does; answers the reasons too. */
async function reviewed(
  tab: ProviderQueryTab,
  text: string
): Promise<{ answer: ProviderRunAnswer; reasons: string[] }> {
  const revision = await save(tab, text);
  const review = await app.caller.providerTabs.prepareWriteReview(place(revision, tab.id));
  const answer = await app.caller.providerTabs.execute({
    ...place(revision, tab.id),
    operationId: nextId(),
    writeReviewToken: review.token
  });
  return { answer, reasons: review.reasons };
}

const succeeded = (answer: ProviderRunAnswer) => {
  expect({ status: answer.result.status, error: answer.result.error?.message }).toEqual({
    status: 'success',
    error: undefined
  });
};

describe.skipIf(!up)('the routine development commands through Run', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      beforeAll(() => {
        current = server;
      });
      it('routine development: a sequence, a type, a domain, a function and its trigger', async () => {
        const tab = await draft(await profile());
        for (const text of [
          'CREATE SEQUENCE ticket_no START 100',
          "CREATE TYPE mood AS ENUM ('calm', 'busy')",
          "ALTER TYPE mood ADD VALUE 'idle'",
          'CREATE DOMAIN posint AS integer CHECK (VALUE > 0)',
          `CREATE TABLE jobs (id posint PRIMARY KEY, state mood, no bigint, touched int DEFAULT 0)`,
          `CREATE FUNCTION number_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.no := nextval('${SCHEMA}.ticket_no'); RETURN NEW; END $$`,
          'CREATE TRIGGER number_job BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION number_job()',
          `INSERT INTO jobs (id, state) VALUES (1, 'idle')`,
          "COMMENT ON FUNCTION number_job() IS 'numbers a job'",
          'ALTER SEQUENCE ticket_no INCREMENT BY 10',
          'ALTER FUNCTION number_job() RENAME TO number_each_job'
        ]) {
          succeeded(await run(tab, text));
        }
        expect(await observe(`SELECT id, state::text, no FROM ${SCHEMA}.jobs`)).toEqual([
          { id: 1, state: 'idle', no: '100' }
        ]);
        // The domain's CHECK holds.
        expect((await run(tab, 'INSERT INTO jobs (id) VALUES (0)')).result.status).toBe('error');
      });

      it('CREATE TABLE AS and a materialized view hold the rows of their query; REFRESH and CLUSTER ask first', async () => {
        const tab = await draft(await profile());
        succeeded(
          await run(tab, 'CREATE TABLE src AS SELECT g AS id FROM generate_series(1, 5) g')
        );
        succeeded(await run(tab, 'CREATE INDEX src_id ON src (id)'));
        succeeded(
          await run(tab, 'CREATE MATERIALIZED VIEW big AS SELECT id FROM src WHERE id > 3')
        );
        expect(await observe(`SELECT count(*)::int AS n FROM ${SCHEMA}.big`)).toEqual([{ n: 2 }]);
        succeeded(await run(tab, 'ANALYZE src'));
        succeeded(await run(tab, 'REINDEX TABLE src'));
        succeeded(await run(tab, 'INSERT INTO src VALUES (6)'));
        for (const [text, reason] of [
          ['REFRESH MATERIALIZED VIEW big', 'refresh'],
          ['CLUSTER src USING src_id', 'rewrite'],
          ['CREATE OR REPLACE VIEW tiny AS SELECT id FROM src WHERE id < 2', 'or-replace'],
          ['ALTER SEQUENCE IF EXISTS nothing RESTART', 'sequence-restart']
        ] as const) {
          const error = (await rejection(run(tab, text))) as TrpcError;
          expect({ text, code: error?.code }).toEqual({ text, code: 'BAD_REQUEST' });
          const { answer, reasons } = await reviewed(tab, text);
          succeeded(answer);
          expect(reasons).toContain(reason);
        }
        expect(await observe(`SELECT count(*)::int AS n FROM ${SCHEMA}.big`)).toEqual([{ n: 3 }]);
      });

      it('a whole-database rewrite stays refused', async () => {
        const tab = await draft(await profile());
        for (const text of ['CLUSTER', `REINDEX DATABASE ${FIXTURE_DATABASE}`]) {
          const error = (await rejection(run(tab, text))) as TrpcError;
          expect({ text, code: error?.code }).toEqual({ text, code: 'BAD_REQUEST' });
        }
      });

      it('VACUUM and the CONCURRENTLY forms run outside a transaction, and their receipt says committed', async () => {
        const tab = await draft(await profile());
        succeeded(
          await run(tab, 'CREATE TABLE big AS SELECT g AS id FROM generate_series(1, 200) g')
        );
        succeeded(await run(tab, 'CREATE UNIQUE INDEX big_id ON big (id)'));
        succeeded(await run(tab, 'CREATE MATERIALIZED VIEW m AS SELECT id FROM big'));
        succeeded(await run(tab, 'CREATE UNIQUE INDEX m_id ON m (id)'));
        for (const text of [
          'VACUUM big',
          'VACUUM ANALYZE big',
          'CREATE INDEX CONCURRENTLY big_cc ON big (id)',
          'REINDEX TABLE CONCURRENTLY big',
          `REINDEX SCHEMA ${SCHEMA}`
        ]) {
          const answer = await run(tab, text);
          expect({
            text,
            status: answer.result.status,
            error: answer.result.error?.message
          }).toEqual({
            text,
            status: 'success',
            error: undefined
          });
          expect(answer.result.writeOutcome).toBe('committed');
          expect(answer.result.noTransaction).toBe(true);
          expect(app.runtime.writeReceipts.get(answer.operationId)?.phase).toBe('committed');
        }
        for (const [text, reason] of [
          ['VACUUM FULL big', 'rewrite'],
          ['REFRESH MATERIALIZED VIEW CONCURRENTLY m', 'refresh'],
          ['DROP INDEX CONCURRENTLY big_cc', 'drop']
        ] as const) {
          const { answer, reasons } = await reviewed(tab, text);
          succeeded(answer);
          expect(reasons).toContain(reason);
        }
        expect(
          await observe(
            `SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = '${SCHEMA}' AND indexname = 'big_cc'`
          )
        ).toEqual([{ n: 0 }]);
      });

      it('a failed CREATE INDEX CONCURRENTLY says an INVALID index may remain; the session limits are reset', async () => {
        const tab = await draft(await profile());
        succeeded(await run(tab, 'CREATE TABLE dup (v int)'));
        succeeded(await run(tab, 'INSERT INTO dup VALUES (1), (1)'));
        const failed = await run(tab, 'CREATE UNIQUE INDEX CONCURRENTLY dup_v ON dup (v)');
        expect(failed.result.status).toBe('unknown');
        expect(failed.result.writeOutcome).toBe('unknown');
        // The probe names the index and the DROP that removes it.
        expect(failed.result.error?.message).toContain(
          `INVALID index ${SCHEMA}.dup_v remains. To remove it, run: DROP INDEX CONCURRENTLY IF EXISTS ${SCHEMA}.dup_v;`
        );
        const invalid = await observe(
          `SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid AND c.relname = 'dup_v'`
        );
        expect(invalid).toEqual([{ relname: 'dup_v' }]);
        // A failed VACUUM leaves nothing: it is rolled-back, with the server's message.
        const missing = await run(tab, 'VACUUM no_such_table');
        expect(missing.result).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
        // The next read on a pooled connection has the profile's limits, not the maintenance ones.
        const shown = await run(tab, 'SHOW statement_timeout');
        expect(
          shown.result.payload?.kind === 'tabular' && shown.result.payload.rows[0]?.[0]
        ).not.toBe('3600000');
      });

      it('Stop cancels a waiting VACUUM FULL by its run label', async () => {
        const connectionId = await profile();
        const holder = await draft(connectionId);
        succeeded(await run(holder, 'CREATE TABLE blk (id int)'));
        // Another tab's open transaction holds a lock that VACUUM FULL waits for.
        succeeded(await run(holder, 'INSERT INTO blk VALUES (1)', { manualCommit: true }));
        const tab = await draft(connectionId);
        const text = 'VACUUM FULL blk';
        const revision = await save(tab, text);
        const review = await app.caller.providerTabs.prepareWriteReview(place(revision, tab.id));
        const operationId = nextId();
        const running = app.caller.providerTabs.execute({
          ...place(revision, tab.id),
          operationId,
          writeReviewToken: review.token
        });
        for (let i = 0; i < 200; i++) {
          const rows = await observe(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query = '${text}'`
          );
          if ((rows[0] as { n: number }).n > 0) break;
          await Bun.sleep(25);
        }
        await app.caller.tab.stopOperation({ operationId });
        const answer = await running;
        expect(answer.result).toMatchObject({
          status: 'cancelled',
          writeOutcome: 'rolled-back',
          cancellation: { confirmation: 'server-confirmed' }
        });
        expect(
          await observe(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE query = '${text}' AND state = 'active'`
          )
        ).toEqual([{ n: 0 }]);
        await app.caller.providerTabs.sessionRollback({ tabId: holder.id });
      });

      it('a transaction refuses VACUUM; Manual commit with none open runs it alone', async () => {
        const tab = await draft(await profile());
        succeeded(await run(tab, 'CREATE TABLE v (id int)'));
        succeeded(await run(tab, 'VACUUM v', { manualCommit: true }));
        expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toEqual({
          state: 'none'
        });
        succeeded(await run(tab, 'INSERT INTO v VALUES (1)', { manualCommit: true }));
        const error = (await rejection(run(tab, 'VACUUM v', { manualCommit: true }))) as TrpcError;
        expect(error).toMatchObject({ code: 'BAD_REQUEST' });
        expect(error.message).toMatch(/cannot run inside a transaction/);
      });

      it('in Manual commit a CREATE rolls back with the transaction', async () => {
        const tab = await draft(await profile());
        const created = await run(tab, 'CREATE SEQUENCE kept_back', { manualCommit: true });
        succeeded(created);
        expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toMatchObject({
          state: 'open'
        });
        await app.caller.providerTabs.sessionRollback({ tabId: tab.id });
        expect(
          await observe(
            `SELECT count(*)::int AS n FROM pg_class WHERE relname = 'kept_back' AND relnamespace = '${SCHEMA}'::regnamespace`
          )
        ).toEqual([{ n: 0 }]);
      });
    });
  }
});
