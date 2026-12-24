/**
 * The pure half of SlowQueries: the two duration-filter tables, the profiler-level table, the
 * row/entry shapes both the controller and the view speak, and the two predicates.
 *
 * They live outside `slowQueries.controller.ts` because a `defineController` body is not a module
 * namespace — six view files import `Operation` / `HistoryEntry` / `ProfilerEntry` / `ViewMode` /
 * `SortState` / `isCollScan` directly. `PROFILER_LEVELS` is here and not in
 * `slowQueriesControls.tsx`, because the success toast for `setProfilingLevel` is a controller
 * concern and a controller must not import a `.tsx` view module.
 */

import type { NeutralOperation, OpsSortKey } from '../monitorModel';

export const DURATION_FILTERS = [
  { label: 'All', value: 0 },
  { label: '> 100ms', value: 0.1 },
  { label: '> 1s', value: 1 },
  { label: '> 5s', value: 5 },
  { label: '> 30s', value: 30 },
  { label: '> 60s', value: 60 }
];

export const PROFILER_DURATION_FILTERS = [
  { label: 'All', value: 0 },
  { label: '> 100ms', value: 100 },
  { label: '> 500ms', value: 500 },
  { label: '> 1s', value: 1000 },
  { label: '> 5s', value: 5000 },
  { label: '> 30s', value: 30000 }
];

/**
 * Indexed by level, so `PROFILER_LEVELS[level]?.label` is the lookup both the buttons
 * and the success toast use.
 */
export const PROFILER_LEVELS = [
  { label: 'Off', value: 0 },
  { label: 'Slow', value: 1 },
  { label: 'All', value: 2 }
];

/** How many completed/running operations the history buffer keeps. */
export const MAX_HISTORY = 200;
/** Only operations at or above this many seconds are recorded in history. */
export const DEFAULT_HISTORY_THRESHOLD_SECS = 1;
/** How long a newly-seen operation's row stays highlighted. */
export const NEW_OP_HIGHLIGHT_MS = 2000;
/** How long a Kill button stays armed before it disarms itself. */
export const KILL_CONFIRM_MS = 3000;
/** Rows requested per profiler fetch. */
export const PROFILER_LIMIT = 200;

export type ViewMode = 'live' | 'history' | 'profiler';

export interface Operation {
  opid: string | number;
  /**
   * The row's identity in the table and in History when the id alone is not enough: a PostgreSQL
   * pid runs one statement after another. `opid` when absent.
   */
  key?: string;
  type: string;
  namespace: string;
  durationSecs: number;
  durationMicros: number;
  planSummary: string;
  commandShape: string;
  rawCommand: Record<string, unknown> | null;
  client: string;
  appName: string;
  description: string;
  waitingForLock: boolean;
  numYields: number;
  /**
   * The engine's own fields, by the name a `field:` column or a detail chip gives.
   * A MongoDB row has none.
   */
  fields?: Readonly<Record<string, string | number | null>>;
  /** The operations that block this one. A MongoDB row has none. */
  blockedBy?: ReadonlyArray<string | number>;
  /** The server reported no duration: the row prints a dash. */
  durationUnknown?: true;
}

export interface HistoryEntry extends Operation {
  seenAt: number;
  completedAt: number | null;
}

export interface ProfilerEntry {
  ts: string;
  millis: number;
  op: string;
  ns: string;
  planSummary: string;
  keysExamined: number;
  docsExamined: number;
  nreturned: number;
  responseLength: number;
  client: string;
  appName: string;
  user: string;
  command: Record<string, unknown> | null;
  commandShape: string;
}

type SortDir = 'asc' | 'desc';

/** Defined beside the adapter contract, which names it in a column spec. */
export type { OpsSortKey };
export type ProfilerSortKey = 'namespace' | 'duration' | 'plan' | 'scanned' | 'time';

export interface SortState<K extends string> {
  key: K;
  dir: SortDir;
}

/**
 * A `$currentOp` row in neutral words: `opid` to `id`, the namespace to `target`,
 * the command shape to `text`. MongoDB reports no user, no state and no blocker per row, so those
 * are `null`. The duration is the microsecond figure when the server sends one.
 */
export function toNeutralOperation(op: Operation): NeutralOperation {
  return {
    id: String(op.opid),
    kind: op.type,
    target: op.namespace,
    durationMs: op.durationMicros > 0 ? op.durationMicros / 1000 : op.durationSecs * 1000,
    state: null,
    wait: op.waitingForLock ? 'lock' : null,
    client: op.client,
    app: op.appName,
    user: null,
    text: op.commandShape,
    blockedBy: op.blockedBy && op.blockedBy.length > 0 ? op.blockedBy.join(', ') : null,
    ...(op.fields ? { fields: op.fields } : {})
  };
}

/**
 * The text of an engine's own field, for a `field:<name>` column. A
 * field the row does not report is `-`, the table's empty cell; `0` prints as `0`.
 */
export function fieldText(row: NeutralOperation, name: string): string {
  const value = row.fields?.[name];
  return value === null || value === undefined ? '-' : String(value);
}

/**
 * The order of two rows by an engine's own field, in `dir` (1 ascending, -1 descending). A field
 * the row does not report comes last in either direction; numbers compare as numbers, anything
 * else as text.
 */
export function compareFields(
  a: NeutralOperation,
  b: NeutralOperation,
  name: string,
  dir: 1 | -1 = 1
): number {
  const x = a.fields?.[name] ?? null;
  const y = b.fields?.[name] ?? null;
  if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
  if (typeof x === 'number' && typeof y === 'number') return dir * (x - y);
  return dir * String(x).localeCompare(String(y));
}

/** Whether the search box's text, lowercased, matches the row's target, client, app or kind. */
export function operationMatches(row: NeutralOperation, query: string): boolean {
  return (
    row.target.toLowerCase().includes(query) ||
    row.client.toLowerCase().includes(query) ||
    row.app.toLowerCase().includes(query) ||
    row.kind.toLowerCase().includes(query)
  );
}

export function isCollScan(planSummary: string): boolean {
  return planSummary.toUpperCase().includes('COLLSCAN');
}

/** The fields of a rejection that this probe reads, none of them certain. */
type ErrorProbe = { message?: unknown; data?: { code?: unknown } };

/**
 * Whether a query rejection is a permission problem rather than a fault. Reads two shapes because
 * the sidecar produces both: tRPC's `FORBIDDEN` code (the mapped path, `throwIfForbidden` in
 * `monitoring.ts`), and the "not authorized" text — case-folded, because MongoDB's raw unmapped
 * error says `not authorized on admin …` while the sidecar's own mapped messages say `Not
 * authorized to …`, and a case-sensitive probe matches only the first.
 *
 * `unknown` because callers pass errors from both stacks; the property probes are what makes it
 * total over either.
 */
export function isForbiddenError(error: unknown): boolean {
  if (!error) return false;
  return (
    (typeof (error as ErrorProbe).message === 'string' &&
      (error as { message: string }).message.toLowerCase().includes('not authorized')) ||
    (error as ErrorProbe).data?.code === 'FORBIDDEN'
  );
}
