/**
 * ClickHouse's executors of the run coordinator: a statement's run (reads and writes), a script's
 * run, an import's batch and a grid batch's apply. The runtime builds them once, and registers
 * the executors only when the registry holds ClickHouse. The routes read the stores either way.
 *
 * One write executor (`ClickhouseWrites`) serves a draft's write, an import's batch and each stage
 * of a grid batch, and one effect (`sqlWriteEffects`) follows each of them: a committed or unknown
 * write ends every edit snapshot of its connection, because a statement can name any database.
 */
import type { AtomicEvent } from '@shared/events';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { OperationLogsModel } from '../../../operations/operationLogsModel';
import type { EngineCoordinator } from '../../engineRuntime';
import type { ProviderTabResults } from '../../run/queryRunCoordinator';
import type { SqlDescriptionStore } from '../../sql/catalog/sqlDescriptionStore';
import { markBoundValues } from '../../sql/run/sqlBoundValues';
import { sqlWriteEffects } from '../../sql/writes/sqlWriteEffects';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import type { ClickhouseLease, ClickhouseTarget } from '../client/clickhouseContexts';
import {
  ClickhouseImportBatches,
  createClickhouseImportExecutor
} from '../transfer/clickhouseImportExecutor';
import { ClickhouseEditSnapshots } from '../writes/clickhouseEditSnapshots';
import { ClickhouseMutationWrites } from '../writes/clickhouseMutationApply';
import { createClickhouseMutationExecutor } from '../writes/clickhouseMutationExecutor';
import { ClickhouseMutations, clickhouseTableFactsReader } from '../writes/clickhouseMutations';
import { ClickhouseWrites } from '../writes/clickhouseWrites';
import { createClickhouseExecutor } from './clickhouseExecutor';
import { ClickhouseReads } from './clickhouseReads';
import { createClickhouseScriptExecutor } from './clickhouseScriptExecutor';

export interface ClickhouseExecutorsDeps {
  lease(target: ClickhouseTarget, signal?: AbortSignal): Promise<ClickhouseLease>;
  /** The saved profile's target, for a prepare's facts read. */
  targetOf(connectionId: string): Promise<ClickhouseTarget>;
  writeReceipts: ProviderWriteReceiptsModel;
  tabResults: ProviderTabResults<SqlResult>;
  operationLogsModel: OperationLogsModel;
  /** The catalog cache a DDL marks stale. */
  cache: { markProfileStale(connectionId: string): void };
  descriptions?: Pick<SqlDescriptionStore, 'forgetProfile'>;
  broadcast: (event: AtomicEvent) => void;
  /** The profile's configuration revision now, for the recheck before the send. */
  currentRevision: (connectionId: string) => number | null;
}

/** What the runtime and the routes use besides the executors. */
export interface ClickhouseExecutors {
  edits: ClickhouseEditSnapshots;
  writes: ClickhouseWrites;
  /** What a committed or unknown write changes. */
  afterWrite: ReturnType<typeof sqlWriteEffects>;
  mutations: ClickhouseMutations;
  importBatches: ClickhouseImportBatches;
  /** Registers the executors on the coordinator. */
  register(coordinator: EngineCoordinator): void;
}

export function clickhouseExecutors(deps: ClickhouseExecutorsDeps): ClickhouseExecutors {
  const edits = new ClickhouseEditSnapshots();
  const afterWrite = sqlWriteEffects({
    listing: 'clickhouse',
    cache: deps.cache,
    broadcast: deps.broadcast,
    edits: { endDatabase: (connectionId) => edits.endConnection(connectionId) },
    wholeConnection: true,
    ...(deps.descriptions ? { descriptions: deps.descriptions } : {})
  });
  const writes = new ClickhouseWrites({ lease: deps.lease });
  const mutations = new ClickhouseMutations({
    snapshots: edits,
    tableFacts: clickhouseTableFactsReader({ targetOf: deps.targetOf, lease: deps.lease })
  });
  const importBatches = new ClickhouseImportBatches();
  const register = (coordinator: EngineCoordinator) => {
    coordinator.register(
      markBoundValues(
        createClickhouseExecutor({
          reads: new ClickhouseReads({ lease: deps.lease, edits }),
          edits,
          tabResults: deps.tabResults,
          operationLogsModel: deps.operationLogsModel,
          // Writes: the receipts, the release define, the final recheck
          // of the profile's revision before the send, and what a write changes.
          writes,
          writeReceipts: deps.writeReceipts,
          currentRevision: deps.currentRevision,
          afterWrite
        })
      )
    );
    // A ClickHouse script runs its statements through the executor above.
    coordinator.register(
      markBoundValues(
        createClickhouseScriptExecutor({
          newOperationId: () => coordinator.newOperationId(),
          run: (input) => coordinator.run(input),
          tabResults: deps.tabResults,
          operationLogsModel: deps.operationLogsModel,
          canWrite: true
        })
      )
    );
    // An import's batches.
    coordinator.register(
      createClickhouseImportExecutor({
        writes,
        writeReceipts: deps.writeReceipts,
        batches: importBatches,
        currentRevision: deps.currentRevision
      })
    );
    // A grid batch's apply, by its request kind `row-changes`.
    coordinator.register(
      createClickhouseMutationExecutor({
        writes: new ClickhouseMutationWrites({ writes, lease: deps.lease }),
        writeReceipts: deps.writeReceipts,
        mutations,
        snapshots: edits,
        currentRevision: deps.currentRevision,
        afterWrite,
        broadcast: deps.broadcast
      })
    );
  };
  return { edits, writes, afterWrite, mutations, importBatches, register };
}
