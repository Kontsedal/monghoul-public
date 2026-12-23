import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { readPostgresqlPlan } from '@shared/providers/postgresql/postgresqlPlan';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureServer,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * PostgreSQL's Explain options through `providerTabs.execute` on 15 and 18: VERBOSE, SETTINGS, WAL
 * and TIMING OFF on both, SERIALIZE and MEMORY on 18 and their refusal on 15 before the statement
 * runs, a data change that gets the estimate, an unknown option refused, the server's version
 * through `providerTabs.explainSupport`, and the connection's saved choice. The cases make no
 * object on the fixture.
 */

const up = await postgresFixtureUp();
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-explain-${RUN}-${++operations}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-explain-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const analyze = (...options: string[]): SqlExplainRequest => ({
  mode: 'analyze',
  options: ['ANALYZE', ...options]
});

async function profile(server: FixtureServer, role: 'reader' | 'writer' = 'reader') {
  const login = FIXTURE_ROLES[role];
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: login.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `explain-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: login.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function draft(connectionId: string, text: string): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
}

function explain(
  tab: ProviderQueryTab,
  explainRequest?: SqlExplainRequest,
  operationId = nextId()
): Promise<ProviderRunAnswer> {
  return app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId,
    explain: true,
    ...(explainRequest ? { explainRequest } : {})
  });
}

/** The text the run sent, from its log row. */
function sentText(operationId: string): string {
  const row = app.sqlite
    .query('SELECT provider_request FROM operation_logs WHERE operation_id = ?')
    .get(operationId) as { provider_request: string } | null;
  return JSON.parse(row?.provider_request ?? '{}').text;
}

const READ = 'SELECT id FROM public.write_target WHERE id < 10';

for (const server of ['pg15', 'pg18'] as const) {
  describe.skipIf(!up)(`${server}: the Explain options`, () => {
    it('the support route answers the server version', async () => {
      const tab = await draft(await profile(server), READ);
      const { serverVersion } = await app.caller.providerTabs.explainSupport({ tabId: tab.id });
      expect(Math.floor((serverVersion ?? 0) / 10000)).toBe(server === 'pg15' ? 15 : 18);
    });

    it('VERBOSE, SETTINGS, WAL and TIMING OFF reach the plan', async () => {
      const tab = await draft(await profile(server), READ);
      const operationId = nextId();
      const request = analyze('BUFFERS', 'VERBOSE', 'SETTINGS', 'WAL', 'TIMING OFF');
      const answer = await explain(tab, request, operationId);
      const result = answer.result as SqlResult;
      expect(result.status).toBe('success');
      expect([answer.statement.explain, result.explain]).toEqual([request, request]);
      expect(sentText(operationId)).toBe(
        `EXPLAIN (ANALYZE, BUFFERS, VERBOSE, SETTINGS, WAL, TIMING OFF, FORMAT JSON) ${READ}`
      );
      const plan = readPostgresqlPlan(result)!;
      expect(plan.request).toEqual(request);
      // VERBOSE: the output columns. WAL: the counts on the node. TIMING OFF: rows, no times.
      expect(plan.output ?? plan.children[0]?.output).toBeDefined();
      expect(plan.wal?.records).toBeGreaterThanOrEqual(0);
      expect(plan.actualLoops).toBeGreaterThan(0);
      expect(plan.actualTotalTime).toBeUndefined();
      // SETTINGS: the key is there even when no setting differs; the reader keeps an empty one
      // out, so only the request says it was asked.
      expect(plan.settings === undefined || typeof plan.settings === 'object').toBe(true);
      // PostgreSQL 18 counts the times the WAL buffers were full.
      if (server === 'pg18') expect(plan.wal?.buffersFull).toBeDefined();
      else expect(plan.wal?.buffersFull).toBeUndefined();
    });

    it('SERIALIZE and MEMORY run on 18 and are refused on 15 before the statement runs', async () => {
      const tab = await draft(await profile(server), READ);
      const operationId = nextId();
      const answer = await explain(tab, analyze('SERIALIZE', 'MEMORY'), operationId);
      const result = answer.result as SqlResult;
      if (server === 'pg18') {
        expect(result.status).toBe('success');
        const plan = readPostgresqlPlan(result)!;
        expect(plan.serialization?.format).toBe('text');
        expect(plan.serialization?.timeMs).toBeGreaterThanOrEqual(0);
        expect(plan.planningMemory?.usedKb).toBeGreaterThan(0);
      } else {
        // The version gate refuses it with the version it needs; nothing reached the server.
        expect(result.status).toBe('error');
        expect(result.error?.message).toBe(
          'EXPLAIN option SERIALIZE needs PostgreSQL 17 or later.'
        );
      }
    });

    it('a data change gets the estimate, and an unknown option is refused', async () => {
      const connectionId = await profile(server, 'writer');
      const write = await explain(
        await draft(connectionId, 'DELETE FROM public.write_target WHERE id < 10'),
        analyze('BUFFERS', 'WAL', 'VERBOSE')
      );
      expect((write.result as SqlResult).status).toBe('success');
      expect(write.result.explain).toEqual({ mode: 'estimate', options: ['VERBOSE'] });
      expect(readPostgresqlPlan(write.result)?.actualLoops).toBeUndefined();
      const unknown = await rejection<{ code: string; message: string }>(
        explain(await draft(connectionId, READ), analyze('GENERIC_PLAN'))
      );
      expect(unknown).toMatchObject({
        code: 'BAD_REQUEST',
        message: 'Explain has no option GENERIC_PLAN.'
      });
    });

    it("the connection's saved choice reads back from its UI state", async () => {
      const connectionId = await profile(server);
      const choice = analyze('WAL');
      await app.caller.uiState.setProviderExplain({ connectionId, explain: choice });
      expect((await app.caller.uiState.getProviderState({ connectionId })).explain).toEqual(choice);
      // A profile that is gone takes no choice.
      const gone = await rejection<{ code: string }>(
        app.caller.uiState.setProviderExplain({ connectionId: 'no-such-profile', explain: choice })
      );
      expect(gone.code).toBe('NOT_FOUND');
    });
  });
}
