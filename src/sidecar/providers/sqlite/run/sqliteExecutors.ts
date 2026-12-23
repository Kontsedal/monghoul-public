/**
 * SQLite's executors of the run coordinator: a statement's run
 * through the host pool, reads and writes, and a script's statements in order; a grid batch's
 * apply and an import batch. The runtime builds them once, and registers the executors only
 * when the registry holds SQLite.
 *
 * One write executor (`SqliteWrites`) serves a draft's write and each write of a script, and one
 * effect (`sqlWriteEffects`) follows each of them: a committed or unknown write says that the
 * file's data changed, and a DDL marks the catalog listing stale.
 */
import type { AtomicEvent } from '@shared/events';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import type { EngineCoordinator } from '../../engineRuntime';
import type { ProviderTabResults } from '../../run/queryRunCoordinator';
import { markBoundValues } from '../../sql/run/sqlBoundValues';
import { sqlWriteEffects } from '../../sql/writes/sqlWriteEffects';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import type { SqliteContexts } from '../host/sqliteContexts';
import { createSqliteImportExecutor, SqliteImportBatches } from '../transfer/sqliteImportExecutor';
import { SqliteEditSnapshots } from '../writes/sqliteEditSnapshots';
import { createSqliteMutationExecutor } from '../writes/sqliteMutationExecutor';
import { SqliteMutations } from '../writes/sqliteMutations';
import { SqliteWrites } from '../writes/sqliteWrites';
import { createSqliteExecutor } from './sqliteExecutor';
import { SqliteReads } from './sqliteReads';
import { createSqliteScriptExecutor } from './sqliteScriptExecutor';

export interface SqliteExecutorsDeps {
  contexts: Pick<SqliteContexts, 'lease'>;
  writeReceipts: ProviderWriteReceiptsModel;
  tabResults: ProviderTabResults<SqlResult>;
  operationLogsModel: OperationLogsModel;
  /** The catalog cache a DDL marks stale. */
  cache: { markProfileStale(connectionId: string): void };
  broadcast: (event: AtomicEvent) => void;
  /** The profile's configuration revision now, for the recheck before the send. */
  currentRevision: (connectionId: string) => number | null;
}

/** What the runtime and the routes use besides the executors. */
export interface SqliteExecutors {
  edits: SqliteEditSnapshots;
  /** The grid's claim store and prepare. */
  mutations: SqliteMutations;
  /** The import batches the writer stores for their run. */
  imports: SqliteImportBatches;
  /** What a committed or unknown write changes: the snapshots, the windows, a DDL's listing. */
  afterWrite: (
    input: { profile: { id: string }; request: { database: string } },
    result: SqlResult
  ) => void;
  /** Registers the executors on the coordinator. */
  register(coordinator: EngineCoordinator): void;
}

export function sqliteExecutors(deps: SqliteExecutorsDeps): SqliteExecutors {
  const edits = new SqliteEditSnapshots();
  const mutations = new SqliteMutations({ snapshots: edits });
  const imports = new SqliteImportBatches();
  const { contexts } = deps;
  const lease = (target: Parameters<SqliteContexts['lease']>[0], signal?: AbortSignal) =>
    contexts.lease(target, signal);
  // A committed or unknown write ends the file's edit snapshots: their rows may have changed.
  const afterWrite = sqlWriteEffects({
    listing: 'sqlite',
    cache: deps.cache,
    broadcast: deps.broadcast,
    edits
  });
  const writes = new SqliteWrites({ lease });
  const register = (coordinator: EngineCoordinator) => {
    coordinator.register(
      markBoundValues(
        createSqliteExecutor({
          reads: new SqliteReads({ lease, edits }),
          edits,
          writes,
          writeReceipts: deps.writeReceipts,
          tabResults: deps.tabResults,
          operationLogsModel: deps.operationLogsModel,
          currentRevision: deps.currentRevision,
          afterWrite
        })
      )
    );
    // A script runs its statements through the executor above.
    coordinator.register(
      markBoundValues(
        createSqliteScriptExecutor({
          newOperationId: () => coordinator.newOperationId(),
          run: (input) => coordinator.run(input),
          tabResults: deps.tabResults,
          operationLogsModel: deps.operationLogsModel,
          canWrite: true
        })
      )
    );
    // A grid batch's apply, by its request kind `row-changes`.
    coordinator.register(
      createSqliteMutationExecutor({
        writes,
        writeReceipts: deps.writeReceipts,
        mutations,
        snapshots: edits,
        currentRevision: deps.currentRevision,
        afterWrite,
        broadcast: deps.broadcast
      })
    );
    // An Import into Table batch, by its request kind `table-import-batch`.
    coordinator.register(
      createSqliteImportExecutor({
        writes,
        writeReceipts: deps.writeReceipts,
        batches: imports,
        currentRevision: deps.currentRevision
      })
    );
  };
  return { edits, mutations, imports, afterWrite, register };
}
