/**
 * The Cluster Monitor of an engine other than MongoDB.
 *
 * MongoDB's seven procedures stay as they are: `requireFeatureProfile` refuses another provider's
 * profile there before any client opens. Another engine registers `'monitoring'` in the provider
 * registry and puts its `SqlMonitoringFeature` in the runtime's `sqlMonitoring` map. The neutral
 * procedures (`snapshot`, `listMonitorDatabases`) reach it through `sqlMonitoringEntry`, in the
 * order of `databaseMapRouter`: the profile's provider, then
 * `requireProviderFeature`, then the map entry.
 */
import type {
  MonitorOperations,
  MonitorOperationsInput,
  MonitorSignalInput,
  MonitorSignalResult,
  MonitorSnapshot,
  MonitorSnapshotInput,
  MonitorStatementList,
  MonitorStatementsInput
} from '@shared/providers/monitor/monitorWire';
import { TRPCError } from '@trpc/server';
import {
  type ProviderRegistry,
  providerRegistry,
  requireProviderFeature
} from '../providers/providerRegistry';
import {
  ProfileNotFoundError,
  ProviderCapabilityError,
  StaleProfileRevisionError
} from '../providers/providerUnavailable';

/** The longest one sample may take, from the request to the answer. */
const SAMPLE_DEADLINE_MS = 5000;

export const SAMPLE_TIMEOUT_TEXT =
  'The monitor sample took longer than 5 seconds. The server may be busy; the next sample tries again.';

/** One engine's monitor. Each method resolves the profile's current target itself. */
export interface SqlMonitoringFeature {
  snapshot(
    connectionId: string,
    input: MonitorSnapshotInput,
    signal: AbortSignal
  ): Promise<MonitorSnapshot>;
  /** The databases the table statistics can read, for the picker. */
  databases(connectionId: string, signal: AbortSignal): Promise<string[]>;
  /** The Operations view's Live list. */
  operations(
    connectionId: string,
    input: MonitorOperationsInput,
    signal: AbortSignal
  ): Promise<MonitorOperations>;
  /**
   * Cancel or Terminate a session of the Live list. It refuses a read-only
   * profile before any statement, a write-protected one without the confirm, the monitor's own
   * sessions, and a session the role may not signal, each with a FORBIDDEN of plain words.
   */
  cancelOperation(
    connectionId: string,
    input: MonitorSignalInput,
    signal: AbortSignal
  ): Promise<MonitorSignalResult>;
  /**
   * The Statements mode: the engine's statement statistics, or the steps to
   * enable them. It never creates or resets anything.
   */
  statements(
    connectionId: string,
    input: MonitorStatementsInput,
    signal: AbortSignal
  ): Promise<MonitorStatementList>;
}

export interface SqlMonitoringEntryDeps {
  providerOf(connectionId: string): Promise<string | undefined>;
  /** The monitors of the engines other than MongoDB, by provider ID. */
  sqlMonitoring?: Readonly<Record<string, SqlMonitoringFeature>>;
  /** The registry of this build when absent. */
  registry?: ProviderRegistry;
  /** `SAMPLE_DEADLINE_MS` when absent; a test passes a shorter one. */
  deadlineMs?: number;
}

/**
 * The entry of the neutral procedures. `run` checks the profile's provider and feature before any
 * work, bounds the work with `SAMPLE_DEADLINE_MS`, and reads the profile once more when an edit of
 * the client overtook the first read, as MongoDB's `monitored()` does.
 */
export function sqlMonitoringEntry(deps: SqlMonitoringEntryDeps) {
  const registry = deps.registry ?? providerRegistry;

  async function featureOf(connectionId: string): Promise<SqlMonitoringFeature> {
    const providerId = await deps.providerOf(connectionId);
    if (providerId === undefined) {
      const cause = new ProfileNotFoundError(connectionId);
      throw new TRPCError({ code: 'NOT_FOUND', message: cause.message, cause });
    }
    requireProviderFeature(registry, connectionId, providerId, 'monitoring');
    // MongoDB registers the feature too, and serves it through its own seven procedures.
    const feature = deps.sqlMonitoring?.[providerId];
    if (!feature) throw new ProviderCapabilityError(connectionId, providerId, 'monitoring');
    return feature;
  }

  return async function run<T>(
    connectionId: string,
    signal: AbortSignal | undefined,
    work: (feature: SqlMonitoringFeature, signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const deadline = AbortSignal.timeout(deps.deadlineMs ?? SAMPLE_DEADLINE_MS);
    const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
    for (let attempt = 0; ; attempt++) {
      const feature = await featureOf(connectionId);
      try {
        return await work(feature, bounded);
      } catch (error) {
        if (deadline.aborted && !signal?.aborted) {
          throw new TRPCError({ code: 'TIMEOUT', message: SAMPLE_TIMEOUT_TEXT, cause: error });
        }
        if (attempt > 0 || !(error instanceof StaleProfileRevisionError)) throw error;
      }
    }
  };
}
