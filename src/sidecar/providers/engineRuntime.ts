/**
 * The runtime of one engine, and the one function that registers every engine's runtime.
 * A new engine writes a factory in its folder that returns an `EngineRuntime`, adds one line to
 * `createProviderRuntime`, and adds its rows to the registry and to its SQL or command table.
 */
import type { SqlMonitoringFeature } from '../monitoring/sqlMonitoringFeature';
import type { ConnectionAttemptLog } from '../operations/connectionAttempts';
import type { SSHTunnelService } from '../platform/sshTunnelService';
import type { ProfileGate } from './profile/profileGates';
import type { ProviderDescriptor, ProviderFeature, ProviderRegistry } from './providerRegistry';
import type { QueryRunCoordinator } from './run/queryRunCoordinator';
import type { SqlTableReader } from './sql/transfer/sqlTableReader';
import type { SqlTableWriter } from './sql/transfer/sqlTableWriter';

/** What every engine's connections take: the tunnels, the attempt log and the status events. */
export interface EngineBase {
  readonly tunnels: SSHTunnelService;
  readonly attempts: ConnectionAttemptLog;
  /** A generation that opens or closes changes its root's status. */
  readonly onStatus: (connectionId: string, open: boolean) => void;
}

/** The coordinator as an engine sees it: it registers executors and runs requests. */
export type EngineCoordinator = Pick<QueryRunCoordinator, 'register' | 'newOperationId' | 'run'>;

/** The owner of an engine's connections, by profile generation. */
export interface EngineConnections extends ProfileGate {
  openIds(): string[];
  close(connectionId: string, below?: number): Promise<void>;
  closeAll(): Promise<void>;
}

/** One close of the runtime's dispose. A failure logs `Error closing <name>`. */
export interface CloseStep {
  readonly name: string;
  close(): Promise<void>;
}

/** An engine's export and import of a table. */
export interface EngineTransfer {
  readonly reader: SqlTableReader;
  readonly writer: SqlTableWriter;
}

/** An engine runtime as the registration reads it, MongoDB's included. */
export interface RegisteredEngine {
  readonly providerId: string;
  /** Registers the engine's executors. Called only when the registry holds the engine. */
  registerExecutors(coordinator: EngineCoordinator): void;
  /** The engine's closes, in order. Its connections close last. */
  readonly closeSteps: readonly CloseStep[];
  /** A tab's pending grid changes. */
  pendingGridChanges?(tabId: string): number;
  /** What a closed tab ends, such as its open transaction. */
  forgetTab?(tabId: string): void;
  /** Built only when the registry holds the feature, so a build without it runs none of it. */
  readonly transfer?: () => EngineTransfer;
  readonly monitoring?: () => SqlMonitoringFeature;
}

type FeatureOf<D extends ProviderDescriptor> = NonNullable<D['features']>[number];

/** A part the engine builds when its descriptor lists the feature, and must not build otherwise. */
type FeaturePart<D extends ProviderDescriptor, F extends ProviderFeature, Part> =
  F extends FeatureOf<D> ? Part : { readonly [K in keyof Part]?: never };

/**
 * The runtime of an engine other than MongoDB, typed by its descriptor: a `transfer` or `monitoring`
 * part is required when the descriptor lists the feature, and a compile error when it does not.
 */
export type EngineRuntime<D extends ProviderDescriptor> = RegisteredEngine & {
  readonly providerId: D['id'];
  readonly connections: EngineConnections;
} & FeaturePart<D, 'transfer', { readonly transfer: () => EngineTransfer }> &
  FeaturePart<D, 'monitoring', { readonly monitoring: () => SqlMonitoringFeature }>;

/** What the registered engines give the cross-engine services. */
export interface RegisteredEngines {
  readonly tableReaders: readonly SqlTableReader[];
  readonly tableWriters: readonly SqlTableWriter[];
  /** The Cluster Monitor of each engine, by provider ID. */
  readonly monitoring: Readonly<Record<string, SqlMonitoringFeature>>;
  /** Every engine's closes, in the engines' order. */
  readonly closeSteps: readonly CloseStep[];
  pendingGridChanges(tabId: string): number;
  forgetTab(tabId: string): void;
}

/**
 * Registers each engine the registry holds: its executors, then its features. An engine the
 * registry does not hold still closes, and its routes answer PROVIDER_UNAVAILABLE.
 */
export function registerEngines(
  registry: ProviderRegistry,
  coordinator: EngineCoordinator,
  engines: readonly RegisteredEngine[]
): RegisteredEngines {
  const tableReaders: SqlTableReader[] = [];
  const tableWriters: SqlTableWriter[] = [];
  const monitoring: Record<string, SqlMonitoringFeature> = {};
  for (const engine of engines) {
    const id = engine.providerId;
    if (registry.has(id)) engine.registerExecutors(coordinator);
    if (engine.transfer && registry.hasFeature(id, 'transfer')) {
      const { reader, writer } = engine.transfer();
      tableReaders.push(reader);
      tableWriters.push(writer);
    }
    if (engine.monitoring && registry.hasFeature(id, 'monitoring')) {
      monitoring[id] = engine.monitoring();
    }
  }
  return {
    tableReaders,
    tableWriters,
    monitoring,
    closeSteps: engines.flatMap((engine) => engine.closeSteps),
    pendingGridChanges: (tabId) =>
      engines.reduce((sum, engine) => sum + (engine.pendingGridChanges?.(tabId) ?? 0), 0),
    forgetTab: (tabId) => {
      for (const engine of engines) engine.forgetTab?.(tabId);
    }
  };
}
