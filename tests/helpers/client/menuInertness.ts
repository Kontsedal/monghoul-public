import { vi } from 'vitest';

/**
 * Opening a menu, or moving its highlight, makes no database call, no connection attempt and no
 * write. A menu is plain data (`ActionMenuRow`, or the view's `MenuItem`); the view's `Menu` keeps
 * the highlight as its own state and calls a row only on a click. `highlightEveryRow` reads every
 * field of every row the highlight can land on and calls no `onClick`. `mockCallsOf` counts the
 * calls of every `vi.fn` under a fake, by path, so a case compares counts before and after.
 */

/** A menu row as the highlight sees it: its fields, its submenu rows and the click it skips. */
interface HighlightRow {
  readonly children?: readonly HighlightRow[] | undefined;
  readonly onClick?: unknown;
}

/** Read every row of `sections` as a highlight does, submenu rows included. Answers the count. */
export function highlightEveryRow(
  sections: readonly { readonly title?: unknown; readonly items: readonly HighlightRow[] }[]
): number {
  let count = 0;
  const visit = (row: HighlightRow): void => {
    const { onClick: _onClick, children, ...fields } = row;
    for (const value of Object.values(fields)) void value;
    count += 1;
    children?.forEach(visit);
  };
  for (const section of sections) {
    void section.title;
    section.items.forEach(visit);
  }
  return count;
}

/** The call count of each `vi.fn` under `root`, by its property path. A count of 0 is left out. */
export function mockCallsOf(root: unknown): Record<string, number> {
  const counts: Record<string, number> = {};
  const seen = new Set<unknown>();
  const visit = (value: unknown, path: string): void => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
    if (seen.has(value)) return;
    seen.add(value);
    if (vi.isMockFunction(value) && value.mock.calls.length > 0) {
      counts[path] = value.mock.calls.length;
    }
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        visit(child, path ? `${path}.${key}` : key);
      }
    }
  };
  visit(root, '');
  return counts;
}
