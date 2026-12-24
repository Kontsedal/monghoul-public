import { cn } from '@renderer/utils/cn';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';

export interface PaginationProps {
  currentPage: number;
  totalPages: number;
  pageSize: number;
  totalItems: number;
  /**
   * Whether more rows exist BEYOND the ones loaded, in which case `totalItems` is what has been
   * fetched and not the collection total.
   *
   * Without it the bar would show `of 60` as a definite fact while the result header shows `60+`
   * for the same number.
   */
  hasMore?: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  isSmall?: boolean;
  /** What a page holds, in the page-size field's name: `Documents` (MongoDB) or `Rows` (SQL). */
  itemNoun?: string;
  /**
   * How many items the source holds, when the caller knows more than the loaded count, such as a
   * Redis key's size. The readout is then "1–4 of 6 fields", and `hasMore` adds no
   * "loaded".
   */
  total?: { count: number; noun: string };
  /** Drawn after the readout, such as a Load more button. */
  trailing?: React.ReactNode;
}

const PAGE_SIZE_PRESETS = [10, 25, 50, 100, 200, 500, 1000];
/**
 * The largest page size a user can type: 10,000, which is what the routes that save a tab's page
 * size accept (`src/sidecar/query/mongodbTabs.ts`, `src/sidecar/workspace/tabs/providerTabData.ts`). The list stops
 * at 1,000, and a typed number may go past it: a field clamped to the largest preset would read
 * as one that refuses 2,000.
 *
 * A number over the maximum is clamped, not reverted. A silent revert to the current size reads
 * as a field that ignores what you typed; with a clamp, the number that lands is the number in
 * the field.
 */
const MAX_PAGE_SIZE = 10_000;

const PageSizeSelector = ({
  pageSize,
  onPageSizeChange,
  itemNoun
}: {
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  itemNoun: string;
}) => {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(pageSize));
  const [showPresets, setShowPresets] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const submit = useCallback(() => {
    const num = parseInt(value, 10);
    if (Number.isNaN(num) || num < 1) {
      // Nothing usable was typed — there is no number to clamp, so keep the current one.
      setValue(String(pageSize));
    } else {
      const clamped = Math.min(num, MAX_PAGE_SIZE);
      setValue(String(clamped));
      onPageSizeChange(clamped);
    }
    setEditing(false);
    setShowPresets(false);
  }, [value, pageSize, onPageSizeChange]);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  useEffect(() => {
    setValue(String(pageSize));
  }, [pageSize]);

  useEffect(() => {
    if (!showPresets) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowPresets(false);
        setEditing(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showPresets]);

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => {
          setEditing(true);
          setShowPresets(true);
        }}
        // No `tabular-nums` here: the whole bar carries it, so the digits match the readout beside
        // it. IBM Plex Sans gives the tabular `1` wide side bearings.
        className="text-11 transition-colors border-none bg-none cursor-pointer p-0 text-foreground-tertiary hover:text-foreground-secondary"
        style={{ borderBottom: '1px dotted var(--color-border)' }}
        title="Change page size"
      >
        {pageSize}/page
      </button>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <input
        autoComplete="off"
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
          if (e.key === 'Escape') {
            setValue(String(pageSize));
            setEditing(false);
            setShowPresets(false);
            inputRef.current?.blur();
          }
        }}
        onBlur={() => {
          setTimeout(() => {
            if (!containerRef.current?.contains(document.activeElement)) {
              submit();
            }
          }, 150);
        }}
        aria-label={`${itemNoun} per page (1 to ${MAX_PAGE_SIZE.toLocaleString('en-US')})`}
        title={`${itemNoun} per page — 1 to ${MAX_PAGE_SIZE.toLocaleString('en-US')}`}
        className="text-center outline-none rounded text-11 px-1"
        style={{
          backgroundColor: 'transparent',
          border: 'none',
          borderBottom: '1px solid var(--color-primary)',
          borderRadius: 0,
          color: 'var(--color-foreground)',
          caretColor: 'var(--color-primary)',
          width: '48px',
          padding: '0 4px',
          lineHeight: 'inherit'
        }}
      />
      {showPresets && (
        <div
          className="absolute bottom-full mb-1 left-1/2 -translate-x-1/2 border rounded py-1 z-50"
          style={{
            backgroundColor: 'var(--color-background-tertiary)',
            borderColor: 'var(--color-border)',
            minWidth: '64px'
          }}
        >
          {PAGE_SIZE_PRESETS.map((preset) => (
            <button
              type="button"
              key={preset}
              onMouseDown={(e) => {
                e.preventDefault();
                onPageSizeChange(preset);
                setEditing(false);
                setShowPresets(false);
              }}
              className={cn(
                'w-full text-center text-11 py-1 px-2 transition-colors border-none bg-transparent cursor-pointer hover:bg-hover',
                preset === pageSize ? 'text-primary' : 'text-foreground-secondary'
              )}
              style={{ fontWeight: preset === pageSize ? 600 : 400 }}
            >
              {preset}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const Pagination = memo(
  ({
    currentPage,
    totalPages,
    pageSize,
    totalItems,
    hasMore = false,
    onPageChange,
    onPageSizeChange,
    isSmall = false,
    itemNoun = 'Documents',
    total,
    trailing
  }: PaginationProps): React.JSX.Element => {
    const [isEditingPage, setIsEditingPage] = useState(false);
    const [pageInputValue, setPageInputValue] = useState('');
    const pageInputRef = useRef<HTMLInputElement>(null);

    const startItem = (currentPage - 1) * pageSize + 1;
    const endItem = Math.min(currentPage * pageSize, totalItems);

    useEffect(() => {
      if (isEditingPage && pageInputRef.current) {
        pageInputRef.current.focus();
        pageInputRef.current.select();
      }
    }, [isEditingPage]);

    const handlePageInputSubmit = (): void => {
      const page = parseInt(pageInputValue, 10);
      if (!Number.isNaN(page) && page >= 1 && page <= totalPages) {
        onPageChange(page);
      }
      setIsEditingPage(false);
    };

    return (
      <div
        data-testid="pagination"
        // `tabular-nums` on the bar rather than on individual controls: every readout in this row
        // is a number, so the figures agree, and the range does not jitter sideways as the digits
        // change while you page through.
        className={`border-t flex items-center justify-between tabular-nums ${
          isSmall ? 'px-2 py-0.5 gap-1' : 'px-3 py-1 gap-3'
        }`}
        style={{
          borderColor: 'var(--color-section-resultViewer-paginationBorder)',
          backgroundColor: 'var(--color-section-resultViewer-paginationBackground)'
        }}
      >
        {/* `items-baseline`, not `items-center`: the page-size trigger carries a 1px dotted
            bottom border as its affordance and the range readout beside it carries none, so
            centring would lift the trigger's text above its neighbour. */}
        <div
          className="flex items-baseline gap-2 min-w-0 text-11"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          {/* "of N" is a claim about the TOTAL, and it is only true when the total is known.
              With more rows beyond what was fetched it becomes "of N loaded".

              `py-0.5` is the page button's padding. It keeps the bar one height when the page
              controls do not render, so a result that grows a second page does not push the
              bar up by 3px. The AI Activity drawer's footer band matches that height. */}
          <span data-testid="pagination-info" className="whitespace-nowrap py-0.5">
            <span style={{ color: 'var(--color-foreground-secondary)' }}>
              {startItem.toLocaleString()}
            </span>
            <span className="mx-0.5">–</span>
            <span style={{ color: 'var(--color-foreground-secondary)' }}>
              {endItem.toLocaleString()}
            </span>
            <span className="mx-1">of</span>
            <span style={{ color: 'var(--color-foreground-secondary)' }}>
              {(total?.count ?? totalItems).toLocaleString()}
            </span>
            {total ? (
              <span className="ml-1">{total.noun}</span>
            ) : (
              hasMore && <span className="ml-1">loaded</span>
            )}
          </span>
          {trailing}
          {!isSmall && (
            <PageSizeSelector
              pageSize={pageSize}
              onPageSizeChange={onPageSizeChange}
              itemNoun={itemNoun}
            />
          )}
        </div>

        {totalPages > 1 && (
          <div className="flex items-center shrink-0 gap-0.5">
            <button
              type="button"
              data-testid="pagination-prev"
              onClick={() => onPageChange(currentPage - 1)}
              disabled={currentPage === 1}
              className="p-0.5 rounded transition-colors disabled:opacity-25 disabled:cursor-not-allowed border-none bg-none cursor-pointer text-foreground-tertiary enabled:hover:text-foreground-secondary enabled:hover:bg-hover"
              title="Previous page"
              aria-label="Go to previous page"
            >
              <MdChevronLeft size={16} />
            </button>

            {isEditingPage ? (
              <input
                autoComplete="off"
                data-testid="pagination-page-input"
                ref={pageInputRef}
                type="text"
                value={pageInputValue}
                onChange={(e) => setPageInputValue(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handlePageInputSubmit();
                  if (e.key === 'Escape') setIsEditingPage(false);
                }}
                onBlur={handlePageInputSubmit}
                className="text-center font-medium outline-none text-11"
                style={{
                  backgroundColor: 'transparent',
                  border: 'none',
                  borderBottom: '1px solid var(--color-primary)',
                  borderRadius: 0,
                  color: 'var(--color-foreground)',
                  caretColor: 'var(--color-primary)',
                  width: '24px',
                  padding: '0 2px',
                  lineHeight: 'inherit'
                }}
                aria-label="Page number"
              />
            ) : (
              <button
                type="button"
                data-testid="pagination-page-input"
                className="text-11 font-medium px-1 py-0.5 rounded transition-colors border-none bg-none cursor-pointer text-foreground-tertiary hover:text-foreground-secondary hover:bg-hover"
                onClick={() => {
                  setPageInputValue(String(currentPage));
                  setIsEditingPage(true);
                }}
                title="Click to jump to a page"
              >
                <span style={{ color: 'var(--color-foreground-secondary)' }}>{currentPage}</span>
                <span className="mx-px">/</span>
                {totalPages}
              </button>
            )}

            <button
              type="button"
              data-testid="pagination-next"
              onClick={() => onPageChange(currentPage + 1)}
              disabled={currentPage === totalPages}
              className="p-0.5 rounded transition-colors disabled:opacity-25 disabled:cursor-not-allowed border-none bg-none cursor-pointer text-foreground-tertiary enabled:hover:text-foreground-secondary enabled:hover:bg-hover"
              title="Next page"
              aria-label="Go to next page"
            >
              <MdChevronRight size={16} />
            </button>
          </div>
        )}
      </div>
    );
  }
);

Pagination.displayName = 'Pagination';
