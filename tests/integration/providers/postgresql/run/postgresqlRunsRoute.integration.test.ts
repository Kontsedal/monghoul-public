import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import {
  EXPLAIN_ANALYZE,
  EXPLAIN_ANALYZE_PREFIX,
  EXPLAIN_ESTIMATE,
  EXPLAIN_PREFIX,
  isAnalyzed,
  readPostgresqlPlan
} from '@shared/providers/postgresql/postgresqlPlan';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { type broadcastEvent, subscribe } from '@sidecar/platform/eventBus';
import { runLabelOf } from '@sidecar/providers/postgresql/run/postgresqlRunIdentity';
import { callTool } from '@tests/helpers/app/mcpV2';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureServer,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * `providerTabs.execute` over the fixture: a read and its tab, Explain, every refusal before
 * registration, a repeated operation ID, a superseded run, Stop through both routes, a profile
 * edit during a run, a timeout and the version gate. The cases make no object on the fixture.
 */

const up = await postgresFixtureUp();
// Unique in each process: a stopped run's backend can stay busy after its process ends.
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-route-${RUN}-${++operations}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-runs-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: unknown };

/** The app code and the reason the error formatter would send (`trpc.ts`). */
function codesOf(error: TrpcError): { appCode?: string; reason?: string } {
  const cause = error.cause as { code?: string; reason?: string } | undefined;
  return {
    ...(cause?.code ? { appCode: cause.code } : {}),
    ...(cause?.reason ? { reason: cause.reason } : {})
  };
}

function configOf(server: FixtureServer, over: Partial<PostgresqlConfig> = {}): PostgresqlConfig {
  return {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.reader.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only',
    ...over
  };
}

async function profile(
  options: {
    server?: FixtureServer;
    savePassword?: boolean;
    config?: Partial<PostgresqlConfig>;
    storeResultDocs?: 'on' | 'off';
    /** The writer role: EXPLAIN of a write checks the rights of the write. */
    role?: 'reader' | 'writer';
  } = {}
): Promise<string> {
  const savePassword = options.savePassword ?? true;
  const role = FIXTURE_ROLES[options.role ?? 'reader'];
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `runs-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: options.storeResultDocs ?? null,
      writeProtection: null,
      savePassword,
      config: configOf(options.server ?? 'pg18', { username: role.user, ...options.config }),
      secrets: {
        password: savePassword
          ? { action: 'set', value: role.password, persist: true }
          : { action: 'keep' },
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

function execute(
  tab: ProviderQueryTab,
  over: Partial<Parameters<TestApp['caller']['providerTabs']['execute']>[0]> = {}
): Promise<ProviderRunAnswer> {
  return app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: nextId(),
    ...over
  });
}

async function storedTab(tabId: string): Promise<ProviderQueryTab> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error(`not a provider tab: ${tab?.type}`);
  return tab;
}

/** The tab's result as an envelope; a case that reads one has no unavailable result. */
function resultOf(tab: ProviderQueryTab): SqlResult | undefined {
  const result = tab.result;
  if (result && 'unavailable' in result) throw new Error(`unavailable: ${result.unavailable}`);
  return result;
}

/** Waits until the run's statement is active on its server: by its label, never by time. */
async function untilActive(operationId: string, server: FixtureServer = 'pg18'): Promise<void> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { rows } = await client.query(
        "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND state = 'active' AND query LIKE 'SELECT pg_sleep%'",
        [runLabelOf(operationId)]
      );
      if (rows.length > 0) return;
      await Bun.sleep(20);
    }
    throw new Error(`the run ${operationId} never became active`);
  } finally {
    await client.end();
  }
}

type Event = Parameters<typeof broadcastEvent>[0];

function logRowOf(operationId: string) {
  return app.sqlite
    .query(
      'SELECT status, provider_id, provider_request, category, action, source, origin, error, query_response FROM operation_logs WHERE operation_id = ?'
    )
    .get(operationId) as {
    status: string;
    provider_id: string;
    provider_request: string;
    category: string;
    action: string;
    source: string;
    origin: string;
    error: string | null;
    query_response: string | null;
  } | null;
}

/** The tab's stored result row, as the disk holds it. */
const diskResultOf = (tabId: string): string | undefined =>
  (
    app.sqlite.query('SELECT result FROM tab_results WHERE tab_id = ?').get(tabId) as {
      result: string;
    } | null
  )?.result;

describe.skipIf(!up)('a read through the route', () => {
  it('runs the statement under the caret, publishes it to the tab and logs it', async () => {
    const tab = await draft(await profile(), 'SELECT 1 AS a;\nSELECT 2 AS b, 3 AS c');
    const seen: Event[] = [];
    const stop = subscribe((event) => {
      seen.push(event);
    });
    const operationId = nextId();
    const answer = await execute(tab, { cursorOffset: 20, operationId });
    stop();
    expect(answer).toMatchObject({
      operationId,
      status: 'success',
      result: {
        providerId: 'postgresql',
        operationId,
        status: 'success',
        command: 'SELECT',
        resultLimit: 1000,
        payload: { rows: [['2', '3']] },
        // The read names its place, so a restored result runs it again.
        statement: { sourceStartUtf16: 15, sourceEndUtf16: 36 }
      },
      statement: { sourceStartUtf16: 15, sourceEndUtf16: 36, prefixUtf16: 0 }
    });
    expect(tabularOf(answer.result)?.columns.map((column) => column.name)).toEqual(['b', 'c']);
    // The tab holds the result, and the run's mark is gone.
    const stored = await storedTab(tab.id);
    expect(stored.result).toEqual(answer.result);
    expect(stored.execution).toBeUndefined();
    // The events carry the tab: the start with the mark, the completion with the result.
    const start = seen.find((event) => event.type === 'tab:execute-start');
    const done = seen.find((event) => event.type === 'tab:execute-complete');
    expect(((start?.payload ?? {}) as { tab?: ProviderQueryTab }).tab?.execution?.operationId).toBe(
      operationId
    );
    expect(((done?.payload ?? {}) as { tab?: ProviderQueryTab }).tab?.result).toEqual(
      answer.result
    );
    // One log row, a query of the editor, with the executed text.
    const row = logRowOf(operationId);
    expect(row).toMatchObject({
      status: 'success',
      provider_id: 'postgresql',
      category: 'query',
      action: 'execute',
      source: 'editor'
    });
    expect(JSON.parse(row?.provider_request ?? '{}').text).toBe('SELECT 2 AS b, 3 AS c');
    // A read is one root of the activity log, with no parent and no child. The
    // open of its cold profile is its one `connection` child.
    const tree = app.sqlite
      .query(
        "SELECT COUNT(*) AS n, MAX(parent_operation_id) AS parent FROM operation_logs WHERE (operation_id = ? OR parent_operation_id = ?) AND category <> 'connection'"
      )
      .get(operationId, operationId) as { n: number; parent: string | null };
    expect(tree).toEqual({ n: 1, parent: null });
    const opens = app.sqlite
      .query(
        "SELECT action FROM operation_logs WHERE parent_operation_id = ? AND category = 'connection'"
      )
      .all(operationId);
    expect(opens).toEqual([{ action: 'open' }]);
    expect(app.operationsModel.getAll().find((op) => op.id === operationId)?.status).toBe(
      'completed'
    );
  });

  it('runs a selection, with the call cap or the profile cap', async () => {
    const tab = await draft(await profile(), 'SELECT generate_series(1, 30) AS n');
    const capped = await execute(tab, { selectionEnd: 34, resultLimit: 5 });
    expect(tabularOf(capped.result)?.rows).toHaveLength(5);
    expect(capped.result.resultLimit).toBe(5);
    const whole = await execute(tab, { selectionEnd: 34 });
    expect(tabularOf(whole.result)?.rows).toHaveLength(30);
    expect(whole.result.resultLimit).toBe(1000);
  });

  it('Explain of a read runs EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) before it, and says where it sits', async () => {
    const tab = await draft(await profile(), '  SELECT 1 AS a  ');
    const operationId = nextId();
    const answer = await execute(tab, { cursorOffset: 3, explain: true, operationId });
    expect(answer.status).toBe('success');
    expect(answer.result.command).toBe('EXPLAIN');
    expect(answer.result.statementClass).toBe('read');
    // A plan is not the tab's text: its result names no place.
    expect(answer.result.statement).toBeUndefined();
    // The last statement runs to the end of the text, its trailing spaces too.
    expect(answer.statement).toEqual({
      sourceStartUtf16: 2,
      sourceEndUtf16: 17,
      prefixUtf16: EXPLAIN_ANALYZE_PREFIX.length,
      explain: EXPLAIN_ANALYZE
    });
    // The result names the request too, so the plan view reads it.
    expect(answer.result.explain).toEqual(EXPLAIN_ANALYZE);
    expect(JSON.parse(logRowOf(operationId)?.provider_request ?? '{}').text).toBe(
      'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT 1 AS a  '
    );
    // One row of one json column, the plan, with the actual numbers.
    const payload = tabularOf(answer.result)!;
    expect(payload.columns.map((c) => [c.name, c.category])).toEqual([['QUERY PLAN', 'json']]);
    const plan = readPostgresqlPlan(answer.result);
    expect(plan?.nodeType).toBe('Result');
    expect(plan && isAnalyzed(plan)).toBe(true);
    expect(plan?.actualRows).toBe(1);
    // The saved source does not change.
    expect((await storedTab(tab.id)).request.text).toBe('  SELECT 1 AS a  ');
  });

  for (const server of ['pg15', 'pg18'] as const) {
    it(`${server}: Explain of a read runs ANALYZE, and of a data change the plain EXPLAIN, which runs nothing`, async () => {
      const connectionId = await profile({ server, role: 'writer' });
      const read = await execute(
        await draft(connectionId, 'SELECT id FROM public.write_target WHERE id < 10'),
        { explain: true }
      );
      expect(read.statement.prefixUtf16).toBe(EXPLAIN_ANALYZE_PREFIX.length);
      expect([read.statement.explain, read.result.explain]).toEqual([
        EXPLAIN_ANALYZE,
        EXPLAIN_ANALYZE
      ]);
      const readPlan = readPostgresqlPlan(read.result);
      expect(readPlan && isAnalyzed(readPlan)).toBe(true);
      // BUFFERS gives the blocks of each node and of the planning.
      expect(readPlan?.buffers?.sharedHit).toBeGreaterThanOrEqual(0);
      expect(readPlan?.children[0]?.buffers ?? readPlan?.buffers).toBeDefined();
      expect(readPlan?.request).toEqual(EXPLAIN_ANALYZE);
      // An Estimate request: the plain EXPLAIN, so the read does not run.
      const estimated = await execute(
        await draft(connectionId, 'SELECT id FROM public.write_target WHERE id < 10'),
        { explain: true, explainRequest: EXPLAIN_ESTIMATE }
      );
      expect(estimated.statement.prefixUtf16).toBe(EXPLAIN_PREFIX.length);
      expect([estimated.statement.explain, estimated.result.explain]).toEqual([
        EXPLAIN_ESTIMATE,
        EXPLAIN_ESTIMATE
      ]);
      const estimatedPlan = readPostgresqlPlan(estimated.result);
      expect(estimatedPlan && isAnalyzed(estimatedPlan)).toBe(false);

      const count = async () => {
        const client = new pg.Client(fixtureConfig(server, 'admin'));
        await client.connect();
        try {
          return (await client.query('SELECT count(*)::int AS n FROM public.write_target')).rows[0]
            .n as number;
        } finally {
          await client.end();
        }
      };
      const before = await count();
      const operationId = nextId();
      const write = await execute(
        await draft(connectionId, 'DELETE FROM public.write_target WHERE id < 10'),
        { explain: true, operationId }
      );
      expect(write.status).toBe('success');
      expect(write.result.statementClass).toBe('read');
      expect(write.statement.prefixUtf16).toBe(EXPLAIN_PREFIX.length);
      expect(write.result.explain).toEqual(EXPLAIN_ESTIMATE);
      expect(JSON.parse(logRowOf(operationId)?.provider_request ?? '{}').text).toBe(
        'EXPLAIN (FORMAT JSON) DELETE FROM public.write_target WHERE id < 10'
      );
      const writePlan = readPostgresqlPlan(write.result);
      expect(writePlan).toMatchObject({ nodeType: 'ModifyTable', operation: 'Delete' });
      expect(writePlan && isAnalyzed(writePlan)).toBe(false);
      expect(await count()).toBe(before);
    });
  }

  it('a typed EXPLAIN ANALYZE of a SELECT runs as a read; of a write it is refused', async () => {
    const connectionId = await profile();
    const typed = await execute(
      await draft(connectionId, 'EXPLAIN (ANALYZE, FORMAT JSON) SELECT 1')
    );
    expect(typed.status).toBe('success');
    expect(typed.statement.prefixUtf16).toBe(0);
    expect(readPostgresqlPlan(typed.result)?.actualRows).toBe(1);
    const error = await rejection<TrpcError>(
      execute(await draft(connectionId, 'EXPLAIN ANALYZE DELETE FROM public.write_target'))
    );
    expect([error.code, codesOf(error)]).toEqual([
      'BAD_REQUEST',
      { appCode: 'STATEMENT_NOT_SUPPORTED', reason: 'explain-analyze' }
    ]);
  });
});

describe.skipIf(!up)('the refusals before registration', () => {
  it('a stale revision is REQUEST_CONFLICT, and nothing registers', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const error = await rejection<TrpcError>(execute(tab, { expectedRequestRevision: 2 }));
    expect(error.code).toBe('CONFLICT');
    expect(codesOf(error).appCode).toBe('REQUEST_CONFLICT');
    expect(app.operationsModel.getAll().filter((op) => op.tabId === tab.id)).toEqual([]);
  });

  it('an empty, a multiple and a broken selection answer their reason codes', async () => {
    const connectionId = await profile();
    const cases: Array<[string, Record<string, number>, string]> = [
      ['   ', {}, 'EMPTY_QUERY'],
      ['SELECT 1; SELECT 2', { selectionEnd: 18 }, 'MULTIPLE_STATEMENTS'],
      ['SELEC 1', {}, 'PARSE_ERROR']
    ];
    for (const [text, offsets, code] of cases) {
      const tab = await draft(connectionId, text);
      const error = await rejection<TrpcError>(execute(tab, offsets));
      expect([error.code, codesOf(error).appCode]).toEqual(['BAD_REQUEST', code]);
    }
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('a refused form is STATEMENT_NOT_SUPPORTED with its reason', async () => {
    const connectionId = await profile();
    const cases: Array<[string, boolean, string]> = [
      ['SELECT 1 FOR UPDATE', false, 'row-lock'],
      ['CREATE TABLE x (a int)', true, 'explain-not-available'],
      // A refused form gets Explain's own reason, not the EXPLAIN text's.
      ['SELECT 1 FOR UPDATE', true, 'explain-not-available'],
      ['EXPLAIN SELECT 1', true, 'explain-not-available']
    ];
    for (const [text, explain, reason] of cases) {
      const tab = await draft(connectionId, text);
      const error = await rejection<TrpcError>(execute(tab, { explain }));
      expect([error.code, codesOf(error)]).toEqual([
        'BAD_REQUEST',
        { appCode: 'STATEMENT_NOT_SUPPORTED', reason }
      ]);
    }
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  describe('bound values', () => {
    /** The draft with its saved values, as the strip saves them. */
    const withValues = async (
      tab: ProviderQueryTab,
      values: Record<string, string | null> | Array<string | null>
    ): Promise<ProviderQueryTab> => {
      const parameters = Array.isArray(values)
        ? values.map((text) => ({ typeOid: null, text }))
        : Object.entries(values).map(([name, text]) => ({ name, typeOid: null, text }));
      const saved = await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        request: { ...tab.request, parameters }
      });
      expect(saved).toMatchObject({ status: 'saved' });
      return storedTab(tab.id);
    };
    const rowsOf = (answer: ProviderRunAnswer) => tabularOf(answer.result)?.rows;

    it('binds each value as text, NULL as NULL, once for each use; the text keeps its $n', async () => {
      const connectionId = await profile();
      const odd = `it's "x" \\ \n 😀`;
      const tab = await withValues(
        await draft(
          connectionId,
          'SELECT $1::text AS a, $2::int + 1 AS b, $1::text = $3 AS same, $4::text IS NULL AS n'
        ),
        { '1': odd, '2': '41', '3': odd, '4': null }
      );
      const operationId = nextId();
      const answer = await execute(tab, { operationId });
      expect(answer.status).toBe('success');
      expect(rowsOf(answer)).toEqual([[odd, '42', 't', 't']]);
      // The log row keeps the text with its $n and no value (operationLogsService storedRequest).
      const logged = JSON.parse(logRowOf(operationId)?.provider_request ?? '{}');
      expect(logged.text).toBe(tab.request.text);
      expect(JSON.stringify(logged)).not.toContain('😀');
    });

    it('takes an array value, a list with no names, and a date cast', async () => {
      const connectionId = await profile();
      const tab = await withValues(
        await draft(connectionId, 'SELECT 2 = ANY($1::int[]) AS has, $2::date + 1 AS next'),
        ['{1,2,3}', '2026-10-26']
      );
      expect(rowsOf(await execute(tab))).toEqual([['t', '2026-10-27']]);
    });

    it('refuses a missing value and a gap before any run; a saved value not used is not sent', async () => {
      const connectionId = await profile();
      const missing = await withValues(await draft(connectionId, 'SELECT $1, $2'), { '1': 'a' });
      const error = await rejection<TrpcError>(execute(missing));
      expect([error.code, codesOf(error), error.message]).toEqual([
        'BAD_REQUEST',
        { appCode: 'STATEMENT_NOT_SUPPORTED', reason: 'parameters-missing' },
        'Enter a value for $2.'
      ]);
      const gap = await withValues(await draft(connectionId, 'SELECT $1, $3'), {
        '1': 'a',
        '3': 'c'
      });
      expect(codesOf(await rejection<TrpcError>(execute(gap))).reason).toBe('parameters-gap');
      expect(app.operationsModel.getAll()).toEqual([]);
      const unused = await withValues(await draft(connectionId, 'SELECT 1 AS n'), { '1': 'x' });
      expect(rowsOf(await execute(unused))).toEqual([['1']]);
    });

    it("a bad value gives the server's own error, with the run's status", async () => {
      const connectionId = await profile();
      const tab = await withValues(await draft(connectionId, 'SELECT $1::int AS n'), {
        '1': 'abcd'
      });
      const operationId = nextId();
      const answer = await execute(tab, { operationId });
      expect(answer.status).toBe('error');
      expect(answer.result.error?.message).toContain('invalid input syntax for type integer');
      // The user sees the server's words; the log row keeps no value.
      expect(answer.result.error?.message).toContain('abcd');
      expect(logRowOf(operationId)?.error ?? '').not.toContain('abcd');
    });

    for (const server of ['pg15', 'pg18'] as const) {
      it(`${server}: Explain ANALYZE runs with the values, and a write binds them in its transaction`, async () => {
        const connectionId = await profile({
          server,
          role: 'writer',
          config: { accessMode: 'read-write' }
        });
        const explained = await execute(
          await withValues(
            await draft(connectionId, 'SELECT id FROM public.write_target WHERE id = $1'),
            { '1': '1' }
          ),
          { explain: true }
        );
        expect(explained.status).toBe('success');
        const plan = readPostgresqlPlan(explained.result);
        expect(plan && isAnalyzed(plan)).toBe(true);
        // A key of its own in commit_log, the fixture's table for writes: write_target's rows
        // keep their order, which the driver contract reads.
        const key = `ud108-${nextId()}`;
        const write = await execute(
          await withValues(
            await draft(
              connectionId,
              'INSERT INTO public.commit_log (id) VALUES ($1) RETURNING id, $2::text AS note'
            ),
            { '1': key, '2': 'hi' }
          )
        );
        expect(write.status).toBe('success');
        expect(rowsOf(write)).toEqual([[key, 'hi']]);
      });
    }
  });

  it('a profile that changes while the run reads it is PROFILE_CONFLICT', async () => {
    const connectionId = await profile();
    const tab = await draft(connectionId, 'SELECT 1');
    const service = app.runtime.profileService;
    const get = service.get.bind(service);
    const spy = spyOn(service, 'get').mockImplementation(async (id: string) => {
      const view = await get(id);
      return { ...view, configRevision: view.configRevision + 1 } as never;
    });
    try {
      const error = await rejection<TrpcError>(execute(tab));
      expect([error.code, codesOf(error).appCode]).toEqual(['CONFLICT', 'PROFILE_CONFLICT']);
    } finally {
      spy.mockRestore();
    }
    expect(app.operationsModel.getAll()).toEqual([]);
  });

  it('the offsets must be inside the saved text', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const error = await rejection<TrpcError>(execute(tab, { cursorOffset: 9 }));
    expect(error.code).toBe('BAD_REQUEST');
  });

  it('an unavailable tab is TAB_UNAVAILABLE', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    app.sqlite.query('UPDATE tabs SET data = ? WHERE id = ?').run('{"version":99}', tab.id);
    const error = await rejection<TrpcError>(execute(tab));
    expect([error.code, codesOf(error).appCode]).toEqual([
      'PRECONDITION_FAILED',
      'TAB_UNAVAILABLE'
    ]);
  });

  it('a profile that needs its password typed answers PASSWORD_REQUIRED, then runs', async () => {
    const connectionId = await profile({ savePassword: false });
    const summary = (await app.caller.providerProfiles.list()).find(
      (row) => row.id === connectionId
    );
    expect(summary?.availability).toBe('credentials-required');
    const tab = await draft(connectionId, 'SELECT 1');
    const error = await rejection<TrpcError>(execute(tab));
    expect([error.code, error.message]).toEqual(['UNAUTHORIZED', 'PASSWORD_REQUIRED']);
    expect(app.operationsModel.getAll()).toEqual([]);
    const seen: Event[] = [];
    const stop = subscribe((event) => {
      seen.push(event);
    });
    await app.caller.providerProfiles.setSessionPassword({
      connectionId,
      configRevision: summary?.configRevision ?? 1,
      password: FIXTURE_ROLES.reader.password
    });
    stop();
    // The lists read the new summary.
    expect(seen.some((event) => event.type === 'providerProfiles:invalidate')).toBe(true);
    const after = (await app.caller.providerProfiles.list()).find((row) => row.id === connectionId);
    expect(after?.availability).toBe('available');
    expect((await execute(tab)).status).toBe('success');
  });

  it('a wrong password typed at the prompt is forgotten, so the next Run asks again', async () => {
    const connectionId = await profile({ savePassword: false });
    const tab = await draft(connectionId, 'SELECT 1');
    await app.caller.providerProfiles.setSessionPassword({
      connectionId,
      configRevision: 1,
      password: 'not the password'
    });
    // The run ends with the refusal in its result, and the password is gone.
    const refused = await execute(tab);
    expect(refused.status).toBe('error');
    const after = (await app.caller.providerProfiles.list()).find((row) => row.id === connectionId);
    expect(after?.availability).toBe('credentials-required');
    // The next Run asks for the password, as a first Run does.
    const again = await rejection<TrpcError>(execute(tab));
    expect([again.code, again.message]).toEqual(['UNAUTHORIZED', 'PASSWORD_REQUIRED']);
  });
});

describe.skipIf(!up)('what the disk and the log row keep', () => {
  it('a profile with result data off keeps no rows and no server message, in the tab row or the log row', async () => {
    const connectionId = await profile({ storeResultDocs: 'off' });
    const tab = await draft(connectionId, "SELECT 'secret-value'::int");
    const operationId = nextId();
    const answer = await execute(tab, { operationId });
    // The caller and the event get the server's message; the disk does not.
    expect(answer.result.error?.message).toContain('secret-value');
    expect(diskResultOf(tab.id)).not.toContain('secret-value');
    expect(JSON.parse(diskResultOf(tab.id) ?? '{}')).toMatchObject({
      rowsWithheld: true,
      error: {
        code: answer.result.error?.code,
        message: `The query failed (${answer.result.error?.code}).`
      }
    });
    const row = logRowOf(operationId);
    expect(row?.error ?? '').not.toContain('secret-value');
    const ok = await draft(connectionId, "SELECT 'secret-row' AS v");
    const okId = nextId();
    await execute(ok, { operationId: okId });
    expect(diskResultOf(ok.id)).not.toContain('secret-row');
    expect(logRowOf(okId)?.query_response ?? '').not.toContain('secret-row');
    // This session still shows the rows the disk never held.
    expect(tabularOf(resultOf(await storedTab(ok.id)))?.rows).toEqual([['secret-row']]);
  });

  it('a result records the request revision it ran, and a source save makes it a previous result', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const answer = await execute(tab);
    expect(answer.result.requestRevision).toBe(1);
    const saved = await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: { ...tab.request, text: 'SELECT 2' }
    });
    expect(saved).toEqual({ status: 'saved', requestRevision: 2 });
    const stored = await storedTab(tab.id);
    expect(resultOf(stored)?.requestRevision).toBeLessThan(stored.requestRevision);
  });

  it('in the default capture mode the log row keeps the column names and the values', async () => {
    const tab = await draft(await profile(), "SELECT 'visible' AS v, 2 AS n");
    const operationId = nextId();
    await execute(tab, { operationId });
    const response = JSON.parse(logRowOf(operationId)?.query_response ?? 'null');
    expect(response).toEqual([
      ['v', 'n'],
      ['visible', '2']
    ]);
  });

  it("the user's run of a draft an assistant wrote runs, and its log row says the assistant wrote it", async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    app.sqlite
      .query('UPDATE tabs SET data = json_set(data, ?, ?) WHERE id = ?')
      .run('$.origin', 'mcp', tab.id);
    const operationId = nextId();
    expect((await execute(tab, { operationId })).status).toBe('success');
    expect(logRowOf(operationId)?.origin).toBe('mcp');
  });
});

describe.skipIf(!up)('one run per operation ID', () => {
  it('a repeated ID with the same input answers the same run; other input is REQUEST_CONFLICT', async () => {
    const tab = await draft(await profile(), 'SELECT 1 AS a; SELECT 2 AS b');
    const operationId = nextId();
    const first = await execute(tab, { operationId });
    const again = await execute(tab, { operationId });
    expect(again.result).toEqual(first.result);
    expect(app.operationsModel.getAll().filter((op) => op.id === operationId)).toHaveLength(1);
    const error = await rejection<TrpcError>(execute(tab, { operationId, cursorOffset: 16 }));
    expect([error.code, codesOf(error).appCode]).toEqual(['CONFLICT', 'REQUEST_CONFLICT']);
  });
});

describe.skipIf(!up)('a run that stops', () => {
  it('a newer run of the tab supersedes the older one, which the tab does not show', async () => {
    const tab = await draft(await profile(), 'SELECT pg_sleep(30); SELECT 7 AS n');
    const older = nextId();
    const first = execute(tab, { operationId: older });
    await untilActive(older);
    const second = await execute(tab, { cursorOffset: 25 });
    const stopped = await first;
    expect(stopped.status).toBe('cancelled');
    expect(stopped.result.cancellation).toEqual({
      reason: 'superseded',
      confirmation: 'server-confirmed'
    });
    expect(second.status).toBe('success');
    expect((await storedTab(tab.id)).result).toEqual(second.result);
  });

  it('tab.stopOperation stops the run on the server', async () => {
    const tab = await draft(await profile(), 'SELECT pg_sleep(30)');
    const operationId = nextId();
    const running = execute(tab, { operationId });
    await untilActive(operationId);
    expect(await app.caller.tab.stopOperation({ operationId })).toEqual({ stopped: true });
    const answer = await running;
    expect(answer.result.cancellation).toEqual({
      reason: 'user',
      confirmation: 'server-confirmed'
    });
    expect((await storedTab(tab.id)).result).toEqual(answer.result);
    expect(logRowOf(operationId)?.status).toBe('cancelled');
  });

  it('operations.cancelTask stops it the same way', async () => {
    const tab = await draft(await profile(), 'SELECT pg_sleep(30)');
    const operationId = nextId();
    const running = execute(tab, { operationId });
    await untilActive(operationId);
    expect((await app.caller.operations.cancelTask({ operationId })).stopped).toBe(true);
    expect((await running).result.cancellation).toEqual({
      reason: 'user',
      confirmation: 'server-confirmed'
    });
  });

  it('an edit of the profile stops its run as profile-change', async () => {
    const connectionId = await profile();
    const tab = await draft(connectionId, 'SELECT pg_sleep(30)');
    const operationId = nextId();
    const running = execute(tab, { operationId });
    await untilActive(operationId);
    const view = await app.caller.providerProfiles.get({ connectionId });
    if (view.providerId !== 'postgresql' || view.availability !== 'available')
      throw new Error('view');
    await app.caller.providerProfiles.update({
      connectionId,
      expectedConfigRevision: view.configRevision,
      profile: {
        providerId: 'postgresql',
        name: view.name,
        color: view.color,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: { ...view.config, queryTimeoutMs: 40_000 },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    const answer = await running;
    expect(answer.status).toBe('cancelled');
    expect(answer.result.cancellation?.reason).toBe('profile-change');
  });

  it('a schema change stops the run of the old target, which stores no result', async () => {
    const tab = await draft(await profile(), 'SELECT pg_sleep(30)');
    const operationId = nextId();
    const running = execute(tab, { operationId });
    await untilActive(operationId);
    expect(
      await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        request: { ...tab.request, schema: 'public' }
      })
    ).toEqual({ status: 'saved', requestRevision: tab.requestRevision + 1 });
    const answer = await running;
    expect(answer.status).toBe('cancelled');
    const stored = await storedTab(tab.id);
    expect(stored.execution).toBeUndefined();
    expect(stored.result).toBeUndefined();
  });

  it('a tab close stops its run, and a restored tab has no mark of it', async () => {
    const tab = await draft(await profile(), 'SELECT pg_sleep(30)');
    const operationId = nextId();
    const running = execute(tab, { operationId });
    await untilActive(operationId);
    await app.caller.tab.remove({ id: tab.id });
    const answer = await running;
    expect(answer.result.cancellation).toEqual({
      reason: 'user',
      confirmation: 'server-confirmed'
    });
    await app.caller.tab.restoreTab({ tabId: tab.id });
    const restored = await storedTab(tab.id);
    expect(restored.execution).toBeUndefined();
    expect(restored.result).toBeUndefined();
  });

  it('a disconnect sends the profiles event, because the summary can change', async () => {
    const connectionId = await profile({ savePassword: false });
    const summary = (await app.caller.providerProfiles.list()).find(
      (row) => row.id === connectionId
    );
    await app.caller.providerProfiles.setSessionPassword({
      connectionId,
      configRevision: summary?.configRevision ?? 1,
      password: FIXTURE_ROLES.reader.password
    });
    const seen: Event[] = [];
    const stop = subscribe((event) => {
      seen.push(event);
    });
    await app.caller.providerProfiles.disconnect({ connectionId });
    stop();
    expect(seen.some((event) => event.type === 'providerProfiles:invalidate')).toBe(true);
    const after = (await app.caller.providerProfiles.list()).find((row) => row.id === connectionId);
    expect(after?.availability).toBe('credentials-required');
  });

  it("MCP cannot stop a user's run outside its database scope", async () => {
    const connectionId = await profile();
    const tab = await draft(connectionId, 'SELECT pg_sleep(30)');
    const operationId = nextId();
    const running = execute(tab, { operationId });
    await untilActive(operationId);
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const mcp = await app.connectMCP();
    const answer = await callTool(mcp, 'operation_cancel', { operationId });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('Out of MCP scope');
    expect(app.operationsModel.getAll().find((op) => op.id === operationId)?.status).toBe(
      'running'
    );
    await app.caller.tab.stopOperation({ operationId });
    expect((await running).status).toBe('cancelled');
  });

  it('a run past the profile query timeout is QUERY_TIMEOUT', async () => {
    const tab = await draft(
      await profile({ config: { queryTimeoutMs: 1000 } }),
      'SELECT pg_sleep(5)'
    );
    const answer = await execute(tab);
    expect(answer.status).toBe('error');
    expect(answer.result.error?.code).toBe('QUERY_TIMEOUT');
  });
});

describe.skipIf(!up)('the version gate', () => {
  it('a form newer than the server is refused before it goes out', async () => {
    const text =
      'EXPLAIN MERGE INTO no_such_t AS t USING no_such_s AS s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING t.id';
    const tab = await draft(await profile({ server: 'pg15' }), text);
    const answer = await execute(tab);
    expect(answer.status).toBe('error');
    expect(answer.result.error).toMatchObject({
      code: 'STATEMENT_NOT_SUPPORTED',
      message: 'MERGE ... RETURNING needs PostgreSQL 17 or later.'
    });
  });
});
