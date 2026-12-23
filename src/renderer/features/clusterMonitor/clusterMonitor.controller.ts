/**
 * The cluster-monitor tab's controller, the metrics half; `SlowQueries` is its own child. Pausing
 * stops the poll rather than disabling the query, which would blank the panel and hide Retry;
 * `togglePause()` refetches on resume.
 */
import {
  type CtrlApi,
  computed,
  createMutation,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import {
  monitorDatabasesQuery,
  monitorSnapshotQuery,
  serverStatusQuery
} from '@renderer/data/queries/monitoring';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { signInAgain } from '@renderer/features/oidcSignIn/signInAgain';
import { attachWhen } from '@renderer/platform/attachWhen';
import { pollLoop } from '@renderer/workspace/pollLoop';
import { OIDC_SIGN_IN_REQUIRED_TEXT } from '@shared/oidcSignIn';
import type { MonitorSnapshot } from '@shared/providers/monitor/monitorWire';
import type { ClusterMonitorTab } from '@shared/types';
import type { MonitorHistoryEntry, MonitorRateKey, MonitorWire } from './clusterMonitor.adapter';
import { createElapsed } from './clusterMonitor.elapsed';
import { createMonitorEngine } from './clusterMonitor.engine';
import {
  appendChartPoint,
  chartableRates,
  computeRates,
  DEFAULT_CHART_WINDOW,
  getRateSparkTimestamps,
  getSparkTimestamps,
  MAX_HISTORY,
  type ServerStatus,
  toModelSamples
} from './clusterMonitor.helpers';
import type { MonitorView } from './clusterMonitor.types';
import type {
  HealthAlert,
  MonitorCardContext,
  MonitorChartPoint,
  MonitorModel,
  MonitorOperationsSpec,
  MonitorRates
} from './monitorModel';
import { slowQueriesController } from './slowQueries/slowQueries.controller';

export interface ClusterMonitorControllerProps {
  tabId: string;
  /** Seeds the once-shown latch; later activations come through `setActive`. Required. */
  initialActive: boolean;
}

export const clusterMonitorController = defineController(
  (ctx, props: ClusterMonitorControllerProps) => {
    const { tabId } = props;

    /** Never un-set: a shown monitor going inactive must keep its subscription and poll. */
    const hasBeenActive = signal(props.initialActive);
    const tabSub = createQuery(ctx, tabGetQuery, {
      key: (): [string] => [tabId],
      enabled: () => !!tabId && hasBeenActive.value
    });
    const tab = computed<ClusterMonitorTab | undefined>(() => {
      const d = tabSub.data.value;
      return d?.type === 'cluster-monitor' ? d : undefined;
    });
    const connectionId = computed(() => tab.value?.connectionId);

    const { engine, isSnapshotEngine, engineAdapter, adapter, adapterError, retryAdapter } =
      createMonitorEngine(ctx, tab);
    /** The database the table statistics read; `null` is the profile's own. */
    const tablesDatabase = signal<string | null>(null);

    /**
     * Seeded once from the first tab that lands; olas has no synchronous cache read. On the warm
     * path the seed lands before paint. The latch stops a later change from reseeding it.
     */
    const pollInterval = signal(5000);
    let pollSeeded = false;
    ctx.effect(() => {
      const t = tab.value;
      if (!pollSeeded && t) {
        pollSeeded = true;
        pollInterval.set(t.pollIntervalMs ?? 5000);
      }
    });
    const isPaused = signal(false);
    const monitorView = signal<MonitorView>('metrics');

    /**
     * The Operations view, a 0-or-1 child: switching to Metrics disposes its filters, sort and
     * history.
     */
    const slowQueries = attachWhen(ctx, slowQueriesController, {
      // An engine with no operations view never attaches it.
      when: () =>
        monitorView.value === 'operations' &&
        engineAdapter.value !== null &&
        adapter.value.operations !== null,
      // A new engine or connection builds a new child, with that engine's spec.
      key: () => `${engine.value}:${connectionId.value ?? ''}`,
      props: () => ({
        connectionId: connectionId.peek() ?? '',
        initialPollInterval: pollInterval.peek(),
        initialIsPaused: isPaused.peek(),
        operations: adapter.peek().operations as MonitorOperationsSpec
      })
    });

    const statusSub = createQuery(ctx, serverStatusQuery, {
      // The placeholder is never fetched with: `createUse` evaluates the key thunk only while
      // `enabled()` is true, and `enabled` reads the same signal, so the effect still re-runs
      // when the tab lands.
      key: (): [string] => [connectionId.value ?? ''],
      // NOT `&& !isPaused` — see the file header.
      enabled: () => !!connectionId.value && !isSnapshotEngine.value
    });

    /** The procedure's inferred shape is wider than what the view reads. */
    const data = computed(() => statusSub.data.value as ServerStatus | undefined);

    /** The same gates as `statusSub`, for an engine that answers `monitoring.snapshot`. */
    const snapshotSub = createQuery(ctx, monitorSnapshotQuery, {
      key: (): [string, string] => [connectionId.value ?? '', tablesDatabase.value ?? ''],
      enabled: () => !!connectionId.value && isSnapshotEngine.value
    });
    const snapshot = computed(() => snapshotSub.data.value as MonitorSnapshot | undefined);
    /** The picker's databases: read once the tab shows another engine's sample. */
    const databasesSub = createQuery(ctx, monitorDatabasesQuery, {
      key: (): [string] => [connectionId.value ?? ''],
      enabled: () => !!connectionId.value && isSnapshotEngine.value && snapshot.value !== undefined
    });
    const cardContext = computed<MonitorCardContext>(() => ({
      database: tablesDatabase.value,
      databases: databasesSub.data.value?.databases ?? []
    }));

    /** The subscription the tab polls: one engine's, never both. */
    const activeSub = () => (isSnapshotEngine.value ? snapshotSub : statusSub);
    /** The sample on screen, of whichever engine the tab watches. */
    const wire = computed<MonitorWire | undefined>(() =>
      isSnapshotEngine.value ? snapshot.value : data.value
    );

    /** A per-tab poll cadence (`workspace/pollLoop.ts`); it stops on error. */
    pollLoop(ctx, {
      active: () => !!connectionId.value && !isPaused.value && !activeSub().error.value,
      intervalMs: () => pollInterval.value,
      refetch: () => activeSub().refetch()
    });

    const history = signal<MonitorHistoryEntry[]>([]);
    /** The overview charts' points, 15 minutes at most. */
    const chartHistory = signal<MonitorChartPoint[]>([]);
    /** The charts' window in ms: 1, 5 or 15 minutes. Not saved with the tab. */
    const chartWindow = signal<number>(DEFAULT_CHART_WINDOW);

    /** One engine's samples: a body naming another engine starts the ring again. */
    let historyEngine = engine.peek();
    ctx.effect(() => {
      const current = engine.value;
      if (current !== historyEngine) {
        historyEngine = current;
        history.set([]);
        chartHistory.set([]);
      }
    });

    ctx.effect(() => {
      const current = wire.value;
      if (!current) return;
      const ts = new Date(current.collectedAt).getTime();
      /** `peek`, so the effect does not track the signal it writes; `ts > last` is the dedupe. */
      const prev = history.peek();
      const last = prev.length > 0 ? prev[prev.length - 1]!.timestamp : 0;
      // Dedupe: a repeat of the same `collectedAt` (a cache replay, or a server that
      // has not re-sampled yet) must not be pushed twice, or every sparkline gains a flat step
      // and every rate reads zero.
      if (ts > last) {
        history.set([...prev, { timestamp: ts, data: current }].slice(-MAX_HISTORY));
      }
    });

    const sparkTs = computed(() => getSparkTimestamps(history.value));
    const rateSparkTs = computed(() => getRateSparkTimestamps(history.value));

    /** `toModel` memoizes per wire object, so each sample converts once. */
    const model = computed<MonitorModel<object> | undefined>(() => {
      const current = wire.value;
      const own = engineAdapter.value;
      return current && own ? own.toModel(current) : undefined;
    });
    const samples = computed(() => {
      const own = engineAdapter.value;
      return own ? toModelSamples(history.value, own.toModel) : [];
    });

    const rates = computed<MonitorRates<MonitorRateKey> | null>(() => {
      const current = model.value;
      if (!current) return null;
      const engineRates = adapter.value.computeRates;
      return engineRates
        ? (engineRates(current, samples.value) as MonitorRates<MonitorRateKey>)
        : computeRates(adapter.value.rateKeys, current, samples.value);
    });

    /*
     * One chart point per new sample. `peek` keeps the written signal untracked; time is the
     * dedupe.
     */
    ctx.effect(() => {
      const entries = history.value;
      const own = engineAdapter.value;
      const current = model.value;
      const currentRates = rates.value;
      if (!own?.charts || !current || entries.length === 0) return;
      const t = entries[entries.length - 1]!.timestamp;
      const prev = chartHistory.peek();
      if (prev.length > 0 && prev[prev.length - 1]!.t >= t) return;
      // An engine with its own rate policy leaves an invalid rate out; MongoDB's shared one reads
      // 0 there, so its rates go to the chart only over a valid interval.
      const chartRates = own.computeRates
        ? currentRates
        : chartableRates(own.rateKeys, samples.value, currentRates);
      const read = own.charts.read as (
        model: MonitorModel<object>,
        rates: MonitorRates | null
      ) => Omit<MonitorChartPoint, 't'>;
      chartHistory.set(
        appendChartPoint(prev, {
          t,
          interval: pollInterval.peek(),
          ...read(current, chartRates)
        })
      );
    });

    const healthAlerts = computed<HealthAlert[]>(() => {
      const current = model.value;
      return current ? adapter.value.health(current, rates.value) : [];
    });

    const elapsed = createElapsed(ctx, isPaused);

    /** Plain `let`: an edge detector nothing renders. */
    let wasFetching = false;
    ctx.effect(() => {
      const fetching = activeSub().isFetching.value;
      if (fetching && !wasFetching) {
        ctx.deps.events.queryExecuteStart.emit({ tabId });
      } else if (!fetching && wasFetching) {
        ctx.deps.events.queryExecuteComplete.emit({ tabId });
      }
      wasFetching = fetching;
    });

    /**
     * Clear the tab's spinner on dispose, in an effect with no tracked reads so its cleanup runs
     * once. The tab driver does not suspend a monitor: it keeps polling in the background.
     */
    ctx.effect(() => () => {
      ctx.deps.events.queryExecuteComplete.emit({ tabId });
    });

    /**
     * Raw `createMutation`: no toast, no invalidation, and the rejection is swallowed; a test pins
     * that. The interval lives in the signal; the row is for the next open.
     */
    const setPollIntervalMutation = createMutation(ctx, {
      id: 'tab.setPollInterval',
      mutate: (vars: { id: string; pollIntervalMs: number }, { signal }) =>
        ctx.deps.trpc.tab.setPollInterval.mutate(vars, { signal })
    });

    const errorMessage = computed(() => {
      if (adapterError.value !== null) return adapterError.value;
      const err = activeSub().error.value;
      return err instanceof Error ? err.message : undefined;
    });

    return {
      /** Derived off the `tabGetQuery` subscription; the view reads it. */
      tab,
      /** Latches the once-shown gate; the bridge pushes it when `isActive` turns true. */
      setActive(active: boolean) {
        if (active) hasBeenActive.set(true);
      },

      connectionId,
      /** `null` while Metrics shows. */
      slowQueries,
      isPaused,
      pollInterval,
      monitorView,
      elapsed,
      /** The engine's adapter, from the tab's `providerId`; MongoDB's before the tab lands. */
      adapter,
      data,
      /** Another engine's sample, `undefined` on MongoDB and while the adapter loads. */
      snapshot: computed(() => (engineAdapter.value ? snapshot.value : undefined)),
      /** What the cards read beside the sample: the picked database and the picker's list. */
      cardContext,
      /** `data` as the neutral model, `undefined` before any data lands. */
      model,
      history,
      sparkTs,
      rateSparkTs,
      rates,
      healthAlerts,
      chartHistory,
      chartWindow,

      /**
       * `&& !data` spells out the three states: false before a connection id, true during the first
       * fetch, false once content shows.
       */
      isLoading: computed(
        () =>
          (activeSub().isLoading.value && !wire.value) ||
          (!!connectionId.value && engineAdapter.value === null && adapterError.value === null)
      ),
      isError: computed(() => adapterError.value !== null || activeSub().error.value !== undefined),
      errorMessage,
      /** The poll found no MONGODB-OIDC sign-in: the panel offers Sign in, not Retry. */
      needsSignIn: computed(() => errorMessage.value === OIDC_SIGN_IN_REQUIRED_TEXT),
      /** Connects, which signs in through the browser, and reads the server again. */
      async signIn(): Promise<void> {
        const id = connectionId.peek();
        if (id && (await signInAgain(ctx.deps, id))) {
          activeSub()
            .refetch()
            .catch(() => {});
        }
      },
      pauseLabel: computed(() => (isPaused.value ? 'Resume monitoring' : 'Pause monitoring')),

      setChartWindow(ms: number) {
        chartWindow.set(ms);
      },
      /** Opens the engine's server-details window, titled with the profile name. */
      async openServerDetails(): Promise<void> {
        const details = adapter.value.serverDetails;
        const id = connectionId.value;
        if (!details || !id) return;
        let connectionName = tab.value?.title?.replace(/^Monitor: /, '') || 'this connection';
        try {
          const view = (await ctx.deps.trpc.providerProfiles.get.query({ connectionId: id })) as {
            name?: string;
          };
          if (view.name) connectionName = view.name;
        } catch {
          // The tab's title names it.
        }
        ctx.deps.modals.openRegistry(details.modal, { connectionId: id, connectionName });
      },
      setMonitorView(view: MonitorView) {
        monitorView.set(view);
      },

      handlePollIntervalChange(value: number) {
        pollInterval.set(value);
        // Gate: no tab, no write.
        if (tab.peek()) {
          setPollIntervalMutation.run({ id: tabId, pollIntervalMs: value }).catch(() => {});
        }
      },

      togglePause() {
        const next = !isPaused.value;
        isPaused.set(next);
        // Resuming refetches explicitly, since the subscription never detached.
        if (!next)
          activeSub()
            .refetch()
            .catch(() => {});
      },

      /** The error panel's Retry; olas's `refetch()` really rejects, hence the `.catch`. */
      refetch(): void {
        // An adapter that did not load is loaded again.
        if (adapterError.peek() !== null) retryAdapter();
        activeSub()
          .refetch()
          .catch(() => {});
      },

      /** The next sample reads it; the cards keep the last one until then. */
      pickDatabase(database: string): void {
        tablesDatabase.set(database);
      }
    };
  }
);

export type ClusterMonitorApi = CtrlApi<typeof clusterMonitorController>;
