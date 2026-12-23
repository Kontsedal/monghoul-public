/**
 * The pure half of the "All tabs" menu: which rows a search keeps, and where the arrow keys go.
 */

/** At this many tabs the menu gets a search field. Below it, the whole list fits at a glance. */
export const TAB_SEARCH_THRESHOLD = 7;

/** What a search reads of a row. */
export interface SwitcherRow {
  id: string;
  title: string;
  /** The connection's name, when the tab has one. */
  detail?: string;
  disabled?: boolean;
}

/**
 * The rows a search keeps, in strip order. Every word of the query has to appear in the title or
 * in the connection name, in any case, so "prod orders" finds "orders · find" on Production.
 */
export function filterRows<T extends SwitcherRow>(rows: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((row) => {
    const haystack = `${row.title}\n${row.detail ?? ''}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/**
 * The next row the keyboard can land on, from `from` by `step`, wrapping at both ends. A disabled
 * row is passed over. `-1` when no row can take it.
 */
export function stepHighlight(
  rows: readonly { disabled?: boolean }[],
  from: number,
  step: 1 | -1
): number {
  const count = rows.length;
  for (let i = 1; i <= count; i += 1) {
    const index = (((from + step * i) % count) + count) % count;
    if (!rows[index]?.disabled) return index;
  }
  return -1;
}

/** The first or the last row the keyboard can land on. `-1` when there is none. */
export function edgeHighlight(
  rows: readonly { disabled?: boolean }[],
  edge: 'first' | 'last'
): number {
  return edge === 'first' ? stepHighlight(rows, -1, 1) : stepHighlight(rows, rows.length, -1);
}
