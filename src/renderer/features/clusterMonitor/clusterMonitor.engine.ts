/**
 * The engine a monitor tab watches and its adapter, a module that loads on first use. An adapter
 * that does not load leaves its reason until Retry loads it again.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { ClusterMonitorTab } from '@shared/types';
import {
  adapterFor,
  type ClusterMonitorAdapter,
  defaultMonitorAdapter,
  loadAdapter
} from './clusterMonitor.adapter';

/** The engines whose tab polls `monitoring.snapshot` rather than MongoDB's `getServerStatus`. */
const SNAPSHOT_ENGINES: ReadonlySet<string> = new Set(['postgresql', 'clickhouse', 'redis']);

export function createMonitorEngine(ctx: Ctx, tab: ReadSignal<ClusterMonitorTab | undefined>) {
  /**
   * The provider a body of this connection named last, so a non-MongoDB tab never polls
   * MongoDB's `getServerStatus`. A stale body without `providerId` keeps it.
   */
  const named = signal<{ connectionId: string; providerId: string } | null>(null);
  ctx.effect(() => {
    const t = tab.value;
    if (t?.providerId) named.set({ connectionId: t.connectionId, providerId: t.providerId });
  });
  const engine = computed(() => {
    const t = tab.value;
    const last = named.value;
    const providerId =
      t?.providerId ??
      (last && last.connectionId === t?.connectionId ? last.providerId : undefined);
    return providerId && SNAPSHOT_ENGINES.has(providerId) ? providerId : MONGODB_PROVIDER_ID;
  });
  const isSnapshotEngine = computed(() => engine.value !== MONGODB_PROVIDER_ID);
  /** Bumped when an adapter module loads, so the registry is read again. */
  const adapterLoads = signal(0);
  /** Why the adapter did not load, or null; Retry loads it again. */
  const adapterError = signal<string | null>(null);
  const adapterTries = signal(0);
  ctx.effect(() => {
    const id = engine.value;
    adapterTries.value;
    if (adapterFor(id) !== null) return;
    let live = true;
    loadAdapter(id).then(
      () => {
        if (live) adapterLoads.set(adapterLoads.peek() + 1);
      },
      (error: unknown) => {
        if (!live) return;
        const reason = error instanceof Error ? error.message : String(error);
        adapterError.set(`The Cluster Monitor of this database type did not load: ${reason}`);
      }
    );
    return () => {
      live = false;
    };
  });
  /** The engine's own adapter, or null while its module loads. */
  const engineAdapter = computed<ClusterMonitorAdapter | null>(() => {
    adapterLoads.value;
    return adapterFor(engine.value);
  });
  /**
   * Fixed once the tab lands. Nothing reads a sample before the engine's own adapter is there.
   */
  const adapter = computed<ClusterMonitorAdapter>(
    () => engineAdapter.value ?? defaultMonitorAdapter
  );

  function retryAdapter(): void {
    adapterError.set(null);
    adapterTries.set(adapterTries.peek() + 1);
  }

  return { engine, isSnapshotEngine, engineAdapter, adapter, adapterError, retryAdapter };
}
