/**
 * The Operations view's Statements mode: pg_stat_statements-style statistics. The server sends the
 * first 200 by the chosen order, so clicking another number column rereads, and a second click on
 * the same column flips the order locally. It polls at the monitor's interval but at most every 10
 * seconds, only while shown and not paused. The search filters locally by text, database and user.
 * When the extension is not ready, the answer carries the steps to enable it; the monitor never
 * runs them.
 */
import { type Ctx, computed, createQuery, type Signal, signal } from '@kontsedal/olas-core';
import { monitorStatementsQuery } from '@renderer/data/queries/monitoring';
import { pollLoop } from '@renderer/workspace/pollLoop';
import type {
  MonitorStatementList,
  MonitorStatementsSort,
  PostgresqlStatement,
  PostgresqlStatementList
} from '@shared/providers/monitor/monitorWire';
import type { SortState, ViewMode } from '../slowQueries.helpers';

/** The shortest interval of the Statements mode. */
export const STATEMENTS_FLOOR_MS = 10_000;

/** The notice of a list with statements of other roles whose text the role may not read. */
export function hiddenTextNotice(count: number): string {
  const subject =
    count === 1
      ? '1 statement belongs to another role, and the connected role may not read its text.'
      : `${count} statements belong to other roles, and the connected role may not read their text.`;
  return `${subject} Grant it pg_read_all_stats to read that text.`;
}

/** The server had more statements than the list carries. */
export const STATEMENTS_TRUNCATED_NOTICE = 'Showing the first 200 statements by the sorted column.';

/** One row of the list, with the key that names it in the table. */
export interface StatementRow extends PostgresqlStatement {
  key: string;
}

export interface StatementsCollaborators {
  connectionId: string;
  viewMode: Signal<ViewMode>;
  isPaused: Signal<boolean>;
  pollInterval: Signal<number>;
  nsFilter: Signal<string>;
}

const SORT_VALUE: Partial<Record<MonitorStatementsSort, (row: PostgresqlStatement) => number>> = {
  totalTime: (row) => row.totalTimeMs,
  meanTime: (row) => row.meanTimeMs,
  calls: (row) => row.calls,
  rows: (row) => row.rows,
  blocksRead: (row) => row.sharedBlocksRead
};

/**
 * A statement's key: the four values that name an entry, its query ID, database, role and level.
 * A statement of another role has no ID, so its place in the answer names it.
 */
function keyOf(row: PostgresqlStatement, index: number): string {
  const rest = `${row.databaseId}:${row.userId}:${row.toplevel ? 'top' : 'nested'}`;
  return row.queryId === null ? `hidden:${index}:${rest}` : `${row.queryId}:${rest}`;
}

export function createStatements(ctx: Ctx, collaborators: StatementsCollaborators) {
  const { connectionId, viewMode, isPaused, pollInterval, nsFilter } = collaborators;
  const sort = signal<SortState<MonitorStatementsSort>>({ key: 'totalTime', dir: 'desc' });
  const expanded = signal<string | null>(null);
  /**
   * Set at the first entry of the mode and never cleared: the subscription then stays attached,
   * so a return to the mode shows the last rows at once (`slowQueries.controller.ts` header).
   */
  const entered = signal(false);
  ctx.effect(() => {
    if (viewMode.value === 'profiler' && !entered.peek()) entered.set(true);
  });

  const sub = createQuery(ctx, monitorStatementsQuery, {
    key: (): [string, MonitorStatementsSort] => [connectionId, sort.value.key],
    enabled: () => entered.value
  });

  const shows = () => viewMode.value === 'profiler';

  pollLoop(ctx, {
    active: () => shows() && !isPaused.value && !sub.error.value,
    intervalMs: () => Math.max(pollInterval.value, STATEMENTS_FLOOR_MS),
    refetch: () => sub.refetch()
  });

  /** A return to the mode, or a resume in it, reads the list once (the loop waits an interval). */
  let wasShown = false;
  let wasPaused = isPaused.peek();
  ctx.effect(() => {
    const shown = shows();
    const paused = isPaused.value;
    if (shown && !paused && (!wasShown || wasPaused) && entered.peek() && sub.data.peek()) {
      sub.refetch().catch(() => {});
    }
    wasShown = shown;
    wasPaused = paused;
  });

  /** PostgreSQL's list; a ClickHouse tab reads its query log elsewhere. */
  const list = computed<PostgresqlStatementList | undefined>(() => {
    const answer = sub.data.value as MonitorStatementList | undefined;
    return answer?.provider === 'postgresql' ? answer : undefined;
  });

  const rows = computed<StatementRow[]>(() => {
    const answer = list.value;
    if (!answer) return [];
    const needle = nsFilter.value.trim().toLowerCase();
    const keyed = answer.statements.map((row, index) => ({ ...row, key: keyOf(row, index) }));
    const kept = needle
      ? keyed.filter((row) =>
          [row.query, row.database, row.user].some((text) => text?.toLowerCase().includes(needle))
        )
      : keyed;
    const { key, dir } = sort.value;
    const value = SORT_VALUE[key] ?? ((row: PostgresqlStatement) => row.totalTimeMs);
    const sign = dir === 'asc' ? 1 : -1;
    return [...kept].sort((a, b) => sign * (value(a) - value(b)));
  });

  const notice = computed<string | null>(() => {
    const answer = list.value;
    if (!answer || answer.unavailable) return null;
    const notices = [
      ...(answer.hidden > 0 ? [hiddenTextNotice(answer.hidden)] : []),
      ...(answer.truncated ? [STATEMENTS_TRUNCATED_NOTICE] : []),
      // The read of the texts failed: the rows say "Text not read".
      ...(answer.textUnavailable?.hint ? [answer.textUnavailable.hint] : [])
    ];
    return notices.length > 0 ? notices.join(' ') : null;
  });

  return {
    sort,
    rows,
    notice,
    expanded,
    /** Why there is no list, with the steps to enable it. */
    unavailable: computed(() => list.value?.unavailable ?? null),
    /** The extension's version, when it is ready. */
    version: computed(() => list.value?.extension?.version ?? null),
    isLoading: computed(() => sub.isLoading.value && !sub.data.value),
    error: computed(() => sub.error.value as { message?: string } | undefined),
    toggleSort(key: MonitorStatementsSort) {
      const previous = sort.peek();
      sort.set(
        previous.key === key
          ? { key, dir: previous.dir === 'asc' ? 'desc' : 'asc' }
          : { key, dir: 'desc' }
      );
    },
    toggleExpand(key: string) {
      expanded.set(expanded.peek() === key ? null : key);
    },
    refetch() {
      sub.refetch().catch(() => {});
    }
  };
}

export type StatementsApi = ReturnType<typeof createStatements>;
