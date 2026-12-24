/**
 * The Cluster Monitor's neutral model and the contract an engine adapter fills. Cards, rates and
 * header read the model by key, so a new engine adds an adapter, not cards.
 */

import type {
  MonitorOperations,
  MonitorSignalInput,
  MonitorStatementsSort,
  MonitorUnavailable
} from '@shared/providers/monitor/monitorWire';

/** What the header says about the server the sample came from. */
export interface MonitorServer {
  host: string;
  version: string;
  /** The storage engine, for MongoDB `wiredTiger`. */
  engine: string;
  process: string;
  uptimeSeconds: number;
  /** The replica set, or `null`. */
  group: string | null;
}

export interface MonitorMember {
  name: string;
  /** The member's state as the engine spells it, for MongoDB `PRIMARY` or `SECONDARY`. */
  state: string;
  /** `1` when the member is healthy. */
  health: number;
  self: boolean;
  pingMs: number;
  lagSeconds: number;
}

/**
 * One sample's model. `S` holds the engine's structured sections; MongoDB has none. A value the
 * server did not report is absent from its map, and `0` is a reported value.
 */
export interface MonitorModel<S extends object = Record<string, never>> {
  server: MonitorServer;
  /** Values that hold at one instant, by key: connections open, cache bytes used. */
  gauges: Readonly<Record<string, number>>;
  /** Values that only grow, by key. A rate is the change of a counter per second. */
  counters: Readonly<Record<string, number>>;
  members: readonly MonitorMember[];
  unavailable: readonly MonitorUnavailable[];
  collectedAt: string;
  /** Collection time, when the engine reports it. */
  durationMs: number | null;
  /** The engine's structured sections, typed by the engine. Absent for an engine with none. */
  sections?: S;
}

export interface Sample<T> {
  timestamp: number;
  data: T;
}

/** One running operation, in words every engine has. A field the engine lacks is `null`. */
export interface NeutralOperation {
  id: string;
  /** What the operation is: for MongoDB `query`, `update`, `getmore`. */
  kind: string;
  /** What it runs against: for MongoDB the namespace `db.collection`. */
  target: string;
  durationMs: number;
  state: string | null;
  /** What it waits on, for MongoDB `lock`. */
  wait: string | null;
  client: string;
  app: string;
  user: string | null;
  text: string;
  blockedBy: string | null;
  /** The engine's own fields by name. `null` is a field the server did not report. */
  fields?: Readonly<Record<string, string | number | null>>;
}

/**
 * The operations sort keys. Not persisted, so engines add keys freely. `field:<name>` sorts by
 * the engine's own field.
 */
export type OpsSortKey = 'namespace' | 'duration' | 'plan' | `field:${string}`;

/** One health chip. `unknown` is a check without data, never counted as healthy. */
export interface HealthAlert {
  label: string;
  value: string;
  severity: 'ok' | 'warn' | 'critical' | 'unknown';
  /** One sentence for a non-ok chip: the value against its threshold, or what to do. */
  detail?: string;
  card?: { key: string; title: string };
  /** The check read only part of its data, such as a role that sees its own sessions. */
  partial?: boolean;
}

/** Per-second rates by counter key. `K` narrows to one adapter's `rateKeys`. */
export type MonitorRates<K extends string = string> = Record<K, number>;

export interface MonitorHeader {
  host: string;
  badge: string | null;
  facts: string[];
  /** Sample cost in ms; a notice shows above half the poll interval. Absent for MongoDB. */
  sampleMs?: number;
}

/** The view maps each icon to a glyph. */
export type MonitorIcon =
  | 'hub'
  | 'speed'
  | 'filter'
  | 'storage'
  | 'memory'
  | 'swap'
  | 'document'
  | 'cursor'
  | 'lock'
  | 'temp'
  | 'wal'
  | 'checkpoint'
  | 'vacuum'
  | 'table'
  | 'database'
  | 'settings'
  | 'statements';

export interface MetricRowSpec {
  kind: 'row';
  key: string;
  label: string;
  value: string;
  subValue?: string;
  tooltip?: string;
  sparkData?: number[];
  sparkTimestamps?: number[];
  /** The card's headline row. */
  emphasis?: boolean;
}

export interface MetricBarSpec {
  kind: 'bar';
  key: string;
  label: string;
  /** 0 to 100. */
  percent: number;
  display: string;
  /** Warning and error percents; 70 and 90 when absent. */
  thresholds?: { warn: number; critical: number };
}

/**
 * Rows under a heading in a card. `stack` spaces the rows, `ruledStack` spaces them under a rule,
 * `ruled` puts a rule above rows that space themselves.
 */
export interface MetricGroupSpec {
  kind: 'group';
  key: string;
  heading: string;
  layout: 'stack' | 'ruledStack' | 'ruled';
  items: Array<MetricRowSpec | MetricBarSpec>;
}

/** A message in place of numbers: a section the server could not give, or a limit of the card. */
export interface MetricNoticeSpec {
  kind: 'notice';
  key: string;
  title: string;
  hint?: string;
}

export interface MetricListColumn {
  key: string;
  label: string;
  /** `end` for a number column. The first column takes the remaining width. */
  align?: 'start' | 'end';
}

/** A row's text per column key. A missing value is `—`. */
export interface MetricListRow {
  key: string;
  cells: Readonly<Record<string, string>>;
}

/** A short table inside a card, already formatted and cut; `more` counts the rows left out. */
export interface MetricListSpec {
  kind: 'list';
  key: string;
  heading?: string;
  columns: readonly MetricListColumn[];
  rows: readonly MetricListRow[];
  empty: string;
  /** For example `12 more`. */
  more?: string;
}

/** A choice inside a card. The grid sends it to the controller's `pick` by key. */
export interface MetricPickerSpec {
  kind: 'picker';
  key: string;
  label: string;
  value: string;
  options: readonly string[];
}

export type MetricItemSpec =
  | MetricRowSpec
  | MetricBarSpec
  | MetricGroupSpec
  | MetricNoticeSpec
  | MetricListSpec
  | MetricPickerSpec;

export interface MetricCardSpec {
  key: string;
  /** `lead` cards carry an `emphasis` row and come first in the flow; `band` cards are compact. */
  tier: 'lead' | 'band';
  title: string;
  icon: MonitorIcon;
  tooltip: string;
  items: MetricItemSpec[];
}

/**
 * One member row, for an engine whose members are not a replica set, such as a PostgreSQL
 * primary and its walsenders.
 */
export interface MemberRowSpec {
  key: string;
  name: string;
  state: string;
  tone: 'primary' | 'ok' | 'warn' | 'muted';
  /** `null` when the role cannot read the member's health. */
  healthy: boolean | null;
  self: boolean;
  /** Short facts under the name, such as `replay lag 1.2 s`. */
  facts: ReadonlyArray<{ text: string; tone?: 'warn' | 'critical' }>;
}

export interface MembersCardSpec {
  title: string;
  tooltip: string;
  members: readonly MonitorMember[];
  /** Drawn in place of `members` when present. */
  rows?: readonly MemberRowSpec[];
  /** Items under the members, such as replication slots or a notice. */
  items?: readonly MetricItemSpec[];
}

export interface MonitorTotal {
  label: string;
  value: string;
  tooltip: string;
}

export interface MonitorCards {
  /** The lead and band cards, in flow order. */
  flow: MetricCardSpec[];
  members: MembersCardSpec | null;
  totals: MonitorTotal[];
}

/** The controller's choices the cards may read. MongoDB's cards read none. */
export interface MonitorCardContext {
  /** The database for table statistics, or `null` for the profile's own. */
  database: string | null;
  databases: readonly string[];
}

/** `samples` is the history as models, oldest first. */
export interface MonitorCardInput<S extends object = Record<string, never>> {
  model: MonitorModel<S>;
  samples: ReadonlyArray<Sample<MonitorModel<S>>>;
  sparkTs: number[];
  rateSparkTs: number[];
  rates: MonitorRates | null;
  context?: MonitorCardContext;
}

export interface OperationColumnSpec {
  /** `field:<name>` draws the engine's own field. */
  key: 'target' | 'duration' | 'plan' | 'blockedBy' | `field:${string}`;
  label: string;
  sortKey: OpsSortKey;
  tip: string;
  /** The `<col>` width; without one the column takes the remaining width. */
  width?: string;
}

export interface DurationOption {
  label: string;
  value: number;
}

export interface MonitorSwitchSpec {
  label: string;
  titleWhenOn: string;
  titleWhenOff: string;
  ariaWhenOn: string;
  ariaWhenOff: string;
}

export interface MonitorKillSpec {
  verb: string;
  confirm: string;
  title: string;
  confirmTitle: string;
  label: (id: string | number) => string;
  confirmLabel: (id: string | number) => string;
  /** The rows that show the button; every row when absent. */
  when?: (op: {
    type: string;
    fields?: Readonly<Record<string, string | number | null>>;
  }) => boolean;
}

export interface MonitorTerminateSpec {
  label: string;
  menuLabel: (id: string | number) => string;
}

/** The expanded row's words. MongoDB's are the defaults. */
export interface MonitorDetailSpec {
  idLabel: string;
  typeLabel: string;
  targetLabel: string;
  language: 'json' | 'sql';
  fields: ReadonlyArray<{ field: string; label: string }>;
  clientLabel?: string;
  appLabel?: string;
}

/** The Live list of an engine other than MongoDB, which reads `getCurrentOps` instead. */
export interface MonitorSessionsSpec {
  toList: (wire: MonitorOperations) => { operations: unknown[]; notice: string | null };
  killAction: 'cancel' | 'kill';
  noun: string;
  /** The `monitoring.cancelOperation` input for a row, or `null` when it cannot name its target. */
  signal: (
    row: {
      opid: string | number;
      fields?: Readonly<Record<string, string | number | null>>;
    },
    action: 'cancel' | 'terminate' | 'kill'
  ) => MonitorSignalInput | null;
}

/** A number column of the query log: the order the server picks the first 200 by. */
export interface MonitorQueryLogColumn {
  key: 'duration' | 'readRows' | 'memory';
  label: string;
  tip: string;
}

export interface MonitorQueryLogSpec {
  help: string;
  columns: readonly MonitorQueryLogColumn[];
  /** The expanded row's words; ClickHouse's when absent. */
  detail?: {
    hostLabel: string;
    idLabel: string;
    userLabel: string;
    timeLabel: string;
    numbers: boolean;
    language: 'sql' | 'plaintext';
  };
  /** The mode's words; ClickHouse's when absent. Redis's slow log lists commands. */
  words?: { title: string; text: string; one: string; many: string };
}

export interface MonitorOperationsSpec {
  /** The third label is the engine's own log, or `null` for none. */
  modes: { live: string; history: string; log: string | null };
  modesHelp: string;
  /** What the count names; `op` and `ops` when absent. */
  countNoun?: { one: string; many: string };
  columns: readonly OperationColumnSpec[];
  /** In seconds. */
  liveDurations: readonly DurationOption[];
  /** In milliseconds. */
  logDurations: readonly DurationOption[];
  /** The Live mode's switch, on by default. MongoDB hides its own operations with it. */
  internal?: MonitorSwitchSpec;
  /** Keeps only blocked rows. Off by default. */
  blockedOnly?: MonitorSwitchSpec;
  kill: MonitorKillSpec | null;
  detail?: MonitorDetailSpec;
  sessions?: MonitorSessionsSpec;
  /** MongoDB's `formatDuration` when absent. */
  formatDuration?: (seconds: number) => string;
  preview?: boolean;
  summary?: { live: string; history: string; title: string };
  lockWaitLabel?: string;
  terminate?: MonitorTerminateSpec;
  /** MongoDB's 64px when absent. */
  actionWidth?: string;
  statements?: MonitorStatementsSpec;
  queryLog?: MonitorQueryLogSpec;
}

export interface MonitorStatementsColumn {
  key: MonitorStatementsSort;
  label: string;
  tip: string;
}

export interface MonitorStatementsSpec {
  help: string;
  text: { label: string; tip: string };
  columns: readonly MonitorStatementsColumn[];
}

export interface MonitorChartSeries {
  /** Unique across the engine's charts: the reading's `values` key. */
  key: string;
  label: string;
}

/** One overview chart. Its lines share one unit, so they share one axis. */
export interface MonitorChartSpec {
  key: string;
  title: string;
  unit: string;
  format: (value: number) => string;
  series: readonly MonitorChartSeries[];
  /**
   * `zero` (default): 0 to a round number. `percent`: 0 to 100. `fit`: the window's range, for a
   * ratio near one value that would draw flat on a 0-100 axis.
   */
  range?: 'zero' | 'percent' | 'fit';
  /** A `zero` axis tops out at 1, 2, 4 or 8 KB, MB or GB. */
  bytes?: boolean;
  ceiling?: number;
  minSpan?: number;
}

export interface MonitorChartReading {
  /** Each series' value by key; `null` breaks the line. */
  values: Readonly<Record<string, number | null>>;
  /** A dashed limit line per chart, such as the cache eviction point. */
  limits?: Readonly<Record<string, { value: number; label: string }>>;
  /** A unit replacing the chart's own, by chart key. */
  units?: Readonly<Record<string, string>>;
}

export interface MonitorChartsSpec<S extends object = Record<string, never>> {
  specs: readonly MonitorChartSpec[];
  read: (model: MonitorModel<S>, rates: MonitorRates | null) => MonitorChartReading;
}

export interface MonitorChartPoint extends MonitorChartReading {
  t: number;
  /** The poll interval in ms. A step over 2.5 intervals on either side is a gap. */
  interval?: number;
}

/**
 * One engine's monitor. `W` is the wire sample, read only by `toModel`; `K` the rate keys; `S`
 * the sections. Everything else reads the model, so the view has no engine-specific path.
 */
export interface MonitorAdapter<
  W,
  K extends string = string,
  S extends object = Record<string, never>
> {
  providerId: string;
  /** Pure and memoized per wire object. */
  toModel: (wire: W) => MonitorModel<S>;
  rateKeys: readonly K[];
  /**
   * The engine's rate policy, which omits a key with no valid rate (first sample, reset). Without
   * it the controller uses `computeRates`, where such a rate reads 0.
   */
  computeRates?: (
    current: MonitorModel<S>,
    samples: ReadonlyArray<Sample<MonitorModel<S>>>
  ) => MonitorRates;
  health: (model: MonitorModel<S>, rates: MonitorRates | null) => HealthAlert[];
  header: (model: MonitorModel<S>) => MonitorHeader;
  cards: (input: MonitorCardInput<S>) => MonitorCards;
  /** In the order the toolbar renders them. */
  pollOptions: ReadonlyArray<{ label: string; value: number }>;
  charts?: MonitorChartsSpec<S>;
  /** `null` for an engine without one; the toolbar then has no Metrics and Operations switch. */
  operations: MonitorOperationsSpec | null;
  /** A window with every field the server reports, such as Redis's INFO. */
  serverDetails?: { label: string; modal: 'redis-server-info' };
}
