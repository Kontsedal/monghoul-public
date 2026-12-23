/**
 * The test SQL provider: an in-memory engine with one table, `items` (`id`, `note`), that proves
 * the SQL seam with a second engine. Its adapter goes in a SQL provider table a test passes to the
 * routes and to MCP; its executor registers on the runtime's real coordinator, and it writes the
 * tab's results through the workspace's real tab runs and its writes' receipts through the real
 * receipts model. No production registry holds it.
 *
 * Its statements: `SELECT * FROM items` (every row), `SELECT ... WHERE id = <n>` (one row), an
 * `INSERT INTO items VALUES (<id>, '<note>')` and `DELETE FROM items [WHERE id = <n>]`; Explain
 * of a read puts `EXPLAIN ` before it and answers one `QUERY PLAN` cell. Anything else is refused.
 */

import { registerTestSqlProvider, type SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  SQL_RESULT_VERSION,
  type SqlColumn,
  type SqlResult,
  type SqlResultClass,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import {
  SqlSelectionError,
  StatementNotSupportedError
} from '@sidecar/providers/providerUnavailable';
import type { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';
import type {
  ProviderRunContext,
  ProviderTabResults,
  QueryExecutor
} from '@sidecar/providers/run/queryRunTypes';
import type {
  SqlProviderAdapter,
  SqlRunPlan,
  SqlRunProfile
} from '@sidecar/providers/sql/run/sqlProviders';
import { testSqlRequestSchema } from '@sidecar/providers/sql/run/sqlRequestSchema';
import type { ProviderWriteReceiptsModel } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { receiptResult } from '@sidecar/providers/writes/writeReceiptResult';

export const TEST_SQL = 'test-sql' as const;
// The codecs take a test provider only once a test registers it.
registerTestSqlProvider(TEST_SQL);
export const TEST_SQL_DATABASE = 'mem';

interface TestPolicy {
  statementClass: SqlResultClass;
  command: string;
  logOrigin: 'user' | 'mcp';
  requestRevision?: number;
  reviewed?: boolean;
  requestedResultLimit?: number | null;
  submittedDigest?: string;
}

type TestInput = Parameters<QueryExecutor<SqlRequest, TestPolicy, SqlRunProfile>['execute']>[0];

const COLUMNS: SqlColumn[] = [
  { id: 'c0', ordinal: 0, name: 'id', typeName: 'int', format: 'test-text', category: 'integer' },
  { id: 'c1', ordinal: 1, name: 'note', typeName: 'text', format: 'test-text', category: 'text' }
];

/** A test request on the test database. */
export function testSqlRequest(text: string): SqlRequest {
  return {
    version: 1,
    providerId: TEST_SQL,
    kind: 'sql',
    database: TEST_SQL_DATABASE,
    schema: null,
    text,
    parameters: []
  };
}

/** The test engine's statement classes. */
function classify(text: string): { statementClass: SqlResultClass; command: string } {
  if (/^select\b/i.test(text)) return { statementClass: 'read', command: 'SELECT' };
  if (/^insert\s+into\s+items\b/i.test(text)) return { statementClass: 'dml', command: 'INSERT' };
  if (/^delete\s+from\s+items\b/i.test(text)) return { statementClass: 'dml', command: 'DELETE' };
  throw new StatementNotSupportedError(
    'unlisted-statement',
    `${text.split(/\s/)[0]} does not run here.`
  );
}

/** The test provider: its rows, its adapter, its executor and the profile it runs as. */
export function createTestSqlProvider(deps: {
  coordinator: QueryRunCoordinator;
  tabResults: ProviderTabResults<SqlResult>;
  receipts: Pick<
    ProviderWriteReceiptsModel,
    'register' | 'markExecuting' | 'markCommitPending' | 'settle' | 'get'
  >;
}) {
  const rows: Array<[string, string]> = [
    ['1', 'one'],
    ['2', 'two']
  ];

  const profileOf = (connectionId: string): SqlRunProfile => ({
    id: connectionId,
    providerId: TEST_SQL,
    name: 'Test SQL',
    target: {
      connectionId,
      revision: 1,
      config: { resultCap: 1000, queryTimeoutMs: 30_000, accessMode: 'read-write' }
    },
    writeProtection: false
  });

  const adapter: SqlProviderAdapter = {
    providerId: TEST_SQL,
    displayName: 'Test SQL',
    requestSchema: testSqlRequestSchema,
    run: {
      async plan(source, offsets, options) {
        const start = Math.min(offsets.selectionStart, offsets.selectionEnd);
        const end = Math.max(offsets.selectionStart, offsets.selectionEnd);
        const picked = (start === end ? source : source.slice(start, end)).trim().replace(/;$/, '');
        if (picked === '') throw new SqlSelectionError('EMPTY_QUERY', 'No statement to run.');
        if (picked.includes(';'))
          throw new SqlSelectionError('MULTIPLE_STATEMENTS', 'Select one statement.');
        const facts = {
          ...classify(picked),
          destructive: /^delete\b(?!.*\bwhere\b)/is.test(picked)
        };
        if (facts.statementClass !== 'read' && !options.writes) {
          throw new StatementNotSupportedError('write-not-available', 'No write runs here.');
        }
        const at = source.indexOf(picked);
        const prefix = options.explain ? 'EXPLAIN ' : '';
        if (options.explain && facts.statementClass !== 'read') {
          throw new StatementNotSupportedError('explain-not-available', 'Explain runs for a read.');
        }
        return {
          text: `${prefix}${picked}`,
          sourceStartUtf16: at,
          sourceEndUtf16: at + picked.length,
          prefixUtf16: prefix.length,
          facts
        };
      },
      policyOf: (plan: SqlRunPlan, logOrigin, requestRevision, reviewed): TestPolicy => ({
        statementClass: plan.facts.statementClass,
        command: plan.facts.command,
        logOrigin,
        ...(requestRevision === undefined ? {} : { requestRevision }),
        reviewed: reviewed === true
      }),
      reasons: (plan) =>
        plan.facts.destructive ? [{ code: 'no-where', label: 'every row (no WHERE)' }] : [],
      profile: async (connectionId) => profileOf(connectionId),
      run: (input) => deps.coordinator.run(input as never) as never,
      receiptOf: (operationId) => deps.receipts.get(operationId)
    }
  };

  const base = (input: TestInput, operationId: string) => ({
    version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
    providerId: TEST_SQL,
    operationId,
    requestDigest: `test:${input.request.text}`,
    executedAt: new Date().toISOString(),
    executionTimeMs: 1,
    connectionTimeMs: 0,
    resultLimit: input.executionOptions.resultLimit,
    ...(input.policy.requestRevision === undefined
      ? {}
      : { requestRevision: input.policy.requestRevision })
  });

  const errorResult = (
    input: TestInput,
    operationId: string,
    code: string,
    message: string
  ): SqlResult => ({
    ...base(input, operationId),
    status: 'error',
    statementClass: input.policy.statementClass,
    error: { code, message, retryable: false },
    ...(input.policy.statementClass === 'read' ? {} : { writeOutcome: 'not-dispatched' as const })
  });

  function read(input: TestInput, operationId: string): SqlResult {
    const text = input.request.text.replace(/^EXPLAIN /, '');
    const explain = text !== input.request.text;
    const one = /\bwhere\s+id\s*=\s*(\d+)/i.exec(text)?.[1];
    if (explain) {
      return {
        ...base(input, operationId),
        status: 'success',
        statementClass: 'read',
        payload: {
          kind: 'tabular',
          columns: [
            {
              id: 'c0',
              ordinal: 0,
              name: 'QUERY PLAN',
              typeName: 'json',
              format: 'test-text',
              category: 'json'
            }
          ],
          rows: [[JSON.stringify([{ Plan: { 'Node Type': one ? 'Index Scan' : 'Seq Scan' } }])]],
          completeness: {
            rowsComplete: true,
            valuesComplete: true,
            reason: 'complete',
            continuation: null,
            rerunRequired: false
          }
        }
      };
    }
    const kept = rows.filter(([id]) => one === undefined || id === one);
    const limit = input.executionOptions.resultLimit;
    const capped = kept.length > limit;
    return {
      ...base(input, operationId),
      status: 'success',
      statementClass: 'read',
      payload: {
        kind: 'tabular',
        columns: COLUMNS,
        rows: kept.slice(0, limit).map(([id, note]) => [id, note]),
        completeness: {
          rowsComplete: !capped,
          valuesComplete: true,
          reason: capped ? 'row-limit' : 'complete',
          continuation: null,
          rerunRequired: capped
        }
      }
    };
  }

  function write(input: TestInput, operationId: string, ctx: ProviderRunContext): SqlResult {
    const text = input.request.text;
    const registered = deps.receipts.register({
      operationId,
      connectionId: input.profile.id,
      providerId: TEST_SQL,
      requestDigest: `test:${text}`,
      submittedDigest: input.policy.submittedDigest ?? `test:${text}`,
      modifiedByUser: false,
      requesterId: input.origin === 'mcp' ? 'mcp' : 'user',
      targetConnectionId: input.profile.id,
      configRevision: input.profile.target.revision,
      targetDatabase: input.request.database,
      sourceTabId: input.tabId ?? null,
      origin: input.origin
    });
    if (!registered.registered)
      return receiptResult(
        { ...registered.receipt, providerId: TEST_SQL },
        { resultLimit: input.executionOptions.resultLimit }
      );
    deps.receipts.markExecuting(operationId);
    let affected = 0;
    const insert = /^insert\s+into\s+items\s+values\s*\((\d+),\s*'([^']*)'\)$/i.exec(text);
    if (insert) {
      rows.push([insert[1] ?? '', insert[2] ?? '']);
      affected = 1;
    } else {
      const one = /\bwhere\s+id\s*=\s*(\d+)/i.exec(text)?.[1];
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (one === undefined || rows[i]?.[0] === one) {
          rows.splice(i, 1);
          affected += 1;
        }
      }
    }
    deps.receipts.markCommitPending(operationId);
    ctx.committing();
    const command = input.policy.command;
    deps.receipts.settle(operationId, 'committed', { command, affectedRows: String(affected) });
    return {
      ...base(input, operationId),
      status: 'success',
      statementClass: 'dml',
      command,
      payload: { kind: 'command', command, affectedRows: String(affected) },
      affectedRows: String(affected),
      writeOutcome: 'committed',
      commitAcknowledgedAt: new Date().toISOString()
    };
  }

  const executor: QueryExecutor<
    SqlRequest,
    TestPolicy,
    SqlRunProfile,
    { status: 'success' | 'error' | 'cancelled' | 'unknown'; result: SqlResult; message?: string }
  > = {
    providerId: TEST_SQL,
    describe: () => ({ title: 'Test SQL', progress: 'Running' }),
    digest: (input) => `test:${input.request.text}:${input.executionOptions.resultLimit}`,
    refuse: () => undefined,
    tabResults: deps.tabResults,
    refusalResult: (input, message) =>
      errorResult(input, input.operationId, 'CAPABILITY_UNAVAILABLE', message),
    failedResult: (input, message) =>
      errorResult(input, input.operationId, 'QUERY_FAILED', message),
    isWrite: (input) => input.policy.statementClass !== 'read',
    recorded(input) {
      const receipt = deps.receipts.get(input.operationId);
      if (!receipt) return undefined;
      const result = receiptResult(
        { ...receipt, providerId: TEST_SQL },
        { resultLimit: input.executionOptions.resultLimit }
      );
      return { status: result.status, result };
    },
    async execute(input, ctx) {
      const result =
        input.policy.statementClass === 'read'
          ? read(input, ctx.operationId)
          : write(input, ctx.operationId, ctx);
      return { status: result.status, result };
    },
    storesDocuments: () => true,
    logStart: (input) => ({
      providerId: TEST_SQL,
      origin: input.policy.logOrigin,
      target: {
        kind: 'saved',
        version: 1,
        profileId: input.profile.id,
        configRevision: input.configRevision,
        label: 'Test SQL'
      },
      request: input.request,
      ...(input.policy.statementClass === 'read' ? {} : { command: input.policy.command })
    }),
    logFinish: async (_input, outcome, { durationMs }) =>
      outcome.status === 'success'
        ? {
            state: 'success',
            durationMs,
            counts: {
              returned: String(tabularOf(outcome.result)?.rows.length ?? 0),
              ...(typeof outcome.result.affectedRows === 'string'
                ? { affected: outcome.result.affectedRows }
                : {})
            },
            responseCapture: 'suppressed'
          }
        : {
            state: outcome.status,
            durationMs,
            error: {
              code: outcome.result.error?.code ?? 'QUERY_FAILED',
              message: outcome.result.error?.message ?? 'failed'
            }
          },
    track: () => {}
  };
  deps.coordinator.register(executor as never);

  return { adapter, rows, profileOf };
}
