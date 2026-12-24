/**
 * The TableView's pure helpers: value formatting, sort keys, expanded-panel height estimates,
 * popover geometry, the column-order merge, and the two content-equality guards the memoized
 * computeds use. No signals or `ctx`; most consumers are outside the controller
 * (`tableView.view.tsx`, `virtualRow.tsx`, `tableHighlight.tsx`, `tableView.bridge.ts`).
 * `tableView.controller.ts` re-exports them all, so old import paths still resolve.
 */

import {
  isExpandable as isExpandableValue,
  isExtendedJSONType
} from '@renderer/results/values/extendedJSONValues';
import {
  EXPANDED_PANEL_CHROME,
  NESTED_ROW_HEIGHT,
  NESTED_ROW_HEIGHT_SMALL,
  TREE_NODE_INITIAL_LIMIT
} from '@renderer/results/views/tableView/tableView.types';

export const isComplexValue = isExpandableValue;

/** Extract a sortable primitive from a value (handles Extended JSON) */
export const getSortValue = (value: unknown): string | number | boolean | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value as Record<string, unknown>)) {
      const obj = value as Record<string, unknown>;
      const key = Object.keys(obj)[0]!;
      const val = obj[key];
      if (
        key === '$numberLong' ||
        key === '$numberDecimal' ||
        key === '$numberInt' ||
        key === '$numberDouble'
      ) {
        return Number(val);
      }
      if (key === '$date') {
        if (typeof val === 'string') return val;
        if (val && typeof val === 'object' && '$numberLong' in val) {
          return Number((val as { $numberLong: string }).$numberLong);
        }
      }
      return String(val ?? '');
    }
  }
  return null;
};

/**
 * The band an ESTIMATED panel is held to, measured against the grid's own viewport.
 *
 * A fixed cap would be wrong both ways: in a short split panel it would cover the whole
 * grid, including the row the panel was opened from, and in a tall window it would put an inner
 * scrollbar on a document that has room to be shown whole. The band nests inside
 * `EXPANDED_PANEL_DRAG_*`, so a drag can always go past the automatic size either way.
 */
const PANEL_VIEWPORT_SHARE = 0.6;
const PANEL_MAX_FLOOR = 160;
const PANEL_MAX_CEILING = 720;
/** Cap before the grid has been measured. No panel can open that early — this is the floor. */
const PANEL_UNMEASURED_MAX = 480;
/** Under this a panel is a header, a drag handle and not much else. */
const PANEL_MIN = 120;

const expandedPanelBounds = (viewportHeight: number): { min: number; max: number } => {
  const share = Math.round(viewportHeight * PANEL_VIEWPORT_SHARE);
  const max =
    viewportHeight > 0
      ? Math.min(Math.max(share, PANEL_MAX_FLOOR), PANEL_MAX_CEILING)
      : PANEL_UNMEASURED_MAX;
  // `min` yields to `max` so a grid too short for the floor still gets a panel that fits it.
  return { min: Math.min(PANEL_MIN, max), max };
};

/**
 * Rows `TreeNode` will actually render for `value`: one for the node itself and, because it
 * default-expands `level <= 1`, one for each child and grandchild — stopping after
 * `TREE_NODE_INITIAL_LIMIT` children and charging one more for the "Show N more" row when it
 * does. Mirrors `nestedDataViewer.tsx` rather than approximating it.
 */
const countTreeRows = (value: unknown, level: number): number => {
  if (level > 1 || !isComplexValue(value)) return 1;
  const entries: unknown[] = Array.isArray(value)
    ? value
    : Object.values(value as Record<string, unknown>);
  const shown = Math.min(entries.length, TREE_NODE_INITIAL_LIMIT);
  let rows = 1;
  for (let i = 0; i < shown; i++) rows += countTreeRows(entries[i], level + 1);
  return entries.length > shown ? rows + 1 : rows;
};

/**
 * Estimate the height of the inline panel an expanded cell opens.
 *
 * It stays an estimate — the panel is a fixed box with its own scrollbar, and a long string
 * value that wraps still costs more than the one row it is charged here. It does not
 * guess at three things it can know: the rows come from the traversal the renderer
 * performs, the row height follows the density the panel is drawn at, and the cap follows the
 * grid instead of a constant.
 */
export const estimateExpandedHeight = (
  value: unknown,
  opts: { isSmall?: boolean; viewportHeight?: number } = {}
): number => {
  const rowHeight = opts.isSmall ? NESTED_ROW_HEIGHT_SMALL : NESTED_ROW_HEIGHT;
  const { min, max } = expandedPanelBounds(opts.viewportHeight ?? 0);
  return Math.max(min, Math.min(max, EXPANDED_PANEL_CHROME + countTreeRows(value, 0) * rowHeight));
};

/** Get plain-text of a cell value for width measurement */
export const getCellDisplayText = (value: unknown): string => {
  if (value === null) return 'null';
  if (value === undefined) return '—';
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (isExtendedJSONType(value as Record<string, unknown>)) {
      const key = Object.keys(value as Record<string, unknown>)[0]!;
      const val = (value as Record<string, unknown>)[key];
      if (key === '$oid') return `"${String(val)}"`;
      if (key === '$date') {
        if (typeof val === 'string') return val;
        if (val && typeof val === 'object' && '$numberLong' in val) {
          return new Date(Number((val as { $numberLong: string }).$numberLong)).toISOString();
        }
        return String(val);
      }
      return String(val ?? '');
    }
    return `Object{${Object.keys(value).length}}`;
  }
  if (Array.isArray(value)) return `Array[${value.length}]`;
  if (typeof value === 'string') return `"${value}"`;
  return String(value);
};

/**
 * Hover-popover position — pure geometry over `window` dims, so it is a module-level function
 * rather than a controller value: it keeps `window` out of the reactive controller and stays
 * trivially testable. The bridge hands it into the object.
 */
export function computePopoverPosition(rect: DOMRect): {
  top?: number;
  bottom?: number;
  left: number;
} {
  const gap = 4;
  const maxW = 520;
  const maxH = 360;
  let left = rect.left;
  if (left + maxW > window.innerWidth) left = window.innerWidth - maxW - 8;
  const clampedLeft = Math.max(8, left);

  // One condition picks the anchor. Flipping to a `bottom` anchor puts the panel's lower edge `gap`
  // above the cell.
  if (rect.bottom + gap + maxH > window.innerHeight) {
    return { top: undefined, bottom: window.innerHeight - rect.top + gap, left: clampedLeft };
  }
  return { top: Math.max(8, rect.bottom + gap), left: clampedLeft };
}

/**
 * Keep the user's still-present columns in their order, and append newly seen ones. Pure, so no
 * sync
 * effect is needed. A `null` user order gives the raw columns verbatim.
 */
export function mergeColumnOrder(userOrder: string[] | null, rawColumns: string[]): string[] {
  if (!userOrder) return rawColumns;
  const rawSet = new Set(rawColumns);
  const kept = userOrder.filter((c) => rawSet.has(c));
  const keptSet = new Set(kept);
  const added = rawColumns.filter((c) => !keptSet.has(c));
  return [...kept, ...added];
}

/** Content-equality guards for the stability-memoized computeds. */
export function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function mapsEqual(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}
