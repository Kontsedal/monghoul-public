/**
 * The table's columns: their names over the pages seen so far, the user's order, pins and widths,
 * and the pinned columns' offsets. The controller persists what the user set.
 */
import { computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { Updater } from '@renderer/platform/viewTypes';
import type { TableConfig } from '@shared/types';
import { arraysEqual, mapsEqual, mergeColumnOrder } from '../tableView.helpers';
import { applyUpdater } from '../tableView.search';
import { DEFAULT_COL_WIDTH, ID_COL_WIDTH } from '../tableView.types';

interface TableColumnsInputs {
  /** The construction props, read once. */
  seed: { data: unknown; initialPinnedColumns?: string[]; initialTableConfig?: TableConfig };
  data: ReadSignal<unknown>;
  paginatedDocs: ReadSignal<Record<string, unknown>[]>;
  /** The index column's width, where the pinned columns start. */
  idxWidth: ReadSignal<number>;
  onPinnedColumnsChangeCmd: ReadSignal<((columns: string[]) => void) | undefined>;
}

export function createTableColumns(inputs: TableColumnsInputs) {
  const { seed, data, paginatedDocs, idxWidth, onPinnedColumnsChangeCmd } = inputs;

  const columnWidthsOverride = signal<Map<string, number>>(
    seed.initialTableConfig?.columnWidths
      ? new Map(Object.entries(seed.initialTableConfig.columnWidths))
      : new Map()
  );

  const pinnedColumns = signal<Set<string>>(
    new Set(seed.initialTableConfig?.pinnedColumns ?? seed.initialPinnedColumns)
  );

  const userColumnOrder = signal<string[] | null>(seed.initialTableConfig?.columnOrder ?? null);

  let columnCache = new Set<string>();
  let cacheDataKey: unknown = seed.data;
  const rawColumns = computed<string[]>(() => {
    const d = data.value;
    const pDocs = paginatedDocs.value;
    if (d !== cacheDataKey) {
      cacheDataKey = d;
      columnCache = new Set<string>();
    }
    for (const doc of pDocs) {
      for (const key of Object.keys(doc)) columnCache.add(key);
    }
    return Array.from(columnCache).sort((a, b) => {
      if (a === '_id') return -1;
      if (b === '_id') return 1;
      return a.localeCompare(b);
    });
  });

  // The drag reorder's override over `rawColumns`. Both column computeds return the cached value
  // when the content is equal: `rawColumns` is a new array on every page, and the persist tracks
  // them.
  let cachedOrder: string[] | null = null;
  const columnOrder = computed<string[] | null>(() => {
    const merged = mergeColumnOrder(userColumnOrder.value, rawColumns.value);
    if (cachedOrder !== null && arraysEqual(cachedOrder, merged)) return cachedOrder;
    cachedOrder = merged;
    return merged;
  });

  const columns = computed<string[]>(() => {
    // Track `rawColumns` unconditionally so this computed RE-RUNS on every page turn. What it
    // RETURNS is stable either way: with NO pins it returns the stable `columnOrder` ref
    // (Object.is-equal → no propagation); WITH pins it re-mints a fresh
    // `[...pinned, ...unpinned]` each turn, which churns the view's scroll-shadow effect,
    // keyed on `columns` identity. `columnOrder` still determines the order.
    const raw = rawColumns.value;
    const ordered = columnOrder.value ?? raw;
    const pinned = pinnedColumns.value;
    if (pinned.size === 0) return ordered;
    const p = ordered.filter((c) => pinned.has(c));
    const u = ordered.filter((c) => !pinned.has(c));
    return [...p, ...u];
  });

  // The `_id` default (220) must be in the map: the view's own fallback is 160 for every column.
  let cachedWidths: Map<string, number> | null = null;
  const columnWidths = computed<Map<string, number>>(() => {
    const cols = columns.value;
    const ov = columnWidthsOverride.value;
    const next = new Map<string, number>();
    for (const col of cols) {
      next.set(col, ov.get(col) ?? (col === '_id' ? ID_COL_WIDTH : DEFAULT_COL_WIDTH));
    }
    if (cachedWidths !== null && mapsEqual(cachedWidths, next)) return cachedWidths;
    cachedWidths = next;
    return next;
  });

  const pinnedOffsetsInfo = computed(() => {
    const offsets = new Map<string, number>();
    const pinned = pinnedColumns.value;
    if (pinned.size === 0) return { offsets, last: null as string | null };
    let left = idxWidth.value;
    let last: string | null = null;
    for (const col of columns.value) {
      if (!pinned.has(col)) break;
      offsets.set(col, left);
      left += columnWidths.value.get(col) ?? (col === '_id' ? ID_COL_WIDTH : DEFAULT_COL_WIDTH);
      last = col;
    }
    return { offsets, last };
  });
  const pinnedLeftOffsets = computed(() => pinnedOffsetsInfo.value.offsets);
  const lastPinnedColumn = computed(() => pinnedOffsetsInfo.value.last);

  const totalRowWidth = computed<number>(() => {
    let w = idxWidth.value;
    const widths = columnWidths.value;
    for (const col of columns.value) {
      w += widths.get(col) ?? DEFAULT_COL_WIDTH;
    }
    return w;
  });

  const togglePinColumn = (column: string): void => {
    const next = new Set(pinnedColumns.peek());
    if (next.has(column)) next.delete(column);
    else next.add(column);
    onPinnedColumnsChangeCmd.peek()?.(Array.from(next));
    pinnedColumns.set(next);
  };

  // React-`setState`-shaped members the view drives.
  const setColumnWidths = (updater: Updater<Map<string, number>>): void => {
    // The view's updaters return a full map (new Map(prev) + one changed entry), so the
    // override becomes the full width map — override-over-default then no-ops the defaults.
    const next = applyUpdater(updater, columnWidths.peek());
    columnWidthsOverride.set(next);
  };
  const setColumnOrder = (updater: Updater<string[] | null>): void => {
    const next = applyUpdater(updater, columnOrder.peek());
    userColumnOrder.set(next);
  };

  return {
    columns,
    columnOrder,
    columnWidths,
    pinnedColumns,
    pinnedLeftOffsets,
    lastPinnedColumn,
    totalRowWidth,
    togglePinColumn,
    setColumnWidths,
    setColumnOrder
  };
}
