/**
 * ClickHouse's query log mode of the Operations view:
 * the finished and failed queries of the last hour, from `system.query_log` of every replica.
 *
 * As the Statements mode (`slowQueries.statements.ts`): the server sends the first 200 by the
 * picked column, a click on another column reads the list by it, and a second click turns the
 * direction over the same rows. The list polls with the monitor's interval, at most every 10
 * seconds, only while the mode shows and the tab is not paused. The search box filters the rows
 * here. When the server keeps no query log or the user may not read it, the answer says why.
 */
import { type Ctx, computed, createQuery, type Signal, signal } from '@kontsedal/olas-core';
import { monitorStatementsQuery } from '@renderer/data/queries/monitoring';
import { pollLoop } from '@renderer/workspace/pollLoop';
import type {
  ClickhouseLoggedQuery,
  ClickhouseQueryLog,
  MonitorStatementList,
  RedisSlowLog
} from '@shared/providers/monitor/monitorWire';
import type { MonitorQueryLogColumn } from '../../monitorModel';
import type { SortState, ViewMode } from '../slowQueries.helpers';
import { STATEMENTS_FLOOR_MS } from '../statements/slowQueries.statements';

export type QueryLogSort = MonitorQueryLogColumn['key'];

/** One row of the list, with the key that names it in the table. */
export interface QueryLogRow extends ClickhouseLoggedQuery {
  key: string;
}

/** The server had more entries than the list carries. */
export const QUERY_LOG_TRUNCATED_NOTICE = 'Showing the first 200 queries by the sorted column.';

const SORT_VALUE: Record<QueryLogSort, (row: ClickhouseLoggedQuery) => number> = {
  duration: (row) => row.durationMs,
  readRows: (row) => row.readRows,
  memory: (row) => row.memoryBytes
};

/**
 * Redis's slow log in the query log's shape, so one panel shows both: the client in the
 * replica's place, the entry number as the ID, the client's name as the user, and no row or
 * memory numbers (the spec's `detail.numbers` hides them).
 */
export function slowLogAsQueryLog(log: RedisSlowLog): ClickhouseQueryLog {
  return {
    provider: 'clickhouse',
    collectedAt: log.collectedAt,
    durationMs: log.durationMs,
    entries: log.entries.map((entry) => ({
      host: entry.client ?? '',
      queryId: String(entry.id),
      type: 'QueryFinish',
      eventTime: entry.time,
      durationMs: entry.durationMicros / 1000,
      user: entry.clientName,
      database: null,
      readRows: 0,
      readBytes: 0,
      resultRows: 0,
      memoryBytes: 0,
      exceptionCode: null,
      exception: null,
      query: entry.command
    })),
    // The help says the newest 128 entries; the 200-row notice is ClickHouse's.
    truncated: false,
    unavailable: log.unavailable
  };
}

export interface QueryLogCollaborators {
  connectionId: string;
  viewMode: Signal<ViewMode>;
  isPaused: Signal<boolean>;
  pollInterval: Signal<number>;
  nsFilter: Signal<string>;
}

export function createQueryLog(ctx: Ctx, collaborators: QueryLogCollaborators) {
  const { connectionId, viewMode, isPaused, pollInterval, nsFilter } = collaborators;
  const sort = signal<SortState<QueryLogSort>>({ key: 'duration', dir: 'desc' });
  const expanded = signal<string | null>(null);
  const entered = signal(false);
  ctx.effect(() => {
    if (viewMode.value === 'profiler' && !entered.peek()) entered.set(true);
  });

  const sub = createQuery(ctx, monitorStatementsQuery, {
    key: (): [string, QueryLogSort] => [connectionId, sort.value.key],
    enabled: () => entered.value
  });

  const shows = () => viewMode.value === 'profiler';

  pollLoop(ctx, {
    active: () => shows() && !isPaused.value && !sub.error.value,
    intervalMs: () => Math.max(pollInterval.value, STATEMENTS_FLOOR_MS),
    refetch: () => sub.refetch()
  });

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

  const list = computed<ClickhouseQueryLog | undefined>(() => {
    const answer = sub.data.value as MonitorStatementList | undefined;
    if (answer?.provider === 'redis') return slowLogAsQueryLog(answer);
    return answer?.provider === 'clickhouse' ? answer : undefined;
  });

  const rows = computed<QueryLogRow[]>(() => {
    const answer = list.value;
    if (!answer) return [];
    const needle = nsFilter.value.trim().toLowerCase();
    // A client can send one query ID again (a job's fixed ID), so the end time is in the key
    // the place in the answer settles the rest.
    const seen = new Map<string, number>();
    const keyed = answer.entries.map((row) => {
      const base = `${row.host}:${row.queryId}:${row.type}:${row.eventTime ?? ''}`;
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return { ...row, key: count === 0 ? base : `${base}:${count}` };
    });
    const kept = needle
      ? keyed.filter((row) =>
          [row.query, row.database, row.user, row.host, row.queryId].some((text) =>
            text?.toLowerCase().includes(needle)
          )
        )
      : keyed;
    const { key, dir } = sort.value;
    const sign = dir === 'asc' ? 1 : -1;
    return [...kept].sort((a, b) => sign * (SORT_VALUE[key](a) - SORT_VALUE[key](b)));
  });

  return {
    sort,
    rows,
    expanded,
    notice: computed(() => (list.value?.truncated ? QUERY_LOG_TRUNCATED_NOTICE : null)),
    /** Why there is no list: the log is off, or the user may not read it. */
    unavailable: computed(() => list.value?.unavailable ?? null),
    isLoading: computed(() => sub.isLoading.value && !sub.data.value),
    error: computed(() => sub.error.value as { message?: string } | undefined),
    toggleSort(key: QueryLogSort) {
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

export type QueryLogApi = ReturnType<typeof createQueryLog>;
