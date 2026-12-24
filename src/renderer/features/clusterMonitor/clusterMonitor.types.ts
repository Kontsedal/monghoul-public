/**
 * The view contract, stated explicitly rather than inferred from the controller's return type —
 * an inferred one cannot survive an api that holds signals. Writing it out keeps
 * `clusterMonitor.view.tsx`'s JSX plain values in, no signals, including the three the view
 * forwards to the still-React `SlowQueries` (`connectionId`, `pollInterval`, `isPaused`).
 */

import type { ElementRefCallback } from '@renderer/platform/viewTypes';
import type { MonitorSnapshot } from '@shared/providers/monitor/monitorWire';
import type { ClusterMonitorTab } from '@shared/types';
import type { ClusterMonitorAdapter, MonitorHistoryEntry } from './clusterMonitor.adapter';
import type { ServerStatus } from './clusterMonitor.helpers';
import type { MonitorToolbarTier } from './clusterMonitor.widths';
import type {
  HealthAlert,
  MonitorCardContext,
  MonitorChartPoint,
  MonitorRates
} from './monitorModel';
import type { SlowQueriesApi } from './slowQueries/slowQueries.controller';

export interface ClusterMonitorProps {
  tabId: string;
  isActive?: boolean;
}

export type MonitorView = 'metrics' | 'operations';

/** Both moved to `monitorModel.ts` with the adapter contract; re-exported for the view. */
export type { HealthAlert, MonitorRates };

export interface ClusterMonitorController {
  /** `undefined` until `tab.get` lands; the view renders nothing without it. */
  tab: ClusterMonitorTab | undefined;
  /** Forwarded to `<SlowQueries>` — the `!` in the view is the frozen JSX. */
  connectionId: string | undefined;

  isPaused: boolean;
  pauseLabel: string;
  togglePause: () => void;

  pollInterval: number;
  handlePollIntervalChange: (value: number) => void;

  monitorView: MonitorView;
  /**
   * The Operations view's controller, owned by `clusterMonitorController`. `null` exactly when
   * Metrics is showing instead.
   */
  slowQueriesApi: SlowQueriesApi | null;
  setMonitorView: (view: MonitorView) => void;

  /** Seconds of unpaused monitoring, accumulated across pause/resume cycles. */
  elapsed: number;

  /**
   * The provider's adapter. The view reads the header, the card spec and the poll cadences
   * through it. There is no `model` beside `data`: the view asks `adapter.toModel(data)`, which
   * returns the object the controller already built, so a model can never be older than `data`.
   */
  adapter: ClusterMonitorAdapter;
  /** MongoDB's sample. `undefined` on a tab of another engine, which fills `snapshot`. */
  data: ServerStatus | undefined;
  /**
   * Another engine's sample (`monitoring.snapshot`). Optional, so a view built
   * for a MongoDB tab needs no such field.
   */
  snapshot?: MonitorSnapshot | undefined;
  /** The ring buffer of samples, of the tab's engine. */
  history: MonitorHistoryEntry[];
  /** What the cards read beside the sample: the picked database and the picker's list. */
  cardContext?: MonitorCardContext;
  /** Picks the database the table statistics read. */
  pickDatabase?: (database: string) => void;
  sparkTs: number[];
  rateSparkTs: number[];
  /** Per-second rates over the last two samples, or `null` before any data lands. */
  rates: MonitorRates | null;
  healthAlerts: HealthAlert[];
  /** The overview charts' points, oldest first, 15 minutes at most. */
  chartHistory: MonitorChartPoint[];
  /** The charts' window in ms. */
  chartWindow: number;
  setChartWindow: (ms: number) => void;
  /** Opens the adapter's `serverDetails` window. */
  openServerDetails: () => void;

  isLoading: boolean;
  isError: boolean;
  errorMessage: string | undefined;
  refetch: () => void;
  /** The error is `OIDC_SIGN_IN_REQUIRED_TEXT`: the panel offers Sign in instead of Retry. */
  needsSignIn: boolean;
  /** Connects, which signs in through the browser, then reads the server again. */
  signIn: () => void;

  /**
   * How much of the toolbar's wording this width can hold. `clusterMonitor.widths.ts` adds it up
   * from the parts in the row.
   */
  toolbarTier: MonitorToolbarTier;
  /**
   * Whether Pause draws its word. The row's room AND the content floor, because the floor frees
   * enough space that the budget alone would hand the word back below it.
   */
  showPauseLabel: boolean;
  /** Narrower than a metric card can be laid out; the view shows only the health strip. */
  isTooNarrowForCards: boolean;
  /** Narrower than the Operations table; its lists draw stacked rows. */
  isOperationsStacked: boolean;
  /** Wide enough for the chosen operation's detail beside the table. */
  isOperationsSideDetail: boolean;
  /** Narrower than the Statements and Query Log tables; their lists draw stacked rows. */
  isLogStacked: boolean;
  toolbarRef: ElementRefCallback<HTMLDivElement>;
}
