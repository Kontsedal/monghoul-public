import { describe, expect, it } from 'bun:test';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { runWithMCPActivityContext } from '@sidecar/mcp/activity/mcpActivityContext';
import {
  executeSqlQuery,
  SQL_OPERATION_EXPIRED_TEXT,
  type SqlQueryContext
} from '@sidecar/mcp/tools/query/sqlQueryExecute';
import { postgresqlSqlAdapter } from '@sidecar/providers/postgresql/contract/postgresqlSqlAdapter';
import type {
  PostgresqlRunInput,
  PostgresqlRunProfile
} from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import { selectPostgresqlStatement } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import { OperationExpiredError } from '@sidecar/providers/providerUnavailable';
import { createSqlProviders } from '@sidecar/providers/sql/run/sqlProviders';

/**
 * The run input `query_execute` builds for a PostgreSQL read: the executed statement, an MCP owner
 * and authorization scoped to the request's database, the MCP origin, the row cap and a draft at
 * revision 1. The live cases are in `postgresqlMcpReads.integration.test.ts`.
 */

const PROFILE = {
  id: 'pg-1',
  providerId: 'postgresql',
  name: 'Shop',
  target: {
    revision: 4,
    config: { resultCap: 1000, queryTimeoutMs: 30_000 }
  },
  storeResultDocs: 'on'
} as unknown as PostgresqlRunProfile;

const REQUEST: SqlRequest = {
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: 'sales',
  text: '  SELECT id FROM orders;  ',
  parameters: []
};

function harness(
  mode: 'tab' | 'headless',
  checkClientId: () => void = () => {},
  availability = 'available',
  /** The profile's policy, and the receipt an ID has. */
  write: {
    accessMode?: 'read-only' | 'read-write';
    writeProtection?: boolean;
    receipt?: { submittedDigest: string; requesterId?: string } | null;
  } = {}
) {
  const runs: PostgresqlRunInput[] = [];
  const tabs: string[] = [];
  const answered: string[] = [];
  const context: SqlQueryContext = {
    deps: {
      mcpSettings: {
        get: () => ({
          toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
          skipQueryTabs: false
        })
      },
      workspaceModel: {
        addProviderTab: async () => {
          tabs.push('tab-1');
          return { id: 'tab-1' };
        }
      },
      profileService: {
        get: async () => ({
          providerId: 'postgresql',
          availability,
          name: 'Shop',
          configRevision: 4,
          config: { resultCap: 1000, accessMode: write.accessMode ?? 'read-write' },
          settings: { writeProtection: write.writeProtection ?? false, storeResultDocs: 'on' }
        })
      },
      queryRunCoordinator: {
        checkClientId,
        registry: { lookup: () => ({ kind: 'unknown' }) }
      },
      // The runtime's SQL table with PostgreSQL's run.
      sqlProviders: createSqlProviders([
        postgresqlSqlAdapter({
          run: {
            select: selectPostgresqlStatement,
            receiptOf: () => write.receipt ?? null,
            profile: async () => PROFILE,
            run: async (input: PostgresqlRunInput) => {
              runs.push(input);
              return {
                state: 'completed',
                operationId: input.operationId,
                target: { providerId: 'postgresql', connectionId: 'pg-1', configRevision: 4 },
                status: 'success',
                result: {} as never,
                published: true
              };
            }
          }
        })
      ])
    } as unknown as SqlQueryContext['deps'],
    exclusiveSetup: async () => () => {},
    operationAnswer: async (operationId: string) => {
      answered.push(operationId);
      return { content: [] };
    },
    // No review holds the ID, and the policy allows the run.
    review: {
      deps: { approvalBroker: { findByOperationId: () => undefined } }
    } as unknown as SqlQueryContext['review']
  };
  const call = {
    operationId: 'GEN.op-1',
    connectionId: 'pg-1',
    request: REQUEST,
    resultLimit: 25,
    mode,
    title: undefined,
    extra: { sessionId: 'session-1' },
    left: () => 1000
  };
  return { context, call, runs, tabs, answered };
}

describe('executeSqlQuery', () => {
  it('runs the selected statement as an MCP read in a new draft', async () => {
    const { context, call, runs } = harness('tab');
    await runWithMCPActivityContext({ transportGeneration: 7 } as never, () =>
      executeSqlQuery(context, call)
    );
    expect(runs).toHaveLength(1);
    const input = runs[0] as PostgresqlRunInput;
    expect(input).toMatchObject({
      operationId: 'GEN.op-1',
      tabId: 'tab-1',
      configRevision: 4,
      origin: 'mcp',
      request: { ...REQUEST, text: 'SELECT id FROM orders' },
      authorization: {
        kind: 'mcp',
        toolName: 'query_execute',
        scope: { connectionId: 'pg-1', database: 'shop' }
      },
      // The call's transport generation owns it, so the end of the MCP transport stops it.
      owner: { kind: 'mcp', transportGeneration: 7, sessionId: 'session-1' },
      executionOptions: { resultLimit: 25, timeoutMs: 30_000 },
      publication: 'query-result'
    });
    expect(input.policy).toMatchObject({
      statementClass: 'read',
      mode: 'cursor',
      logOrigin: 'mcp',
      requestRevision: 1
    });
  });

  it('refuses an operation ID of the wrong form before any draft or run', async () => {
    const { context, call, runs, tabs } = harness('tab', () => {
      throw Object.assign(new Error('The operationId must start with the runtime generation.'), {
        code: 'INVALID_OPERATION_ID'
      });
    });
    const answer = await executeSqlQuery(context, call);
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer)).toContain('INVALID_OPERATION_ID');
    expect(runs).toHaveLength(0);
    expect(tabs).toHaveLength(0);
  });

  it('refuses a profile this build cannot read before any draft or run', async () => {
    const { context, call, runs, tabs } = harness('tab', () => {}, 'unavailable');
    const answer = await executeSqlQuery(context, call);
    expect(JSON.stringify(answer)).toContain('PROFILE_NOT_FOUND');
    expect(runs).toHaveLength(0);
    expect(tabs).toHaveLength(0);
  });

  it('runs with no draft and no request revision in headless mode', async () => {
    const { context, call, runs } = harness('headless');
    await executeSqlQuery(context, call);
    const input = runs[0] as PostgresqlRunInput;
    expect(input.tabId).toBeUndefined();
    expect(input.policy.requestRevision).toBeUndefined();
  });
});

describe("an assistant's write", () => {
  const writeCall = (call: ReturnType<typeof harness>['call'], text: string) => ({
    ...call,
    request: { ...call.request, text }
  });

  it("a plain write runs as the assistant's, with the call's digest for its receipt", async () => {
    const { context, call, runs } = harness('headless');
    await executeSqlQuery(context, writeCall(call, 'UPDATE orders SET v = 1 WHERE id = 1'));
    expect(runs).toHaveLength(1);
    const input = runs[0] as PostgresqlRunInput;
    expect(input.policy).toMatchObject({
      statementClass: 'dml',
      command: 'UPDATE',
      reviewed: false
    });
    expect(input.policy.submittedDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(input.authorization).toMatchObject({ kind: 'mcp' });
  });

  it('a read-only connection refuses a write before any review, draft or run', async () => {
    const { context, call, runs, tabs } = harness('tab', () => {}, 'available', {
      accessMode: 'read-only'
    });
    const answer = await executeSqlQuery(
      context,
      writeCall(call, 'DELETE FROM orders WHERE id = 1')
    );
    expect(JSON.stringify(answer)).toContain('WRITE_DISABLED');
    expect(runs).toHaveLength(0);
    expect(tabs).toHaveLength(0);
  });

  it('an ID with a receipt of another request conflicts; the same request runs with no new draft', async () => {
    const other = harness('tab', () => {}, 'available', { receipt: { submittedDigest: 'other' } });
    const conflict = await executeSqlQuery(
      other.context,
      writeCall(other.call, 'UPDATE orders SET v = 1 WHERE id = 1')
    );
    expect(JSON.stringify(conflict)).toContain('REQUEST_CONFLICT');
    expect(other.runs).toHaveLength(0);

    // The same call: its digest is what the first call's receipt kept.
    const first = harness('headless');
    await executeSqlQuery(
      first.context,
      writeCall(first.call, 'UPDATE orders SET v = 1 WHERE id = 1')
    );
    const kept = (first.runs[0] as PostgresqlRunInput).policy.submittedDigest as string;
    const same = harness('tab', () => {}, 'available', { receipt: { submittedDigest: kept } });
    await executeSqlQuery(
      same.context,
      writeCall(same.call, 'UPDATE orders SET v = 1 WHERE id = 1')
    );
    // The coordinator answers it from the receipt; no second draft opens.
    expect(same.runs).toHaveLength(1);
    expect(same.tabs).toHaveLength(0);
  });
});

describe('an ID of an earlier runtime', () => {
  const UPDATE = 'UPDATE orders SET v = 1 WHERE id = 1';
  const expired = () => {
    throw new OperationExpiredError('OLD.op-1');
  };
  const withText = (call: ReturnType<typeof harness>['call'], text: string) => ({
    ...call,
    request: { ...call.request, text }
  });
  /** The digest the first call's receipt kept: the same call in this runtime. */
  async function keptDigest(): Promise<string> {
    const first = harness('headless');
    await executeSqlQuery(first.context, withText(first.call, UPDATE));
    return (first.runs[0] as PostgresqlRunInput).policy.submittedDigest as string;
  }

  it('the same request answers from its receipt, with no review, draft or run', async () => {
    const h = harness('tab', expired, 'available', {
      receipt: { submittedDigest: await keptDigest() }
    });
    await executeSqlQuery(h.context, withText(h.call, UPDATE));
    expect(h.answered).toEqual(['GEN.op-1']);
    expect(h.runs).toHaveLength(0);
    expect(h.tabs).toHaveLength(0);
  });

  it('another request under the ID conflicts; with no receipt the text says to check first', async () => {
    const other = harness('tab', expired, 'available', { receipt: { submittedDigest: 'other' } });
    expect(
      JSON.stringify(await executeSqlQuery(other.context, withText(other.call, UPDATE)))
    ).toContain('REQUEST_CONFLICT');
    const none = harness('tab', expired);
    const answer = JSON.stringify(await executeSqlQuery(none.context, withText(none.call, UPDATE)));
    expect(answer).toContain('OPERATION_EXPIRED');
    expect(answer).toContain(SQL_OPERATION_EXPIRED_TEXT);
    expect(answer).not.toContain('Run it again with a new operation ID');
    expect([...other.runs, ...none.runs, ...other.answered, ...none.answered]).toEqual([]);
  });

  it("the user's own write under the ID is never the assistant's: it conflicts", async () => {
    const digest = await keptDigest();
    for (const check of [expired, () => {}]) {
      const h = harness('tab', check, 'available', {
        receipt: { submittedDigest: digest, requesterId: 'user' }
      });
      expect(JSON.stringify(await executeSqlQuery(h.context, withText(h.call, UPDATE)))).toContain(
        'REQUEST_CONFLICT'
      );
      expect([...h.runs, ...h.answered]).toEqual([]);
    }
  });
});

describe("an assistant's query parameters", () => {
  const withValues = (
    call: ReturnType<typeof harness>['call'],
    text: string,
    parameters: SqlRequest['parameters']
  ) => ({ ...call, request: { ...call.request, text, parameters } });

  it('binds the values of $1 as the plan found them, and its digest holds them', async () => {
    const { context, call, runs } = harness('headless');
    await executeSqlQuery(
      context,
      withValues(call, 'SELECT id FROM orders WHERE id = $1', [{ typeOid: null, text: '7' }])
    );
    expect(runs).toHaveLength(1);
    const input = runs[0] as PostgresqlRunInput;
    expect(input.request.parameters).toEqual([{ name: '1', typeOid: null, text: '7' }]);
    const other = harness('headless');
    await executeSqlQuery(
      other.context,
      withValues(other.call, 'SELECT id FROM orders WHERE id = $1', [{ typeOid: null, text: '8' }])
    );
    // Another value is another request: a retry must send the same values.
    expect(input.policy.submittedDigest).not.toBe(
      (other.runs[0] as PostgresqlRunInput).policy.submittedDigest
    );
  });

  it('a missing value is rejected with its name before any draft or run', async () => {
    const { context, call, runs, tabs } = harness('tab');
    const answer = JSON.stringify(
      await executeSqlQuery(
        context,
        withValues(call, 'SELECT $1, $2', [{ typeOid: null, text: 'a' }])
      )
    );
    expect(answer).toContain('$2');
    expect(runs).toHaveLength(0);
    expect(tabs).toHaveLength(0);
  });

  it('a read-only connection still refuses a write with values', async () => {
    const { context, call, runs } = harness('tab', () => {}, 'available', {
      accessMode: 'read-only'
    });
    const answer = await executeSqlQuery(
      context,
      withValues(call, 'DELETE FROM orders WHERE id = $1', [{ typeOid: null, text: '7' }])
    );
    expect(JSON.stringify(answer)).toContain('WRITE_DISABLED');
    expect(runs).toHaveLength(0);
  });
});
