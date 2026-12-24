import { useValue } from '@kontsedal/olas-react';
import { rawText } from '@renderer/features/sqlQuery/grid/providerGrid';
import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { JSONViewer } from '@renderer/primitives/display/jsonViewer';
import { Pagination, type PaginationProps } from '@renderer/results/components/pagination';
import type { TabularSource } from '@shared/providers/sql/sqlResult';

/*
 * The parts of a PostgreSQL result around its grid: the raw view, the
 * pagination bar and the result's own menu.
 */

/**
 * The raw view: the lossless `{columns, rows, completeness}`, MongoDB's JSON view; of a
 * SQL result, or of a payload with no SQL result.
 */
export function ProviderRawView({ result }: { result: TabularSource }) {
  return (
    <div className="h-full min-h-0" data-testid="result-raw">
      <JSONViewer value={rawText(result)} height="100%" />
    </div>
  );
}

/** The pagination bar of the shared frame, over the loaded rows. */
export function ProviderPagination({
  grid,
  hasMore,
  isSmall,
  total,
  trailing
}: {
  grid: ProviderGrid;
  hasMore: boolean;
  isSmall: boolean;
  /** The source's own count, such as a Redis key's size. */
  total?: PaginationProps['total'];
  /** Drawn after the readout, such as Load more. */
  trailing?: PaginationProps['trailing'];
}) {
  const page = useValue(grid.page);
  const pageCount = useValue(grid.pageCount);
  const pageSize = useValue(grid.pageSize);
  const rows = useValue(grid.rows);
  return (
    <Pagination
      currentPage={page}
      totalPages={pageCount}
      pageSize={pageSize}
      totalItems={rows.length}
      hasMore={hasMore}
      onPageChange={grid.setPage}
      onPageSizeChange={grid.setPageSize}
      itemNoun="Rows"
      isSmall={isSmall}
      {...(total ? { total } : {})}
      {...(trailing === undefined ? {} : { trailing })}
    />
  );
}
