/**
 * PostgreSQL's executors of the run coordinator: a statement's run, a read or a write, and a
 * script's run in one transaction. The runtime calls this once, when the registry holds
 * PostgreSQL.
 */

import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import type { ProviderTabResults, QueryRunCoordinator } from '../../run/queryRunCoordinator';
import { markBoundValues } from '../../sql/run/sqlBoundValues';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import type { PostgresqlLeases } from '../client/postgresqlLeases';
import type { PostgresqlSessions } from '../sessions/postgresqlSessions';
import type { PostgresqlEditSnapshots } from '../writes/postgresqlEditSnapshots';
import type { PostgresqlWrites } from '../writes/postgresqlWrites';
import { createPostgresqlExecutor } from './postgresqlExecutor';
import { PostgresqlMaintenance } from './postgresqlMaintenance';
import { type PostgresqlReads, PostgresqlTypeNames } from './postgresqlReads';
import { createPostgresqlScriptExecutor } from './postgresqlScriptExecutor';

export interface PostgresqlExecutorsDeps {
  coordinator: Pick<QueryRunCoordinator, 'register' | 'newOperationId' | 'run'>;
  leases: PostgresqlLeases;
  reads: PostgresqlReads;
  writes: PostgresqlWrites;
  writeReceipts: ProviderWriteReceiptsModel;
  edits: PostgresqlEditSnapshots;
  tabResults: ProviderTabResults<SqlResult>;
  operationLogsModel: OperationLogsModel;
  /** The profile's configuration revision now, for the recheck before COMMIT. */
  currentRevision: (connectionId: string) => number | null;
  /** The tabs' open transactions. */
  sessions: PostgresqlSessions;
  /** What a committed or unknown write changes. */
  afterWrite: (
    input: { profile: { id: string }; request: { database: string } },
    result: SqlResult
  ) => void;
}

export function registerPostgresqlExecutors(deps: PostgresqlExecutorsDeps): void {
  const { coordinator } = deps;
  coordinator.register(
    // A run that binds a value is marked, so an assistant reads no error of it.
    markBoundValues(
      createPostgresqlExecutor({
        reads: deps.reads,
        tabResults: deps.tabResults,
        operationLogsModel: deps.operationLogsModel,
        // Writes: the receipts, the release define, the final recheck
        // of the profile's revision before COMMIT, and what a write changes.
        writes: deps.writes,
        // The commands outside a transaction block, on the same leases.
        maintenance: new PostgresqlMaintenance(deps.leases),
        writeReceipts: deps.writeReceipts,
        edits: deps.edits,
        currentRevision: deps.currentRevision,
        afterWrite: deps.afterWrite,
        // A statement of a tab's open transaction: its own type-name cache.
        sessions: {
          sessions: deps.sessions,
          writeReceipts: deps.writeReceipts,
          typeNames: new PostgresqlTypeNames(),
          newOperationId: () => coordinator.newOperationId()
        }
      })
    )
  );
  // A script runs its statements through the executor above, on one lease.
  coordinator.register(
    markBoundValues(
      createPostgresqlScriptExecutor({
        leases: deps.leases,
        // A script in Manual commit joins its tab's transaction.
        sessions: deps.sessions,
        newOperationId: () => coordinator.newOperationId(),
        run: (input) => coordinator.run(input),
        tabResults: deps.tabResults,
        operationLogsModel: deps.operationLogsModel,
        canWrite: true
      })
    )
  );
}
