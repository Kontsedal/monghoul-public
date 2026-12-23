/**
 * Unwraps the Statements mode's signals (`slowQueries.statements.ts`) into the
 * plain values `StatementsView` reads. The panel reads them itself, so a poll of the list renders
 * the panel and not the whole Operations view.
 */
import { useValue } from '@kontsedal/olas-react';
import type { SortState } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import type {
  StatementRow,
  StatementsApi
} from '@renderer/features/clusterMonitor/slowQueries/statements/slowQueries.statements';
import type {
  MonitorStatementsSort,
  MonitorUnavailable
} from '@shared/providers/monitor/monitorWire';
import { useMemo } from 'react';

export interface StatementsState {
  rows: StatementRow[];
  sort: SortState<MonitorStatementsSort>;
  toggleSort: (key: MonitorStatementsSort) => void;
  expanded: string | null;
  toggleExpand: (key: string) => void;
  notice: string | null;
  unavailable: MonitorUnavailable | null;
  isLoading: boolean;
  error: { message?: string } | undefined;
  refetch: () => void;
}

export function useStatementsBridge(api: StatementsApi): StatementsState {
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
      toggleSort: (key: MonitorStatementsSort) => api.toggleSort(key),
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
