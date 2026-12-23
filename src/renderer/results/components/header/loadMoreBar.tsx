/** MongoDB's Load more bar: how many documents show, and a button for each larger limit. */
import { cn } from '@renderer/utils/cn';

/** A `Load more` choice's label: `Load 5,000`, or `5K` on a small panel; `0` is all. */
function loadMoreLabel(limit: number, isSmall: boolean): string {
  if (limit === 0) return isSmall ? 'All' : 'Load all';
  return isSmall ? `${limit / 1000}K` : `Load ${limit.toLocaleString('en-US')}`;
}

export function LoadMoreBar({
  isSmall,
  isLoadingMore,
  disabled,
  resultLimit,
  options,
  noun,
  onLoadMore
}: {
  isSmall: boolean;
  isLoadingMore: boolean;
  /** The bar stays drawn with its buttons off while the rows are read again under it. */
  disabled: boolean;
  resultLimit?: number;
  /** The limits to offer, `0` for all. */
  options: readonly number[];
  /** What the bar counts, in the plural. */
  noun: string;
  onLoadMore: (limit: number) => void;
}) {
  return (
    <div
      data-testid="result-load-more"
      className={`flex items-center gap-2 border-t ${isSmall ? 'px-2 py-1' : 'px-3 py-1.5'}`}
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'color-mix(in srgb, var(--color-warning) 5%, var(--color-background))'
      }}
    >
      {isLoadingMore ? (
        <span
          className="flex items-center gap-1.5 text-10"
          style={{ color: 'var(--color-foreground-secondary)' }}
        >
          <svg
            aria-hidden="true"
            className="animate-spin h-3 w-3"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="3"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
            />
          </svg>
          Loading more {noun}...
        </span>
      ) : (
        <span className="text-10" style={{ color: 'var(--color-foreground-secondary)' }}>
          Showing first {resultLimit?.toLocaleString()} {noun}.
        </span>
      )}
      <div className="flex items-center gap-1">
        {options
          .map((limit) => ({ label: loadMoreLabel(limit, isSmall), limit }))
          .filter((opt) => !resultLimit || opt.limit === 0 || opt.limit > resultLimit)
          .map((opt) => (
            <button
              type="button"
              key={opt.limit}
              onClick={() => onLoadMore(opt.limit)}
              disabled={isLoadingMore || disabled}
              title={opt.limit === 0 ? 'May be slow for large collections' : undefined}
              className={cn(
                'text-10 font-medium rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed border border-[var(--color-border-control)] text-primary bg-transparent enabled:hover:bg-hover',
                isSmall ? 'px-1.5 py-0.5' : 'px-2 py-0.5'
              )}
            >
              {opt.label}
            </button>
          ))}
      </div>
    </div>
  );
}
