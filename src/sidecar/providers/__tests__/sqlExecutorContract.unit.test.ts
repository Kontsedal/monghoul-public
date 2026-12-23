import { describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { createClickhouseExecutor } from '@sidecar/providers/clickhouse/run/clickhouseExecutor';
import { createPostgresqlExecutor } from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import type {
  ExecutorOutcome,
  ProviderRunContext,
  QueryExecutor
} from '@sidecar/providers/run/queryRunTypes';
import { createSqliteExecutor } from '@sidecar/providers/sqlite/run/sqliteExecutor';

/**
 * The contract every SQL engine's executor keeps with the run coordinator. The same calls go to
 * each engine, through the same seams (`reads`, `writes`, `writeReceipts`), and each must answer
 * with its own engine's result and the same verdicts. A new engine joins `ENGINES`.
 */

type AnyExecutor = QueryExecutor<any, any, any, ExecutorOutcome<SqlResult>>;
type Seams = Parameters<typeof createPostgresqlExecutor>[0];

const ENGINES: Array<[string, (seams: Seams) => AnyExecutor]> = [
  ['postgresql', (seams) => createPostgresqlExecutor(seams) as AnyExecutor],
  ['clickhouse', (seams) => createClickhouseExecutor(seams as never) as AnyExecutor],
  ['sqlite', (seams) => createSqliteExecutor(seams as never) as AnyExecutor]
];

function inputOf(engine: string, statementClass: 'read' | 'write') {
  const command = statementClass === 'read' ? 'SELECT' : 'INSERT';
  return {
    operationId: `op-${engine}-${statementClass}`,
    tabId: 'tab-1',
    profile: {
      id: `${engine}-1`,
      providerId: engine,
      name: 'Contract',
      target: {
        connectionId: `${engine}-1`,
        revision: 1,
        config: { accessMode: 'read-write', queryTimeoutMs: 30_000 }
      },
      storeResultDocs: 'on',
      writeProtection: false
    },
    configRevision: 1,
    request: {
      version: 1,
      providerId: engine,
      kind: 'sql',
      database: 'main',
      schema: null,
      text: `${command} 1`,
      parameters: []
    },
    origin: 'user',
    owner: { kind: 'user' },
    policy: { statementClass, command, logOrigin: 'user', reviewed: true },
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 100, timeoutMs: 30_000 },
    publication: 'query-result'
  } as never;
}

const ctxOf = (operationId: string): ProviderRunContext => ({
  operationId,
  signal: new AbortController().signal,
  deadlineAt: Date.now() + 30_000,
  startedAt: Date.now(),
  owner: { kind: 'user' },
  committing: () => {},
  sent: () => {}
});

function resultOf(
  engine: string,
  run: { operationId: string; requestDigest: string; resultLimit: number },
  status: SqlResult['status'],
  statementClass: 'read' | 'dml'
): SqlResult {
  return {
    version: 1,
    providerId: engine,
    operationId: run.operationId,
    requestDigest: run.requestDigest,
    status,
    executedAt: new Date().toISOString(),
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: run.resultLimit,
    statementClass,
    command: statementClass === 'read' ? 'SELECT' : 'INSERT',
    ...(statementClass === 'dml'
      ? { writeOutcome: status === 'success' ? 'committed' : 'unknown' }
      : {}),
    payload: { kind: 'none' }
  } as unknown as SqlResult;
}

/** Receipts that register every write and remember its last phase. */
function receipts() {
  const phases = new Map<string, string>();
  return {
    register: (registration: { operationId: string }) => {
      phases.set(registration.operationId, 'registered');
      return { registered: true };
    },
    markExecuting: (id: string) => phases.set(id, 'executing') !== undefined,
    markCommitPending: (id: string) => phases.set(id, 'commit-pending') !== undefined,
    settle: (id: string, outcome: string) => phases.set(id, outcome) !== undefined,
    get: () => null
  } as never;
}

function executorFor(
  engine: string,
  create: (seams: Seams) => AnyExecutor,
  /** A read's failure is an error result: the reads never throw for a server error. */
  answers: { read?: SqlResult['status']; write?: SqlResult['status'] | 'throws' }
) {
  return create({
    reads: {
      run: async (run: never) => {
        return resultOf(engine, run, answers.read ?? 'success', 'read');
      }
    },
    writes: {
      run: async (run: never) => {
        if (answers.write === 'throws') throw new Error('the reply was lost');
        return resultOf(engine, run, answers.write ?? 'success', 'dml');
      }
    },
    writeReceipts: receipts(),
    writesReleased: true,
    tabResults: {} as never
  } as never);
}

for (const [engine, create] of ENGINES) {
  describe(`the ${engine} executor keeps the run contract`, () => {
    it('names its engine and tells a write from a read before it runs', () => {
      const executor = executorFor(engine, create, {});
      expect(executor.providerId).toBe(engine);
      expect(executor.isWrite?.(inputOf(engine, 'write'))).toBe(true);
      expect(executor.isWrite?.(inputOf(engine, 'read'))).toBe(false);
    });

    for (const verdict of ['success', 'error'] as const) {
      it(`answers a read's ${verdict} as its verdict, in its own result`, async () => {
        const executor = executorFor(engine, create, { read: verdict });
        const input = inputOf(engine, 'read');
        const outcome = await executor.execute(input, ctxOf(`op-${engine}-read`));
        expect({ status: outcome.status, engine: String(outcome.result.providerId) }).toEqual({
          status: verdict,
          engine
        });
      });
    }

    for (const [answer, verdict] of [
      ['success', 'success'],
      ['unknown', 'unknown'],
      ['throws', 'unknown']
    ] as const) {
      it(`answers a write whose run ${answer === 'throws' ? 'throws after it went out' : `is ${answer}`} as ${verdict}`, async () => {
        const executor = executorFor(engine, create, { write: answer });
        const outcome = await executor.execute(
          inputOf(engine, 'write'),
          ctxOf(`op-${engine}-write`)
        );
        expect({ status: outcome.status, engine: String(outcome.result.providerId) }).toEqual({
          status: verdict,
          engine
        });
      });
    }

    it("builds its refusal and failure results in its own engine's shape", () => {
      const executor = executorFor(engine, create, {});
      const input = inputOf(engine, 'read');
      for (const result of [
        executor.refusalResult?.(input, 'refused here'),
        executor.failedResult?.(input, 'failed here')
      ]) {
        expect(result).toMatchObject({ providerId: engine, status: 'error' });
      }
    });
  });
}
