/**
 * The window bar of a SQL read: which rows the window holds, Previous rows and Next rows, and the
 * Rows per fetch choice. It takes the place of MongoDB's Load more bar for a SQL result, and
 * MongoDB keeps Load more.
 */
import type { WindowFocusTarget } from '@renderer/features/sqlQuery/grid/providerQuery.windowFocus';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { useCallback, useRef } from 'react';

export interface ResultWindowPager {
  /** The window's first and last row, 1-based. */
  start: number;
  end: number;
  hasPrevious: boolean;
  hasNext: boolean;
  rowsPerFetch: number;
  rowsPerFetchOptions: readonly number[];
  onPrevious(): void;
  onNext(): void;
  onRowsPerFetch(limit: number): void;
  /** A read of a window is on its way: the buttons wait for it. */
  disabled?: boolean;
  /**
   * The control the user used to start the window read that just ended, once, or `null`. The
   * bar asks for it when it mounts, because the read unmounted the bar and its focused control.
   */
  takeFocus?(): WindowFocusTarget | null;
  /** The statement's rows, once counted, and when. */
  total?: string;
  countedAt?: string;
  /** Count rows: absent where the result cannot count. */
  onCount?(): void;
  counting?: boolean;
}

/**
 * "Rows 1,001 to 2,000", then " of 48,210 (counted 14:02)" once counted, else ", more
 * available" while rows follow. A count below the window's last row is old: the data
 * changed since, so the text leaves it out.
 */
export function windowText(
  pager: Pick<ResultWindowPager, 'start' | 'end' | 'hasNext' | 'total' | 'countedAt'>
): string {
  const range =
    pager.end < pager.start
      ? `No rows from row ${pager.start.toLocaleString('en-US')}`
      : `Rows ${pager.start.toLocaleString('en-US')} to ${pager.end.toLocaleString('en-US')}`;
  const total = pager.total === undefined ? Number.NaN : Number(pager.total);
  if (pager.total !== undefined && !(total < pager.end)) {
    const shown = Number.isSafeInteger(total) ? total.toLocaleString('en-US') : pager.total;
    return pager.countedAt
      ? `${range} of ${shown} (counted ${timeOf(pager.countedAt)})`
      : `${range} of ${shown}`;
  }
  return pager.hasNext ? `${range}, more available` : range;
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** The Rows per fetch choices, with the window's own size when a profile's cap is none of them. */
export const fetchOptions = (options: readonly number[], current: number): number[] =>
  [...new Set([...options, current])].sort((a, b) => a - b);

/** The text's title: the range, and why rows can move between windows. */
export const ORDER_NOTE =
  'Each window runs the statement again. Without an ORDER BY on a unique key, rows can move between windows.';

/** Count rows, then Count again once counted, so the button keeps its place. */
function countLabel(pager: ResultWindowPager, isSmall: boolean): string {
  if (pager.counting) return 'Counting…';
  if (pager.total !== undefined) return 'Count again';
  return isSmall ? 'Count' : 'Count rows';
}

/** The result area, whose own controls count as "the focus is still in the result". */
const RESULT_AREA_SELECTOR = '[data-testid="provider-result-area"]';

/**
 * Whether the focus may move back: it fell to the page body, or it is still inside the result area.
 * A user who moved it elsewhere during the read keeps it there.
 */
export function focusIsLost(from: Element): boolean {
  const active = from.ownerDocument.activeElement;
  if (!active || active === from.ownerDocument.body) return true;
  return from.closest(RESULT_AREA_SELECTOR)?.contains(active) ?? false;
}

/** The control to focus: the one the user used, or the other button when that one is now off. */
function focusSelector(wanted: WindowFocusTarget, pager: ResultWindowPager): string {
  if (wanted === 'rowsPerFetch') return '[role="combobox"]';
  const other = wanted === 'next' ? 'previous' : 'next';
  const off = wanted === 'next' ? !pager.hasNext : !pager.hasPrevious;
  return `[data-testid="result-window-${off ? other : wanted}"]`;
}

export function ResultWindowBar({
  pager,
  isSmall
}: {
  pager: ResultWindowPager;
  isSmall: boolean;
}) {
  const pagerRef = useRef(pager);
  pagerRef.current = pager;
  // A stable callback ref runs once, when the bar mounts again after a window read.
  const restoreFocus = useCallback((bar: HTMLDivElement | null) => {
    const take = pagerRef.current.takeFocus;
    const wanted = bar && take ? take() : null;
    if (!bar || !wanted || !focusIsLost(bar)) return;
    const control = bar.querySelector<HTMLElement>(focusSelector(wanted, pagerRef.current));
    if (control && !control.hasAttribute('disabled')) control.focus();
  }, []);
  return (
    <div
      ref={restoreFocus}
      data-testid="result-window-bar"
      className={`flex flex-wrap items-center gap-2 border-t ${isSmall ? 'px-2 py-1' : 'px-3 py-1.5'}`}
      style={{ borderColor: 'var(--color-border)', backgroundColor: 'var(--color-background)' }}
    >
      <span
        className="text-10 truncate min-w-0"
        style={{ color: 'var(--color-foreground-secondary)' }}
        title={`${windowText(pager)}. ${ORDER_NOTE}`}
        data-testid="result-window-text"
      >
        {windowText(pager)}
      </span>
      <div className="flex flex-wrap items-center gap-1 min-w-0">
        <Button
          variant="secondary"
          size="xs"
          onClick={pager.onPrevious}
          disabled={!pager.hasPrevious || pager.disabled}
          title="Previous rows"
          data-testid="result-window-previous"
        >
          {isSmall ? 'Previous' : 'Previous rows'}
        </Button>
        <Button
          variant="secondary"
          size="xs"
          onClick={pager.onNext}
          disabled={!pager.hasNext || pager.disabled}
          title="Next rows"
          data-testid="result-window-next"
        >
          {isSmall ? 'Next' : 'Next rows'}
        </Button>
        {pager.onCount && (
          <Button
            variant="secondary"
            size="xs"
            onClick={pager.onCount}
            disabled={pager.counting || pager.disabled}
            title="Counts every row of the statement, which reads all of it."
            data-testid="result-window-count"
          >
            {countLabel(pager, isSmall)}
          </Button>
        )}
        <Select
          selectSize="xs"
          aria-label="Rows per fetch"
          value={String(pager.rowsPerFetch)}
          onChange={(value) => pager.onRowsPerFetch(Number(value))}
          disabled={pager.disabled}
          options={fetchOptions(pager.rowsPerFetchOptions, pager.rowsPerFetch).map((limit) => ({
            value: String(limit),
            label: `${limit.toLocaleString('en-US')} ${isSmall ? 'per fetch' : 'rows per fetch'}`
          }))}
        />
      </div>
    </div>
  );
}
