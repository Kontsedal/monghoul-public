import { describe, expect, it } from 'bun:test';
import { EXPLAIN_ESTIMATE } from '@shared/providers/postgresql/postgresqlPlan';
import { AUTO_RUN_SKIPPED_TEXT } from '@shared/providers/providerTab';
import { SQL_MAINTENANCE_MS, SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { SQL_SCRIPT_MAX_MS } from '@shared/providers/sql/sqlScript';
import type { SqlSessionCommitAnswer } from '@shared/providers/sql/sqlSession';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import {
  ProviderBusyError,
  RequestConflictError,
  StatementNotSupportedError,
  TabUnavailableError,
  WRITE_BUSY_TEXT
} from '@sidecar/providers/providerUnavailable';
import {
  createSqlProviders,
  type SqlProviderAdapter,
  type SqlRun,
  type SqlRunInput,
  type SqlRunPlan,
  type SqlRunProfile,
  type SqlScriptPlan
} from '@sidecar/providers/sql/run/sqlProviders';
import type { SqlScriptInput } from '@sidecar/providers/sql/run/sqlScriptRunner';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import { UNDER_REVIEW_TEXT } from '@sidecar/query/previewProcedures';
import {
  AUTORUN_NEEDS_A_SOURCE_TEXT,
  createProviderTabsRouter,
  DEFAULT_PROVIDER_TAB_TITLE
} from '@sidecar/query/providerTabs/providerTabs';
import {
  SCRIPT_IN_SESSION_TEXT,
  SCRIPT_NOT_AVAILABLE_TEXT
} from '@sidecar/query/providerTabs/providerTabsRunPlan';
import { SESSION_OPENED_TEXT } from '@sidecar/query/providerTabs/providerTabsRunSession';
import {
  NO_SESSION_ENGINE_TEXT,
  NO_SESSION_FOR_ASSISTANT_TEXT
} from '@sidecar/query/providerTabs/providerTabsSession';
import {
  WRITE_REVIEW_INVALID_TEXT,
  WRITE_REVIEW_REQUIRED_TEXT
} from '@sidecar/query/providerWriteReview';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * The provider tab routes against a fake SQL adapter: the checks of Run and of the write review,
 * the options the route hands to the engine, and the draft's create. No database and no parser: the
 * adapter's plan, profile and run are fakes that record their input.
 */

type TrpcError = { code: string; message: string };

const TEXT = 'DELETE FROM t';

const request = (text = TEXT, patch: Partial<SqlRequest> = {}): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: 'public',
  text,
  parameters: [],
  ...patch
});

const planOf = (patch: Partial<SqlRunPlan['facts']> = {}): SqlRunPlan => ({
  text: TEXT,
  sourceStartUtf16: 0,
  sourceEndUtf16: TEXT.length,
  prefixUtf16: 0,
  facts: { statementClass: 'dml', command: 'DELETE', destructive: true, ...patch }
});

const profileOf = (patch: Partial<SqlRunProfile> = {}): SqlRunProfile => ({
  id: 'pg-1',
  providerId: 'postgresql',
  name: 'Shop',
  target: {
    connectionId: 'pg-1',
    revision: 7,
    config: { resultCap: 1000, queryTimeoutMs: 30_000, accessMode: 'read-write' }
  },
  writeProtection: false,
  ...patch
});

interface Setup {
  tab?: Record<string, unknown>;
  plan?: SqlRunPlan;
  /** The engine's check of a planned Explain; absent: the engine has none. */
  explainRefusal?: SqlRun['explainRefusal'];
  profile?: SqlRunProfile;
  outcome?: Awaited<ReturnType<SqlRun['run']>>;
  runError?: unknown;
  deps?: Record<string, unknown>;
  /** The plan refuses a write when writes are off, as `planPostgresqlRun` does. */
  planRefusesWrites?: boolean;
  /** The SELECT Browse builds; `SELECT * FROM public.orders` when absent. */
  browseText?: string;
  /** The plan refuses a statement whose names have no saved value, as the engines' plans do. */
  planRefusesMissing?: boolean;
  /**
   * The engine's script plan, a refusal, or either by the plan's options; absent: the engine runs
   * no script.
   */
  script?: SqlScriptPlan | Error | ((options: { transaction?: boolean }) => SqlScriptPlan | Error);

  /** The engine's tab transactions, a fake that records its calls. */
  session?: ReturnType<typeof fakeSession>;
  /** The schemas of a plan's targets by its command; absent: no `targetSchemas`. */
  targets?: (plan: SqlRunPlan) => Array<string | null> | undefined;
}

/** A tab transaction part that records its calls and keeps one open flag. */
function fakeSession(
  options: {
    open?: boolean;
    /** A BEGIN on the wire: active, and no transaction open yet. */
    opening?: boolean;
    beginError?: unknown;
    /** Another Run's BEGIN opened the transaction before this one's failed. */
    openOnBeginError?: boolean;
    commit?: SqlSessionCommitAnswer;
    rollbackError?: unknown;
  } = {}
) {
  let open = options.open ?? false;
  const calls: string[] = [];
  return {
    calls,
    session: {
      active: () => open || options.opening === true,
      setManual: (tabId: string, manual: boolean) => {
        calls.push(`mode ${tabId} ${manual}`);
      },
      snapshot: () =>
        open
          ? {
              state: 'open' as const,
              openedAt: 1,
              busy: false,
              connectionId: 'pg-1',
              database: 'shop',
              wrote: false,
              affectedRows: '0'
            }
          : { state: 'none' as const },
      begin: async (tabId: string, _profile: SqlRunProfile, database: string) => {
        calls.push(`begin ${tabId} ${database}`);
        if (options.beginError) {
          if (options.openOnBeginError) open = true;
          throw options.beginError;
        }
        open = true;
      },
      commit: async (tabId: string, _profile: SqlRunProfile, revision: number) => {
        calls.push(`commit ${tabId} ${revision}`);
        open = false;
        return options.commit ?? { outcome: 'committed' as const, affectedRows: '1' };
      },
      rollback: async (tabId: string) => {
        calls.push(`rollback ${tabId}`);
        if (options.rollbackError) throw options.rollbackError;
        open = false;
        return true;
      }
    }
  };
}

/** A session refusal with its code, as `PostgresqlSessionError` is. */
const sessionRefusal = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

function build(setup: Setup = {}) {
  const planOptions: unknown[] = [];
  const runs: SqlRunInput[] = [];
  const policies: unknown[][] = [];
  const created: Record<string, unknown>[] = [];
  const viewSaves: unknown[] = [];
  const scriptRuns: SqlScriptInput[] = [];
  const script = setup.script;
  const run: SqlRun = {
    ...(setup.session ? { session: setup.session.session } : {}),
    ...(script === undefined
      ? {}
      : {
          planScript: async (_source, _offsets, options) => {
            planOptions.push(options);
            const planned = typeof script === 'function' ? script(options) : script;
            if (planned instanceof Error) throw planned;
            return planned;
          },
          runScript: async (input) => {
            scriptRuns.push(input);
            return (
              setup.outcome ??
              ({
                state: 'completed',
                operationId: input.operationId,
                target: {},
                status: 'success',
                result: { operationId: input.operationId },
                published: true
              } as never)
            );
          }
        }),
    plan: async (_source, _offsets, options) => {
      planOptions.push(options);
      if (setup.planRefusesMissing && (options?.parameters ?? []).length === 0) {
        throw new StatementNotSupportedError('parameters-missing', 'Set a value for $1');
      }
      const plan = setup.plan ?? planOf();
      if (
        setup.planRefusesWrites &&
        options?.writes === false &&
        plan.facts.statementClass !== 'read'
      ) {
        throw new StatementNotSupportedError('write-not-available', 'Writes are not available');
      }
      return setup.plan ?? planOf();
    },
    policyOf: (...args) => {
      policies.push(args);
      return { mode: 'cursor' };
    },
    reasons: () => [{ code: 'destructive', label: 'Deletes rows' }],
    ...(setup.targets ? { targetSchemas: setup.targets } : {}),
    ...(setup.explainRefusal ? { explainRefusal: setup.explainRefusal } : {}),
    profile: async () => setup.profile ?? profileOf(),
    run: async (input) => {
      runs.push(input);
      if (setup.runError) throw setup.runError;
      return (
        setup.outcome ??
        ({
          state: 'completed',
          operationId: input.operationId,
          target: {},
          status: 'success',
          result: { operationId: input.operationId },
          published: true
        } as never)
      );
    }
  };
  const locator = {
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: 'shop',
    schema: 'public',
    name: 'orders'
  };
  const adapter: SqlProviderAdapter = {
    providerId: 'postgresql',
    displayName: 'PostgreSQL',
    requestSchema: postgresqlRequestSchema,
    run,
    browse: async () => request(setup.browseText ?? 'SELECT * FROM public.orders')
  };
  const tab = {
    id: 'tab-1',
    type: 'provider-query',
    connectionId: 'pg-1',
    providerId: 'postgresql',
    request: request(),
    requestRevision: 3,
    ...setup.tab
  };
  const caller = createCallerFactory(
    createProviderTabsRouter({
      workspaceModel: {
        getTab: async () => tab,
        addProviderTab: async (fields: Record<string, unknown>) => {
          created.push(fields);
          return { id: 'tab-new', ...fields };
        },
        saveProviderView: async (...args: unknown[]) => {
          viewSaves.push(args);
        }
      } as never,
      providerOf: async () => 'postgresql',
      sqlProviders: createSqlProviders([adapter]),
      ...setup.deps
    })
  )({});
  return { caller, planOptions, runs, scriptRuns, policies, created, viewSaves, locator };
}

const execute = (over: Record<string, unknown> = {}) => ({
  tabId: 'tab-1',
  expectedRequestRevision: 3,
  selectionStart: 0,
  selectionEnd: 0,
  cursorOffset: 0,
  operationId: 'op-1',
  ...over
});

const reviewInput = (over: Record<string, unknown> = {}) => {
  const { operationId: _operationId, ...rest } = execute(over);
  return rest;
};

describe('providerTabs.execute: the checks before a run', () => {
  it('refuses a Run of a draft under an assistant review', async () => {
    const { caller, runs } = build({
      deps: { approvalBroker: { findByTabId: () => ({ status: 'pending' }) } }
    });
    const error = await rejection<TrpcError>(caller.execute(execute()));
    expect(error).toMatchObject({ code: 'FORBIDDEN', message: UNDER_REVIEW_TEXT });
    expect(runs).toEqual([]);
  });

  it('refuses a Run when the revision differs, a lower one included', async () => {
    const { caller, runs } = build();
    for (const expectedRequestRevision of [2, 4]) {
      const error = await rejection<TrpcError>(
        caller.execute(execute({ expectedRequestRevision }))
      );
      expect([expectedRequestRevision, error.code]).toEqual([expectedRequestRevision, 'CONFLICT']);
    }
    expect(runs).toEqual([]);
  });

  it('takes an offset up to the end of the saved text and refuses one past it', async () => {
    const { caller, runs } = build({ plan: planOf({ destructive: false }) });
    for (const field of ['selectionStart', 'selectionEnd', 'cursorOffset']) {
      await caller.execute(execute({ [field]: TEXT.length, operationId: `op-${field}` }));
      const error = await rejection<TrpcError>(
        caller.execute(execute({ [field]: TEXT.length + 1 }))
      );
      expect([field, error.code]).toEqual([field, 'BAD_REQUEST']);
    }
    expect(runs).toHaveLength(3);
  });

  it('plans with writes allowed, the saved parameters and no Explain', async () => {
    const { caller, planOptions } = build({ plan: planOf({ destructive: false }) });
    await caller.execute(execute());
    expect(planOptions).toEqual([
      { explain: false, parameters: [], writes: true, opaqueCode: true, maintenance: 'all' }
    ]);
    await caller.execute(execute({ explain: true, operationId: 'op-2' }));
    expect(planOptions[1]).toMatchObject({ explain: true, writes: true });
    expect(planOptions[1]).not.toHaveProperty('estimate');
  });

  it('the Explain request reaches the plan only with Explain; a script takes none', async () => {
    const { caller, planOptions } = build({ plan: planOf({ destructive: false }) });
    await caller.execute(
      execute({ explain: true, explainRequest: EXPLAIN_ESTIMATE, operationId: 'op-1' })
    );
    expect(planOptions[0]).toMatchObject({ explain: true, request: EXPLAIN_ESTIMATE });
    await caller.execute(execute({ explainRequest: EXPLAIN_ESTIMATE, operationId: 'op-2' }));
    expect(planOptions[1]).toMatchObject({ explain: false });
    expect(planOptions[1]).not.toHaveProperty('request');
    const script = await rejection<TrpcError>(
      caller.executeScript({
        ...execute({ operationId: 'op-3' }),
        explainRequest: EXPLAIN_ESTIMATE
      } as never)
    );
    expect(script.code).toBe('BAD_REQUEST');
  });

  it("the engine's Explain check refuses before the run, and an Explain takes no row cap", async () => {
    const analyze: SqlRunPlan = {
      ...planOf({ statementClass: 'read', command: 'EXPLAIN', destructive: false }),
      prefixUtf16: 16,
      explain: { mode: 'analyze', options: ['ANALYZE'] }
    };
    const asked: string[] = [];
    const refusing = build({
      plan: analyze,
      explainRefusal: async (connectionId) => {
        asked.push(connectionId);
        return 'This ClickHouse server has no EXPLAIN ANALYZE.';
      }
    });
    const error = await rejection<TrpcError>(
      refusing.caller.execute(execute({ explain: true, resultLimit: 50 }))
    );
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'This ClickHouse server has no EXPLAIN ANALYZE.'
    });
    expect(asked).toEqual(['pg-1']);
    expect(refusing.runs).toEqual([]);
    // A check that passes runs the Explain with the most rows, not the rows per fetch.
    const passing = build({ plan: analyze, explainRefusal: async () => null });
    await passing.caller.execute(execute({ explain: true, resultLimit: 50 }));
    expect(passing.runs[0]?.executionOptions.resultLimit).toBe(SQL_RESULT_CAP.max);
    // A plain read keeps the asked limit, and no check runs.
    const read = build({
      plan: planOf({ statementClass: 'read', command: 'SELECT', destructive: false }),
      explainRefusal: async () => 'never asked'
    });
    await read.caller.execute(execute({ resultLimit: 50 }));
    expect(read.runs[0]?.executionOptions.resultLimit).toBe(50);
  });

  it('a request with a word that is no option shape is refused before the plan', async () => {
    const { caller, planOptions } = build({ plan: planOf({ destructive: false }) });
    for (const options of [['BUFFERS); DROP TABLE t; --'], ['buffers'], ['A'.repeat(40)]]) {
      const error = await rejection<TrpcError>(
        caller.execute(execute({ explain: true, explainRequest: { mode: 'estimate', options } }))
      );
      expect(error.code).toBe('BAD_REQUEST');
    }
    expect(planOptions).toEqual([]);
  });
});

describe('providerTabs.execute: the run on open', () => {
  it('plans a run on open with writes off, and runs a read', async () => {
    const read = planOf({ statementClass: 'read', command: 'SELECT', destructive: false });
    const { caller, planOptions, runs } = build({ plan: read, planRefusesWrites: true });
    await caller.execute(execute({ autoRun: true }));
    expect(planOptions).toEqual([
      { explain: false, parameters: [], writes: false, opaqueCode: false }
    ]);
    expect(runs).toHaveLength(1);
  });

  it('a write on open is the quiet skip refusal and runs nothing; the same Run without it plans the write', async () => {
    const { caller, runs } = build({ planRefusesWrites: true });
    const skipped = await rejection<TrpcError>(caller.execute(execute({ autoRun: true })));
    expect(skipped).toMatchObject({ code: 'PRECONDITION_FAILED', message: AUTO_RUN_SKIPPED_TEXT });
    expect(runs).toEqual([]);
    // The user's Run of the same write still asks for its review.
    const reviewed = await rejection<TrpcError>(caller.execute(execute({ operationId: 'op-2' })));
    expect(reviewed.message).toBe(WRITE_REVIEW_REQUIRED_TEXT);
  });

  it('a profile with run on open off skips at run time; absent is on', async () => {
    const read = planOf({ statementClass: 'read', command: 'SELECT', destructive: false });
    const off = profileOf({
      target: {
        connectionId: 'pg-1',
        revision: 7,
        config: {
          resultCap: 1000,
          queryTimeoutMs: 30_000,
          accessMode: 'read-write',
          autoRunOnOpen: false
        }
      }
    });
    const { caller, runs } = build({ plan: read, profile: off });
    const skipped = await rejection<TrpcError>(caller.execute(execute({ autoRun: true })));
    expect(skipped.message).toBe(AUTO_RUN_SKIPPED_TEXT);
    expect(runs).toEqual([]);
    // The user's own Run is not touched by the setting.
    await caller.execute(execute({ operationId: 'op-2' }));
    expect(runs).toHaveLength(1);
  });

  it('a draft with a value missing skips quietly on open; with its values it runs', async () => {
    const read = planOf({ statementClass: 'read', command: 'SELECT', destructive: false });
    const missing = build({ plan: read, planRefusesMissing: true });
    const skipped = await rejection<TrpcError>(missing.caller.execute(execute({ autoRun: true })));
    expect(skipped).toMatchObject({ code: 'PRECONDITION_FAILED', message: AUTO_RUN_SKIPPED_TEXT });
    expect(missing.runs).toEqual([]);
    // The user's Run says which value is missing.
    const said = await rejection<TrpcError>(
      missing.caller.execute(execute({ operationId: 'op-2' }))
    );
    expect(said).toMatchObject({ code: 'BAD_REQUEST', message: 'Set a value for $1' });
    const values = [{ name: '1', typeOid: null, text: 'shipped' }];
    const saved = build({
      plan: read,
      planRefusesMissing: true,
      tab: { request: request('SELECT 1 WHERE $1 IS NOT NULL', { parameters: values }) }
    });
    await saved.caller.execute(execute({ autoRun: true }));
    expect(saved.planOptions).toEqual([
      { explain: false, parameters: values, writes: false, opaqueCode: false }
    ]);
    expect(saved.runs).toHaveLength(1);
  });
});

describe('providerTabs.execute and prepareWriteReview: the review of a write', () => {
  it('a destructive write needs its token, and the token works once', async () => {
    const reviews = new WriteReviews();
    const { caller, runs } = build({ deps: { writeReviews: reviews } });
    const missing = await rejection<TrpcError>(caller.execute(execute()));
    expect(missing).toMatchObject({ code: 'BAD_REQUEST', message: WRITE_REVIEW_REQUIRED_TEXT });
    expect(runs).toEqual([]);
    const review = await caller.prepareWriteReview(reviewInput());
    expect(review).toMatchObject({
      text: TEXT,
      command: 'DELETE',
      statementClass: 'dml',
      reasons: ['destructive'],
      reasonLabels: ['Deletes rows'],
      writeProtected: false,
      connectionName: 'Shop',
      database: 'shop',
      schema: 'public'
    });
    await caller.execute(execute({ writeReviewToken: review.token }));
    expect(runs).toHaveLength(1);
    const again = await rejection<TrpcError>(
      caller.execute(execute({ writeReviewToken: review.token, operationId: 'op-2' }))
    );
    expect(again).toMatchObject({ code: 'BAD_REQUEST', message: WRITE_REVIEW_INVALID_TEXT });
    expect(runs).toHaveLength(1);
  });

  it('the review carries the values the write binds, NULL as null', async () => {
    const { caller } = build({
      plan: {
        ...planOf(),
        bind: [
          { name: '1', typeOid: null, text: 'shipped' },
          { name: '2', typeOid: null, text: null }
        ]
      },
      deps: { writeReviews: new WriteReviews() }
    });
    expect((await caller.prepareWriteReview(reviewInput())).parameters).toEqual([
      { name: '1', text: 'shipped' },
      { name: '2', text: null }
    ]);
    const none = build({ deps: { writeReviews: new WriteReviews() } });
    expect((await none.caller.prepareWriteReview(reviewInput())).parameters).toEqual([]);
  });

  it('the review of a DDL statement says ddl', async () => {
    const { caller } = build({
      plan: planOf({ statementClass: 'ddl', command: 'CREATE TABLE' }),
      deps: { writeReviews: new WriteReviews() }
    });
    expect(await caller.prepareWriteReview(reviewInput())).toMatchObject({
      statementClass: 'ddl',
      command: 'CREATE TABLE'
    });
  });

  it('a write on a protected profile is reviewed and says so', async () => {
    const { caller } = build({
      plan: planOf({ destructive: false }),
      profile: profileOf({ writeProtection: true }),
      deps: { writeReviews: new WriteReviews() }
    });
    expect(await caller.prepareWriteReview(reviewInput())).toMatchObject({
      writeProtected: true
    });
  });

  it('a build with no review service refuses the review and does not fail', async () => {
    const { caller } = build();
    const error = await rejection<TrpcError>(caller.prepareWriteReview(reviewInput()));
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'This statement needs no review.'
    });
  });

  it('a statement that needs no review is refused its review', async () => {
    const { caller } = build({
      plan: planOf({ destructive: false }),
      deps: { writeReviews: new WriteReviews() }
    });
    const error = await rejection<TrpcError>(caller.prepareWriteReview(reviewInput()));
    expect(error.code).toBe('BAD_REQUEST');
  });

  it('a review asked while a write runs on the tab is refused before its token', async () => {
    const reviews = new WriteReviews();
    const issued: unknown[] = [];
    const prepare = reviews.prepare.bind(reviews);
    reviews.prepare = (binding) => {
      issued.push(binding);
      return prepare(binding);
    };
    const writing = new Set(['tab-1']);
    const { caller } = build({
      deps: { writeReviews: reviews, writeRunning: (tabId: string) => writing.has(tabId) }
    });
    const busy = await rejection<TrpcError>(caller.prepareWriteReview(reviewInput()));
    expect(busy).toMatchObject({ code: 'FORBIDDEN', message: WRITE_BUSY_TEXT });
    expect(issued).toEqual([]);
    // Once the write ends, the review is issued.
    writing.clear();
    expect((await caller.prepareWriteReview(reviewInput())).token).toBeString();
    expect(issued).toHaveLength(1);
  });

  it("the review names the statement's target schema, the tab's for a name with none", async () => {
    const reviews = new WriteReviews();
    const schemaOf = async (targets: Array<string | null> | undefined) =>
      (
        await build({
          targets: () => targets,
          deps: { writeReviews: reviews }
        }).caller.prepareWriteReview(reviewInput())
      ).schema;
    // The tab's schema is `public`.
    expect(await schemaOf(['other'])).toBe('other');
    expect(await schemaOf([null])).toBe('public');
    expect(await schemaOf(['a', null, 'a'])).toBe('a, public');
    // A target the engine cannot name: no schema, never the tab's.
    expect(await schemaOf(undefined)).toBeNull();
  });
});

describe('providerTabs.execute: what the run gets', () => {
  const plain = { plan: planOf({ destructive: false }) };

  it('an assistant draft runs with the origin mcp, and a user draft with user', async () => {
    const mcp = build({ ...plain, tab: { origin: 'mcp' } });
    await mcp.caller.execute(execute());
    expect(mcp.runs[0]?.origin).toBe('mcp');
    expect(mcp.policies[0]?.[1]).toBe('mcp');
    const user = build(plain);
    await user.caller.execute(execute());
    expect(user.runs[0]?.origin).toBe('user');
  });

  it('a result limit goes to the run and to the policy; none takes the profile cap', async () => {
    const named = build(plain);
    await named.caller.execute(execute({ resultLimit: 500 }));
    expect(named.runs[0]?.executionOptions).toMatchObject({ resultLimit: 500 });
    expect(named.runs[0]?.policy).toMatchObject({ requestedResultLimit: 500 });
    const none = build(plain);
    await none.caller.execute(execute());
    expect(none.runs[0]?.executionOptions).toEqual({ resultLimit: 1000, timeoutMs: 30_000 });
    expect(none.runs[0]?.policy).toMatchObject({ requestedResultLimit: null });
  });

  it('a command outside a transaction has the 60-minute limit, or the profile limit when longer', async () => {
    const vacuum = {
      plan: planOf({
        statementClass: 'ddl',
        command: 'VACUUM',
        destructive: false,
        noTransaction: true
      })
    };
    const short = build(vacuum);
    await short.caller.execute(execute());
    expect(short.runs[0]?.executionOptions).toEqual({
      resultLimit: 1000,
      timeoutMs: SQL_MAINTENANCE_MS
    });
    const long = build({
      ...vacuum,
      profile: profileOf({
        target: {
          ...profileOf().target,
          config: { ...profileOf().target.config, queryTimeoutMs: 2 * SQL_MAINTENANCE_MS }
        }
      })
    });
    await long.caller.execute(execute());
    expect(long.runs[0]?.executionOptions.timeoutMs).toBe(2 * SQL_MAINTENANCE_MS);
  });

  it('a refusal the tab shows is an answer, and one it does not show is FORBIDDEN', async () => {
    const shown = build({
      ...plain,
      outcome: {
        state: 'rejected',
        operationId: 'op-1',
        target: {},
        message: 'Refused',
        result: { operationId: 'op-1' },
        published: true
      } as never
    });
    expect(await shown.caller.execute(execute())).toMatchObject({
      operationId: 'op-1',
      status: 'rejected'
    });
    const hidden = build({
      ...plain,
      outcome: {
        state: 'rejected',
        operationId: 'op-1',
        target: {},
        message: 'A run of this tab is in flight',
        result: { operationId: 'op-1' },
        published: false
      } as never
    });
    const error = await rejection<TrpcError>(hidden.caller.execute(execute()));
    expect(error).toMatchObject({ code: 'FORBIDDEN', message: 'A run of this tab is in flight' });
  });

  it("the registry's refusals are the route's errors", async () => {
    for (const [runError, code] of [
      [new RequestConflictError('op-1'), 'CONFLICT'],
      [new ProviderBusyError(), 'TOO_MANY_REQUESTS']
    ] as const) {
      const { caller } = build({ ...plain, runError });
      const error = await rejection<TrpcError>(caller.execute(execute()));
      expect(error.code).toBe(code);
    }
  });
});

describe('providerTabs.executeScript and prepareScriptReview', () => {
  const SCRIPT_TEXT = 'SELECT 1; DELETE FROM t';
  const step = (
    start: number,
    end: number,
    facts: Partial<SqlRunPlan['facts']> = {}
  ): SqlRunPlan => ({
    text: SCRIPT_TEXT.slice(start, end),
    sourceStartUtf16: start,
    sourceEndUtf16: end,
    prefixUtf16: 0,
    facts: { statementClass: 'read', command: 'SELECT', destructive: false, ...facts },
    bind: [{ name: '1', typeOid: null, text: 'v' }]
  });
  const READS: SqlScriptPlan = {
    steps: [step(0, 8), step(10, 23)],
    sourceStartUtf16: 0,
    sourceEndUtf16: 23
  };
  const WRITES: SqlScriptPlan = {
    steps: [
      step(0, 8),
      step(10, 23, { statementClass: 'dml', command: 'DELETE', destructive: true })
    ],
    sourceStartUtf16: 0,
    sourceEndUtf16: 23
  };
  const tab = { request: request(SCRIPT_TEXT) };
  const scriptInput = execute;

  it('an engine with no script refuses Run script and its review', async () => {
    const { caller } = build({ tab });
    const run = await rejection<TrpcError>(caller.executeScript(scriptInput()));
    expect(run).toMatchObject({ code: 'BAD_REQUEST', message: SCRIPT_NOT_AVAILABLE_TEXT });
    const review = await rejection<TrpcError>(caller.prepareScriptReview(reviewInput()));
    expect(review).toMatchObject({ code: 'BAD_REQUEST', message: SCRIPT_NOT_AVAILABLE_TEXT });
  });

  it('runs a script of reads with its steps, its On error choice and a time limit for all', async () => {
    const { caller, scriptRuns, planOptions } = build({ tab, script: READS });
    const answer = await caller.executeScript(
      scriptInput({ onError: 'continue', resultLimit: 50 })
    );
    expect(answer).toMatchObject({
      operationId: 'op-1',
      status: 'success',
      statement: { sourceStartUtf16: 0, sourceEndUtf16: 23, prefixUtf16: 0 }
    });
    // The tab's schema, no transaction, and DO and CALL from the user's own draft.
    expect(planOptions).toEqual([
      {
        parameters: [],
        writes: true,
        transaction: false,
        schema: 'public',
        opaqueCode: true,
        maintenance: 'all'
      }
    ]);
    const input = scriptRuns[0]!;
    expect(input.request).toMatchObject({ kind: 'script', text: SCRIPT_TEXT });
    expect(input.policy).toMatchObject({
      onError: 'continue',
      statementClass: 'read',
      destructive: false,
      reviewed: false,
      requestRevision: 3,
      requestedResultLimit: 50,
      stepTimeoutMs: 30_000,
      sourceStartUtf16: 0,
      sourceEndUtf16: 23
    });
    expect(input.policy.steps).toHaveLength(2);
    expect(input.executionOptions).toEqual({ resultLimit: 50, timeoutMs: 60_000 });
    // No choice is Stop; no limit takes the profile's cap.
    const plain = build({ tab, script: READS });
    await plain.caller.executeScript(scriptInput());
    expect(plain.scriptRuns[0]?.policy.onError).toBe('stop');
    expect(plain.scriptRuns[0]?.executionOptions.resultLimit).toBe(1000);
  });

  it('a script with a command outside a transaction has the most a script runs', async () => {
    const commands: SqlScriptPlan = {
      ...READS,
      steps: [step(0, 8, { statementClass: 'ddl', command: 'VACUUM', noTransaction: true })]
    };
    const { caller, scriptRuns } = build({ tab, script: commands });
    await caller.executeScript(scriptInput());
    expect(scriptRuns[0]?.executionOptions.timeoutMs).toBe(SQL_SCRIPT_MAX_MS);
  });

  it('the time limit of a long script is at most the most a script runs', async () => {
    const many: SqlScriptPlan = { ...READS, steps: Array.from({ length: 200 }, () => step(0, 8)) };
    const { caller, scriptRuns } = build({ tab, script: many });
    await caller.executeScript(scriptInput());
    expect(scriptRuns[0]?.executionOptions.timeoutMs).toBe(SQL_SCRIPT_MAX_MS);
  });

  it("a script with a destructive write needs the script's token, and a Run's token does not do", async () => {
    const reviews = new WriteReviews();
    const { caller, scriptRuns } = build({ tab, script: WRITES, deps: { writeReviews: reviews } });
    const missing = await rejection<TrpcError>(caller.executeScript(scriptInput()));
    expect(missing).toMatchObject({ code: 'BAD_REQUEST', message: WRITE_REVIEW_REQUIRED_TEXT });
    const review = await caller.prepareScriptReview(reviewInput());
    expect(review).toMatchObject({
      text: SCRIPT_TEXT,
      command: 'SCRIPT',
      statementClass: 'dml',
      reasons: ['destructive'],
      parameters: [{ name: '1', text: 'v' }],
      script: { statements: 2, writes: 1 }
    });
    await caller.executeScript(scriptInput({ writeReviewToken: review.token }));
    expect(scriptRuns).toHaveLength(1);
    expect(scriptRuns[0]?.policy).toMatchObject({ reviewed: true, destructive: true });
  });

  it('a script with DDL is reviewed as ddl; a script that needs no review has none', async () => {
    const ddl: SqlScriptPlan = {
      ...WRITES,
      steps: [step(0, 8, { statementClass: 'ddl', command: 'DROP', destructive: true })]
    };
    const reviews = new WriteReviews();
    const drop = build({ tab, script: ddl, deps: { writeReviews: reviews } });
    expect((await drop.caller.prepareScriptReview(reviewInput())).statementClass).toBe('ddl');
    const reads = build({ tab, script: READS, deps: { writeReviews: reviews } });
    const none = await rejection<TrpcError>(reads.caller.prepareScriptReview(reviewInput()));
    expect(none).toMatchObject({ code: 'BAD_REQUEST', message: 'This script needs no review.' });
  });

  it("a script's review names its writes' targets, and waits while a write runs", async () => {
    const reviews = new WriteReviews();
    // The read step names `reads`: only the statements that write count.
    const targets = (plan: SqlRunPlan) =>
      plan.facts.statementClass === 'read' ? ['reads'] : ['sales'];
    const named = build({ tab, script: WRITES, targets, deps: { writeReviews: reviews } });
    expect((await named.caller.prepareScriptReview(reviewInput())).schema).toBe('sales');
    const busy = build({
      tab,
      script: WRITES,
      deps: { writeReviews: reviews, writeRunning: () => true }
    });
    const error = await rejection<TrpcError>(busy.caller.prepareScriptReview(reviewInput()));
    expect(error).toMatchObject({ code: 'FORBIDDEN', message: WRITE_BUSY_TEXT });
  });

  it("a statement's refusal refuses the script; a refusal the tab does not show is FORBIDDEN", async () => {
    const refused = build({
      tab,
      script: new StatementNotSupportedError(
        'set',
        'Statement 2 of the script: SET is not supported'
      )
    });
    const error = await rejection<TrpcError>(refused.caller.executeScript(scriptInput()));
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Statement 2 of the script: SET is not supported'
    });
    const hidden = build({
      tab,
      script: READS,
      outcome: {
        state: 'rejected',
        operationId: 'op-1',
        target: {},
        message: 'A run of this tab is in flight',
        result: { operationId: 'op-1' },
        published: false
      } as never
    });
    const busy = await rejection<TrpcError>(hidden.caller.executeScript(scriptInput()));
    expect(busy).toMatchObject({ code: 'FORBIDDEN', message: 'A run of this tab is in flight' });
  });
});

describe('Run all in Manual commit: the tab transaction', () => {
  const SCRIPT_TEXT = 'SELECT 1; DELETE FROM t';
  const step = (start: number, end: number, facts: Partial<SqlRunPlan['facts']> = {}) => ({
    text: SCRIPT_TEXT.slice(start, end),
    sourceStartUtf16: start,
    sourceEndUtf16: end,
    prefixUtf16: 0,
    facts: { statementClass: 'read' as const, command: 'SELECT', destructive: false, ...facts }
  });
  const READS: SqlScriptPlan = {
    steps: [step(0, 8), step(10, 23)],
    sourceStartUtf16: 0,
    sourceEndUtf16: 23
  };
  const WRITES: SqlScriptPlan = {
    steps: [step(0, 8), step(10, 23, { statementClass: 'dml', command: 'DELETE' })],
    sourceStartUtf16: 0,
    sourceEndUtf16: 23
  };
  const tab = { request: request(SCRIPT_TEXT) };

  it('a script that writes opens the transaction, runs in it and stops at its first error', async () => {
    const fake = fakeSession();
    const { caller, scriptRuns, planOptions } = build({ tab, script: WRITES, session: fake });
    await caller.executeScript(execute({ session: true, onError: 'continue' }));
    expect(fake.calls).toEqual(['begin tab-1 shop']);
    expect(planOptions[0]).toMatchObject({ transaction: true });
    expect(scriptRuns[0]?.policy).toMatchObject({ inSession: true, onError: 'stop' });
  });

  it('an open transaction takes the script with no BEGIN; a script of reads opens none', async () => {
    const open = fakeSession({ open: true });
    const joined = build({ tab, script: READS, session: open });
    await joined.caller.executeScript(execute({ session: true }));
    expect(open.calls).toEqual([]);
    expect(joined.scriptRuns[0]?.policy.inSession).toBe(true);
    const none = fakeSession();
    const alone = build({ tab, script: READS, session: none });
    await alone.caller.executeScript(execute({ session: true, onError: 'continue' }));
    expect(none.calls).toEqual([]);
    expect(alone.scriptRuns[0]?.policy).toMatchObject({ onError: 'continue' });
    expect(alone.scriptRuns[0]?.policy).not.toHaveProperty('inSession');
  });

  it('with none open, a script of commands outside a transaction runs alone; one that writes keeps the refusal', async () => {
    const inTransaction = new StatementNotSupportedError(
      'maintenance',
      'Statement 1 of the script: VACUUM cannot run inside a transaction.'
    );
    const commands: SqlScriptPlan = {
      steps: [
        step(0, 8, { statementClass: 'ddl', command: 'VACUUM', noTransaction: true }),
        step(10, 23)
      ],
      sourceStartUtf16: 0,
      sourceEndUtf16: 23
    };
    const byTransaction = (plan: SqlScriptPlan) => (options: { transaction?: boolean }) =>
      options.transaction === true ? inTransaction : plan;
    const none = fakeSession();
    const alone = build({ tab, script: byTransaction(commands), session: none });
    await alone.caller.executeScript(execute({ session: true }));
    expect(
      alone.planOptions.map((options) => (options as { transaction?: boolean }).transaction)
    ).toEqual([true, false]);
    expect(none.calls).toEqual([]);
    expect(alone.scriptRuns[0]?.policy).not.toHaveProperty('inSession');
    // A script that also writes opens the transaction, so the command is refused there.
    const mixed: SqlScriptPlan = {
      ...commands,
      steps: [commands.steps[0]!, step(10, 23, { statementClass: 'dml', command: 'DELETE' })]
    };
    const writes = build({ tab, script: byTransaction(mixed), session: fakeSession() });
    expect(await rejection(writes.caller.executeScript(execute({ session: true })))).toMatchObject({
      code: 'BAD_REQUEST',
      message: inTransaction.message
    });
    expect(writes.scriptRuns).toEqual([]);
    // An open transaction refuses it with no second plan.
    const open = build({
      tab,
      script: byTransaction(commands),
      session: fakeSession({ open: true })
    });
    expect(await rejection(open.caller.executeScript(execute({ session: true })))).toMatchObject({
      code: 'BAD_REQUEST'
    });
    expect(open.planOptions).toHaveLength(1);
  });

  it("an assistant draft refuses Manual commit's Run all", async () => {
    const fake = fakeSession();
    const assistant = build({
      tab: { ...tab, origin: 'mcp' },
      script: WRITES,
      session: fake
    });
    expect(
      await rejection(assistant.caller.executeScript(execute({ session: true })))
    ).toMatchObject({ code: 'FORBIDDEN', message: NO_SESSION_FOR_ASSISTANT_TEXT });
    expect(fake.calls).toEqual([]);
    expect(assistant.scriptRuns).toEqual([]);
  });

  it("a plain script's token never runs it in the tab transaction, and the review says it runs there", async () => {
    const reviews = new WriteReviews();
    const destructive: SqlScriptPlan = {
      ...WRITES,
      steps: [
        step(0, 8),
        step(10, 23, { statementClass: 'dml', command: 'DELETE', destructive: true })
      ]
    };
    const { caller, scriptRuns } = build({
      tab,
      script: destructive,
      session: fakeSession(),
      deps: { writeReviews: reviews }
    });
    const plain = await caller.prepareScriptReview(reviewInput());
    expect(
      await rejection(
        caller.executeScript(execute({ session: true, writeReviewToken: plain.token }))
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    const own = await caller.prepareScriptReview(reviewInput({ session: true }));
    expect(own.script).toMatchObject({ statements: 2, writes: 1, session: true });
    await caller.executeScript(execute({ session: true, writeReviewToken: own.token }));
    expect(scriptRuns[0]?.policy.inSession).toBe(true);
  });
});

describe('providerTabs.create and updateView', () => {
  it('refuses a request of another engine than the profile with the engine name', async () => {
    const { caller, created } = build();
    const error = await rejection<TrpcError>(
      caller.create({
        connectionId: 'pg-1',
        request: {
          version: 1,
          providerId: 'clickhouse',
          kind: 'sql',
          database: 'default',
          schema: null,
          text: 'SELECT 1',
          parameters: []
        }
      })
    );
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'The request is not a PostgreSQL request'
    });
    expect(created).toEqual([]);
  });

  it('a title the caller gives wins over the name of the Browse', async () => {
    const { caller, created, locator } = build();
    await caller.create({ connectionId: 'pg-1', browse: locator as never, title: 'Mine' });
    await caller.create({ connectionId: 'pg-1', browse: locator as never });
    await caller.create({ connectionId: 'pg-1', request: request() });
    expect(created.map((fields) => fields['title'])).toEqual([
      'Mine',
      'orders',
      DEFAULT_PROVIDER_TAB_TITLE
    ]);
  });

  it('a Browse from a detached window passes autorun to the tab, else none', async () => {
    const { caller, created, locator } = build();
    await caller.create({ connectionId: 'pg-1', browse: locator as never, autorun: true });
    await caller.create({ connectionId: 'pg-1', browse: locator as never });
    expect(created[0]).toMatchObject({ autorun: true });
    expect(created[1]).not.toHaveProperty('autorun');
  });

  it('free SQL text takes no autorun; a saved query with its favoriteId does', async () => {
    const { caller, created } = build();
    const refused = await rejection<TrpcError>(
      caller.create({ connectionId: 'pg-1', request: request('SELECT 1'), autorun: true })
    );
    expect(refused).toMatchObject({ code: 'BAD_REQUEST' });
    expect(refused.message).toContain(AUTORUN_NEEDS_A_SOURCE_TEXT);
    expect(created).toEqual([]);
    await caller.create({
      connectionId: 'pg-1',
      request: request('SELECT 1'),
      favoriteId: 'fav-1',
      autorun: true
    });
    expect(created[0]).toMatchObject({ autorun: true, favoriteId: 'fav-1' });
  });

  it('a Browse draft keeps the relation it came from', async () => {
    const { caller, created, locator } = build();
    await caller.create({ connectionId: 'pg-1', browse: locator as never });
    expect(created[0]).toMatchObject({ originResource: locator });
    await caller.create({ connectionId: 'pg-1', request: request() });
    expect(created[1]).not.toHaveProperty('originResource');
  });

  it('a draft the user opens formats first; with no flag, or text it cannot format, it stays', async () => {
    const { caller, created, locator } = build();
    await caller.create({ connectionId: 'pg-1', browse: locator as never, format: true });
    await caller.create({
      connectionId: 'pg-1',
      request: request('select a,b from t'),
      format: true
    });
    await caller.create({ connectionId: 'pg-1', request: request('select a,b from t') });
    // An open string: the package cannot read it, so the text goes in as it was.
    await caller.create({ connectionId: 'pg-1', request: request("select 'open"), format: true });
    expect(created.map((fields) => (fields['request'] as SqlRequest).text)).toEqual([
      'SELECT\n  *\nFROM\n  public.orders',
      'select\n  a,\n  b\nfrom\n  t',
      'select a,b from t',
      "select 'open"
    ]);
  });

  it("Browse's columns open on few lines; another draft takes one column a line", async () => {
    const columns = Array.from({ length: 12 }, (_, i) => `"c${i}"`).join(', ');
    const { caller, created, locator } = build({
      browseText: `SELECT ${columns} FROM "public"."orders"`
    });
    await caller.create({ connectionId: 'pg-1', browse: locator as never, format: true });
    await caller.create({
      connectionId: 'pg-1',
      request: request('SELECT a, b FROM t'),
      format: true
    });
    expect(created.map((fields) => (fields['request'] as SqlRequest).text)).toEqual([
      [
        'SELECT',
        '  "c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c11"',
        'FROM',
        '  "public"."orders"'
      ].join('\n'),
      'SELECT\n  a,\n  b\nFROM\n  t'
    ]);
  });

  it('a draft this build cannot read takes no view change', async () => {
    const { caller, viewSaves } = build({ tab: { unavailable: 'version' } });
    const error = await rejection<TrpcError & { cause?: unknown }>(
      caller.updateView({ tabId: 'tab-1', patch: { view: 'raw' } })
    );
    expect(error.code).toBe('PRECONDITION_FAILED');
    expect(error.message).toBe(new TabUnavailableError('tab-1').message);
    expect(viewSaves).toEqual([]);
    const ok = build();
    await ok.caller.updateView({ tabId: 'tab-1', patch: { view: 'raw' } });
    expect(ok.viewSaves).toHaveLength(1);
  });

  // The dragged editor height and the preview drawer save as view state, bounded.
  it('takes the editor height and the preview drawer, and refuses one out of bounds', async () => {
    const { caller, viewSaves } = build();
    await caller.updateView({ tabId: 'tab-1', patch: { editorSplitSize: 42.5 } });
    await caller.updateView({
      tabId: 'tab-1',
      patch: { previewDrawer: { open: true, width: 300 } }
    });
    expect(viewSaves).toHaveLength(2);
    for (const patch of [
      { editorSplitSize: 101 },
      { editorSplitSize: -1 },
      { previewDrawer: { open: true, width: 20 } }
    ]) {
      const error = await rejection<TrpcError>(caller.updateView({ tabId: 'tab-1', patch }));
      expect(error.code).toBe('BAD_REQUEST');
    }
    expect(viewSaves).toHaveLength(2);
  });
});

describe('the tab transaction routes', () => {
  it('reads, commits with the profile revision, and rolls back the tab transaction', async () => {
    const fake = fakeSession({ open: true });
    const { caller } = build({ session: fake });
    expect(await caller.sessionState({ tabId: 'tab-1' })).toMatchObject({ state: 'open' });
    expect(await caller.sessionCommit({ tabId: 'tab-1' })).toEqual({
      outcome: 'committed',
      affectedRows: '1'
    });
    await caller.sessionBegin({ tabId: 'tab-1' });
    expect(await caller.sessionRollback({ tabId: 'tab-1' })).toEqual({ state: 'none' });
    expect(fake.calls).toEqual(['commit tab-1 7', 'begin tab-1 shop', 'rollback tab-1']);
  });

  it('an engine with none and an assistant draft are refused', async () => {
    const none = build();
    const error = (await rejection(none.caller.sessionState({ tabId: 'tab-1' }))) as TrpcError;
    expect(error).toMatchObject({ code: 'BAD_REQUEST', message: NO_SESSION_ENGINE_TEXT });
    const fake = fakeSession();
    const assistant = build({ session: fake, tab: { origin: 'mcp' } });
    const refused = (await rejection(
      assistant.caller.sessionBegin({ tabId: 'tab-1' })
    )) as TrpcError;
    expect(refused).toMatchObject({ code: 'FORBIDDEN', message: NO_SESSION_FOR_ASSISTANT_TEXT });
    expect(fake.calls).toEqual([]);
  });

  it('a session refusal maps by its code; another error passes', async () => {
    const limit = build({
      session: fakeSession({ beginError: sessionRefusal('SESSION_LIMIT', 'At most 2') })
    });
    expect(await rejection(limit.caller.sessionBegin({ tabId: 'tab-1' }))).toMatchObject({
      code: 'CONFLICT',
      message: 'At most 2'
    });
    const none = build({
      session: fakeSession({ rollbackError: sessionRefusal('SESSION_NONE', 'No transaction') })
    });
    expect(await rejection(none.caller.sessionRollback({ tabId: 'tab-1' }))).toMatchObject({
      code: 'BAD_REQUEST'
    });
    const other = build({ session: fakeSession({ rollbackError: new Error('socket') }) });
    expect(await rejection(other.caller.sessionRollback({ tabId: 'tab-1' }))).toMatchObject({
      code: 'INTERNAL_SERVER_ERROR'
    });
  });

  it('an open transaction refuses Run all, and takes the Run with the session plan', async () => {
    const fake = fakeSession({ open: true });
    const { caller, planOptions, runs } = build({
      session: fake,
      script: { steps: [], sourceStartUtf16: 0, sourceEndUtf16: 0 } as never,
      plan: planOf({ destructive: false })
    });
    expect(await rejection(caller.executeScript(execute()))).toMatchObject({
      code: 'BAD_REQUEST',
      message: SCRIPT_IN_SESSION_TEXT
    });
    await caller.execute(execute());
    expect(planOptions.at(-1)).toMatchObject({ session: { schema: 'public' } });
    expect(runs[0]?.policy).toMatchObject({ session: true });
  });
});

describe('a BEGIN on the wire', () => {
  it('refuses a Run that would run outside the transaction, and runs nothing', async () => {
    const { caller, runs } = build({
      session: fakeSession({ opening: true }),
      plan: planOf({ destructive: false })
    });
    expect(await rejection(caller.execute(execute()))).toMatchObject({
      code: 'CONFLICT',
      message: SESSION_OPENED_TEXT
    });
    expect(runs).toEqual([]);
  });
});

describe('providerTabs.execute in Manual commit', () => {
  const manual = (over: Record<string, unknown> = {}) => execute({ manualCommit: true, ...over });

  it('a write opens the tab transaction after its review and runs in it', async () => {
    const fake = fakeSession();
    const { caller, planOptions, runs } = build({
      session: fake,
      plan: planOf({ destructive: false })
    });
    await caller.execute(manual());
    expect(fake.calls).toEqual(['begin tab-1 shop']);
    expect(planOptions[0]).toMatchObject({ session: { schema: 'public' } });
    expect(runs[0]?.policy).toMatchObject({ session: true });
  });

  it('a write that needs a review opens nothing without its token', async () => {
    const fake = fakeSession();
    const { caller } = build({ session: fake });
    expect(await rejection(caller.execute(manual()))).toMatchObject({ code: 'BAD_REQUEST' });
    expect(fake.calls).toEqual([]);
  });

  it('a plain read runs alone; a SET or RESET opens the transaction', async () => {
    const read = fakeSession();
    const reads = build({
      session: read,
      plan: planOf({ statementClass: 'read', command: 'SELECT', destructive: false })
    });
    await reads.caller.execute(manual());
    expect(read.calls).toEqual([]);
    expect(reads.runs[0]?.policy).not.toHaveProperty('session');
    for (const command of ['SET', 'RESET']) {
      const fake = fakeSession();
      const setting = build({
        session: fake,
        plan: planOf({ statementClass: 'read', command, destructive: false })
      });
      await setting.caller.execute(manual());
      expect(fake.calls).toEqual(['begin tab-1 shop']);
    }
  });

  it('Explain, a run on open, an assistant draft and an engine with none open nothing', async () => {
    const plan = planOf({ destructive: false });
    const explain = fakeSession();
    const explained = build({ session: explain, plan });
    await explained.caller.execute(manual({ explain: true }));
    expect(explain.calls).toEqual([]);
    expect(explained.runs[0]?.policy).not.toHaveProperty('session');
    // An assistant's draft refuses Manual commit: it would commit each write.
    const assistant = fakeSession();
    const drafted = build({ session: assistant, plan, tab: { origin: 'mcp' } });
    expect(await rejection(drafted.caller.execute(manual()))).toMatchObject({
      code: 'FORBIDDEN',
      message: NO_SESSION_FOR_ASSISTANT_TEXT
    });
    expect(assistant.calls).toEqual([]);
    const onOpen = fakeSession();
    const opened = build({
      session: onOpen,
      plan: planOf({ statementClass: 'read', command: 'SELECT', destructive: false })
    });
    await opened.caller.execute(manual({ autoRun: true }));
    expect(onOpen.calls).toEqual([]);
    const none = build({ plan });
    await none.caller.execute(manual());
    expect(none.runs[0]?.policy).not.toHaveProperty('session');
  });

  it('a Run that lost the race for BEGIN joins the transaction; another refusal is the error', async () => {
    const raced = fakeSession({
      beginError: sessionRefusal('SESSION_OPEN', 'Open already'),
      openOnBeginError: true
    });
    const won = build({ session: raced, plan: planOf({ destructive: false }) });
    await won.caller.execute(manual());
    expect(won.runs[0]?.policy).toMatchObject({ session: true });
    // The other BEGIN is still on the wire: nothing to join yet.
    const opening = fakeSession({ beginError: sessionRefusal('SESSION_OPEN', 'Opening') });
    const early = build({ session: opening, plan: planOf({ destructive: false }) });
    expect(await rejection(early.caller.execute(manual()))).toMatchObject({
      code: 'CONFLICT',
      message: SESSION_OPENED_TEXT
    });
    expect(early.runs).toEqual([]);
    const limit = fakeSession({ beginError: sessionRefusal('SESSION_LIMIT', 'At most 2') });
    const refused = build({ session: limit, plan: planOf({ destructive: false }) });
    expect(await rejection(refused.caller.execute(manual()))).toMatchObject({
      code: 'CONFLICT',
      message: 'At most 2'
    });
    expect(refused.runs).toEqual([]);
  });

  it('a refused run rolls back the empty transaction it opened', async () => {
    const fake = fakeSession();
    const { caller } = build({
      session: fake,
      plan: planOf({ destructive: false }),
      outcome: {
        state: 'rejected',
        operationId: 'op-1',
        target: {},
        message: 'Read-only connection',
        result: { operationId: 'op-1' },
        published: true
      } as never
    });
    await caller.execute(manual());
    expect(fake.calls).toEqual(['begin tab-1 shop', 'rollback tab-1']);
  });

  it('the review plans the statement as the Run does', async () => {
    const { caller, planOptions } = build({
      session: fakeSession(),
      deps: { writeReviews: new WriteReviews() }
    });
    await caller.prepareWriteReview(reviewInput({ manualCommit: true }));
    expect(planOptions[0]).toMatchObject({ session: { schema: 'public' } });
  });
});
