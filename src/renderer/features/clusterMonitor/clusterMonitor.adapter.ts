/**
 * Which Cluster Monitor adapter serves a provider.
 *
 * The contract is `MonitorAdapter` in `monitorModel.ts`. MongoDB, PostgreSQL and ClickHouse have one; the
 * server's `addClusterMonitor` refuses a provider that does not register `'monitoring'`.
 *
 * MongoDB's adapter is in the logic root. PostgreSQL's and ClickHouse's load with their first
 * monitor tab (`loadAdapter`), so the boot does not read them: each one, with its cards, its model
 * and its operations, added 25 KB to 33 KB to `root.js`.
 */

import type { MonitorSnapshot } from '@shared/providers/monitor/monitorWire';
import type { ClickhouseRateKey } from './clickhouse/clickhouse.monitorModel';
import type { ServerStatus } from './clusterMonitor.helpers';
import { type MongodbRateKey, mongodbMonitorAdapter } from './mongodb/mongodb.monitorAdapter';
import type { MonitorAdapter, Sample } from './monitorModel';
import type { PostgresqlRateKey } from './postgresql/postgresql.monitorAdapter';

/** The adapters that load with their first monitor tab, each in a chunk of its own. */
const LOADERS = {
  postgresql: () =>
    import('./postgresql/postgresql.monitorAdapter').then(
      (module): ClusterMonitorAdapter => module.postgresqlMonitorAdapter
    ),
  redis: () =>
    import('./redis/redis.monitorAdapter').then(
      (module): ClusterMonitorAdapter => module.redisMonitorAdapter as never
    ),
  clickhouse: () =>
    import('./clickhouse/clickhouse.monitorAdapter').then(
      (module): ClusterMonitorAdapter => module.clickhouseMonitorAdapter
    )
} as const;

/** A provider this build has a Cluster Monitor for. */
export type MonitorProviderId = 'mongodb' | keyof typeof LOADERS;

/** The rate keys of every adapter, so a caller that knows the engine reads a rate by name. */
export type MonitorRateKey = MongodbRateKey | PostgresqlRateKey | ClickhouseRateKey;

/**
 * An adapter as the controller and the view hold it: its wire and its sections are erased,
 * because they pass a sample of the same adapter's `toModel` back to it and nothing else.
 */
// biome-ignore lint/suspicious/noExplicitAny: each engine has its own wire and sections, and both are invariant in MonitorAdapter
export type ClusterMonitorAdapter = MonitorAdapter<any, MonitorRateKey, any>;

/** One sample of any engine's wire: MongoDB's `serverStatus` digest or another engine's snapshot. */
export type MonitorWire = ServerStatus | MonitorSnapshot;

/** One poll in the history ring buffer, of any engine. */
export type MonitorHistoryEntry = Sample<MonitorWire>;

/** The adapters this window has, by provider. MongoDB's is there from the start. */
const loaded = new Map<string, ClusterMonitorAdapter>([['mongodb', mongodbMonitorAdapter]]);

/** The loads that run now, so two tabs of one engine import its module once. */
const loading = new Map<string, Promise<ClusterMonitorAdapter>>();

/** MongoDB's adapter: the one the view holds before a tab's own adapter is there. */
export const defaultMonitorAdapter: ClusterMonitorAdapter = mongodbMonitorAdapter;

/** Whether this build has a Cluster Monitor for the provider. */
function isMonitorProvider(providerId: string): providerId is MonitorProviderId {
  return providerId === 'mongodb' || Object.hasOwn(LOADERS, providerId);
}

function noAdapter(providerId: string): Error {
  return new Error(`The Cluster Monitor has no adapter for the provider "${providerId}"`);
}

/**
 * The provider's adapter, or null while its module is not loaded yet (`loadAdapter`). A provider
 * with no monitor throws: no tab may open on one.
 */
export function adapterFor(providerId: string): ClusterMonitorAdapter | null {
  if (!isMonitorProvider(providerId)) throw noAdapter(providerId);
  return loaded.get(providerId) ?? null;
}

/**
 * Loads the provider's adapter module once. A failed load is not kept, so the next call tries
 * again. A provider with no monitor rejects.
 */
export function loadAdapter(providerId: string): Promise<ClusterMonitorAdapter> {
  if (!isMonitorProvider(providerId)) return Promise.reject(noAdapter(providerId));
  const ready = loaded.get(providerId);
  if (ready) return Promise.resolve(ready);
  const running = loading.get(providerId);
  if (running) return running;
  const load = LOADERS[providerId as keyof typeof LOADERS]()
    .then((adapter) => {
      loaded.set(providerId, adapter);
      return adapter;
    })
    .finally(() => loading.delete(providerId));
  loading.set(providerId, load);
  return load;
}
