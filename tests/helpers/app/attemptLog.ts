import type { OperationActivity } from '@shared/activity';
import { toActivity } from '@sidecar/operations/activity/activityDecoder';
import {
  type AttemptSecret,
  type AttemptSteps,
  ConnectionAttemptLog
} from '@sidecar/operations/connectionAttempts';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { OperationLogsService } from '@sidecar/operations/operationLogsService';
import * as schema from '@sidecar/platform/storage/schema';
import { testAttemptOf } from '@sidecar/providers/connectionTestLog';
import { eq } from 'drizzle-orm';
import { cleanupTestDatabase, createTestDatabase } from '../database';

/**
 * A connection attempt recorder over a test store, with the reads a test of a connection's log row
 * needs: the decoded row, its steps, and its stored text to search for a secret.
 */
export function createAttemptLog(name: string) {
  const { db, sqlite, path } = createTestDatabase(name);
  const repository = new OperationLogsRepository(db);
  const attempts = new ConnectionAttemptLog(
    new OperationLogsService(repository.activity, repository)
  );
  const row = (operationId: string) =>
    db
      .select()
      .from(schema.operationLogs)
      .where(eq(schema.operationLogs.operationId, operationId))
      .get();
  const steps = (operationId: string) =>
    (
      sqlite
        .query(
          'SELECT phase, outcome, metadata FROM operation_log_steps WHERE operation_id = ? ORDER BY sequence'
        )
        .all(operationId) as { phase: string; outcome: string; metadata: string | null }[]
    ).map((step) => ({
      phase: step.phase,
      outcome: step.outcome,
      ...(step.metadata ? { metadata: JSON.parse(step.metadata) as Record<string, unknown> } : {})
    }));
  let count = 0;
  return {
    attempts,
    /**
     * Runs `run` as an unsaved test of `providerId` and answers the row's operation ID. The test's
     * own error is caught: the row is what the case reads.
     */
    async test(
      providerId: string,
      secrets: readonly AttemptSecret[],
      run: (steps: AttemptSteps) => Promise<unknown>,
      signal?: AbortSignal
    ): Promise<string> {
      const begin = testAttemptOf({
        operationId: `op-${++count}`,
        providerId,
        name: 'Fixture',
        savedId: null,
        secrets
      });
      await attempts.record(begin, signal, run).catch(() => {});
      return begin.operationId;
    },
    activity: (operationId: string): OperationActivity => {
      const stored = row(operationId);
      if (!stored) throw new Error(`no log row ${operationId}`);
      return toActivity(stored);
    },
    steps,
    /** The stored row and its steps as text, to check that no secret is in it. */
    text: (operationId: string) => JSON.stringify([row(operationId), steps(operationId)]),
    rows: () => db.select().from(schema.operationLogs).all().length,
    /** The operation IDs of the rows of `category`, in the order they began. */
    rowsOf: (category: string) =>
      (
        sqlite
          .query('SELECT operation_id FROM operation_logs WHERE category = ? ORDER BY id')
          .all(category) as { operation_id: string }[]
      ).map((row) => row.operation_id),
    close() {
      sqlite.close();
      cleanupTestDatabase(path);
    }
  };
}

/**
 * A recorder whose log store never ends a row: `finish` stays pending for ever, as a slow store
 * would. An opener that waits for its row's end never returns.
 */
export function stalledAttemptLog(): ConnectionAttemptLog {
  return new ConnectionAttemptLog({
    begin: () => ({ logId: 'stalled' }),
    phase: () => 'recorded',
    finish: () => new Promise<boolean>(() => {})
  });
}

/** `promise`'s outcome, or `'pending'` when it has not settled after `ms`. */
export async function settledWithin<T>(
  promise: Promise<T>,
  ms = 1000
): Promise<{ value: T } | { error: unknown } | 'pending'> {
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  return Promise.race([outcome, Bun.sleep(ms).then(() => 'pending' as const)]);
}
