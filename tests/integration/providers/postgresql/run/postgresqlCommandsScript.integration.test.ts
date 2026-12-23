import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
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
 * The commands outside a transaction block in scripts and sessions, on PostgreSQL 15 and 18: Run
 * all in Auto-commit runs VACUUM, ANALYZE and the CONCURRENTLY forms each on its own; a failed
 * CREATE INDEX CONCURRENTLY stops the script with its INVALID index named; Run all in Manual commit
 * runs a script of such commands alone when no transaction is open, and refuses one that would run
 * inside the tab's transaction before anything runs; Stop ends a script's waiting VACUUM FULL. The
 * admin role makes the schema `ud122_scr`; the writer runs every case and owns what it creates.
 */

const up = await postgresFixtureUp();
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-cmds-${RUN}-${++operations}`;
const WRITER = FIXTURE_ROLES.writer;
const SCHEMA = 'ud122_scr';
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

async function observe(server: Server, sql: string): Promise<Record<string, unknown>[]> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

const reset = (server: Server) =>
  observe(
    server,
    `
DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
CREATE SCHEMA ${SCHEMA};
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
ALTER SCHEMA ${SCHEMA} OWNER TO ${WRITER.user};
CREATE TABLE ${SCHEMA}.t AS SELECT g AS id FROM generate_series(1, 100) g;
ALTER TABLE ${SCHEMA}.t OWNER TO ${WRITER.user};
`
  );

afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await observe(server, `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-cmds-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.postgresqlSessions.closeAll();
  app.cleanup();
});

type TrpcError = { code: string; message: string };

async function profile(server: Server): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `cmds-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS[server].port,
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

/** A Run with no review token, as a statement that needs none goes. */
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

interface RunAllOptions {
  session?: boolean;
  onError?: 'stop' | 'continue';
  operationId?: string;
}

/** Run all, after the script's review when it needs one, as the confirm's Execute does. */
async function runAll(
  tab: ProviderQueryTab,
  text: string,
  options: RunAllOptions = {}
): Promise<ProviderRunAnswer> {
  const revision = await save(tab, text);
  const session = options.session ? { session: true } : {};
  const token = await app.caller.providerTabs
    .prepareScriptReview({ ...place(revision, tab.id), ...session })
    .then((review) => review.token)
    .catch(() => undefined);
  return app.caller.providerTabs.executeScript({
    ...place(revision, tab.id),
    operationId: options.operationId ?? nextId(),
    ...session,
    ...(options.onError ? { onError: options.onError } : {}),
    ...(token ? { writeReviewToken: token } : {})
  });
}

const stepsOf = (answer: ProviderRunAnswer) =>
  (answer.result.script?.steps ?? []).map((step) => [step.command, step.status]);

describe.skipIf(!up)('the commands outside a transaction in scripts and sessions', () => {
  for (const server of SERVERS) {
    describe(server, () => {
      beforeEach(async () => {
        await reset(server);
      });

      it('Run all runs VACUUM, ANALYZE and the CONCURRENTLY forms, each on its own', async () => {
        const tab = await draft(await profile(server));
        const answer = await runAll(
          tab,
          [
            'INSERT INTO t SELECT g FROM generate_series(101, 200) g;',
            'VACUUM ANALYZE t;',
            'CREATE INDEX CONCURRENTLY t_id ON t (id);',
            'REINDEX INDEX CONCURRENTLY t_id;',
            'SELECT count(*) AS n FROM t;'
          ].join('\n')
        );
        expect(stepsOf(answer)).toEqual([
          ['INSERT', 'success'],
          ['VACUUM', 'success'],
          ['CREATE INDEX', 'success'],
          ['REINDEX', 'success'],
          ['SELECT', 'success']
        ]);
        const steps = answer.result.script?.steps ?? [];
        expect(steps.slice(1, 4).map((step) => step.writeOutcome)).toEqual([
          'committed',
          'committed',
          'committed'
        ]);
        expect(answer.result.status).toBe('success');
        expect(
          await observe(
            server,
            `SELECT i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 't_id'`
          )
        ).toEqual([{ valid: true }]);
        // The script left no transaction and no session setting behind.
        expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toEqual({
          state: 'none'
        });
      });

      it('a failed CREATE INDEX CONCURRENTLY stops the script and names its INVALID index', async () => {
        const tab = await draft(await profile(server));
        const text = [
          'INSERT INTO t VALUES (1);',
          'CREATE UNIQUE INDEX CONCURRENTLY t_u ON t (id);',
          'VACUUM t;'
        ].join('\n');
        const stopped = await runAll(tab, text);
        expect(stepsOf(stopped)).toEqual([
          ['INSERT', 'success'],
          ['CREATE INDEX', 'unknown'],
          ['VACUUM', 'skipped']
        ]);
        const failed = stopped.result.script?.steps[1];
        expect(failed?.writeOutcome).toBe('unknown');
        expect(failed?.error?.message).toContain(
          `INVALID index ${SCHEMA}.t_u remains. To remove it, run: DROP INDEX CONCURRENTLY IF EXISTS ${SCHEMA}.t_u;`
        );
        // An unknown outcome stops the script even with On error Continue: what stays is unknown.
        await observe(server, `DROP INDEX ${SCHEMA}.t_u`);
        const unknown = await runAll(
          tab,
          ['CREATE UNIQUE INDEX CONCURRENTLY t_u ON t (id);', 'VACUUM t;'].join('\n'),
          { onError: 'continue' }
        );
        expect(stepsOf(unknown)).toEqual([
          ['CREATE INDEX', 'unknown'],
          ['VACUUM', 'skipped']
        ]);
        // A failed VACUUM leaves nothing: it is rolled back, and On error Continue goes on.
        const went = await runAll(tab, ['VACUUM no_such_table;', 'VACUUM t;'].join('\n'), {
          onError: 'continue'
        });
        expect(stepsOf(went)).toEqual([
          ['VACUUM', 'error'],
          ['VACUUM', 'success']
        ]);
        expect(went.result.script?.steps[0]?.writeOutcome).toBe('rolled-back');
      });

      it('Run all in Manual commit runs such a script alone with none open, and refuses one inside the transaction', async () => {
        const tab = await draft(await profile(server));
        // Reads and commands outside a transaction open none. A plain ANALYZE would: it runs in
        // a transaction block, so in Manual commit it waits for the user's commit.
        const alone = await runAll(
          tab,
          'VACUUM t;\nCREATE INDEX CONCURRENTLY t_i ON t (id);\nSELECT count(*) FROM t;',
          { session: true }
        );
        expect(stepsOf(alone)).toEqual([
          ['VACUUM', 'success'],
          ['CREATE INDEX', 'success'],
          ['SELECT', 'success']
        ]);
        expect(alone.result.script?.steps[1]?.writeOutcome).toBe('committed');
        expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toEqual({
          state: 'none'
        });
        // A script that writes opens the tab's transaction, so its VACUUM is refused first.
        const mixed = (await rejection(
          runAll(tab, 'INSERT INTO t VALUES (500);\nVACUUM t;', { session: true })
        )) as TrpcError;
        expect(mixed.code).toBe('BAD_REQUEST');
        expect(mixed.message).toMatch(/cannot run inside a transaction/);
        expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toEqual({
          state: 'none'
        });
        expect(
          await observe(server, `SELECT count(*)::int AS n FROM ${SCHEMA}.t WHERE id = 500`)
        ).toEqual([{ n: 0 }]);
        // With the tab's transaction open, a script of commands alone is refused too.
        await run(tab, 'INSERT INTO t VALUES (501)', { manualCommit: true });
        const open = (await rejection(runAll(tab, 'VACUUM t;', { session: true }))) as TrpcError;
        expect(open.code).toBe('BAD_REQUEST');
        expect(open.message).toMatch(/cannot run inside a transaction/);
        await app.caller.providerTabs.sessionRollback({ tabId: tab.id });
      });

      it("Stop ends a script's waiting VACUUM FULL, and the rest is skipped", async () => {
        const connectionId = await profile(server);
        const holder = await draft(connectionId);
        // Another tab's open transaction holds a lock that VACUUM FULL waits for.
        await run(holder, 'INSERT INTO t VALUES (900)', { manualCommit: true });
        const tab = await draft(connectionId);
        const operationId = nextId();
        const running = runAll(tab, 'VACUUM FULL t;\nANALYZE t;', { operationId });
        for (let i = 0; i < 200; i++) {
          const rows = await observe(
            server,
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query = 'VACUUM FULL t'`
          );
          if ((rows[0] as { n: number }).n > 0) break;
          await Bun.sleep(25);
        }
        await app.caller.tab.stopOperation({ operationId });
        const answer = await running;
        expect(stepsOf(answer)).toEqual([
          ['VACUUM', 'cancelled'],
          ['ANALYZE', 'skipped']
        ]);
        expect(
          await observe(
            server,
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query = 'VACUUM FULL t'`
          )
        ).toEqual([{ n: 0 }]);
        await app.caller.providerTabs.sessionRollback({ tabId: holder.id });
      });
    });
  }
});
