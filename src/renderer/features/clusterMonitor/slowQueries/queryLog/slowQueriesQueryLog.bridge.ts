/**
 * Unwraps ClickHouse's query log mode's signals (`slowQueries.queryLog.ts`) into
 * the plain values `QueryLogView` reads. The panel reads them itself, so a poll of the list renders
 * the panel and not the whole Operations view.
 */
import { useValue } from '@kontsedal/olas-react';
import type {
  QueryLogApi,
  QueryLogRow,
  QueryLogSort
} from '@renderer/features/clusterMonitor/slowQueries/queryLog/slowQueries.queryLog';
import { useMemo } from 'react';

export interface QueryLogState {
  rows: QueryLogRow[];
  sort: { key: QueryLogSort; dir: 'asc' | 'desc' };
  toggleSort: (key: QueryLogSort) => void;
  expanded: string | null;
  toggleExpand: (key: string) => void;
  notice: string | null;
  unavailable: { section: string; reason: string; hint?: string } | null;
  isLoading: boolean;
  error: { message?: string } | undefined;
  refetch: () => void;
}

/** The mode's bridge: its signals as plain values, so a poll renders this panel only. */
export function useQueryLogBridge(api: QueryLogApi): QueryLogState {
  const rows = useValue(api.rows);
  const sort = useValue(api.sort);
  const expanded = useValue(api.expanded);
  const notice = useValue(api.notice);
  const unavailable = useValue(api.unavailable);
  const isLoading = useValue(api.isLoading);
  const error = useValue(api.error);
  return useMemo(
    () => ({
      rows,
      sort,
      toggleSort: (key: QueryLogSort) => api.toggleSort(key),
      expanded,
      toggleExpand: (key: string) => api.toggleExpand(key),
      notice,
      unavailable,
      isLoading,
      error,
      refetch: () => api.refetch()
    }),
    [api, rows, sort, expanded, notice, unavailable, isLoading, error]
  );
}
