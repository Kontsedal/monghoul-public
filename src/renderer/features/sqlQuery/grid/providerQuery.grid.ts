/**
 * The SQL result grid: loaded rows sorted, searched and paged locally, widths, the view, reruns and
 * the value inspector. Rules are in `providerGrid.ts`. Widths save by the result's column
 * signature.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { createDocumentSelection } from '@renderer/results/documentSelection';
import {
  dateDisplayParts,
  formatCalendarText,
  getCurrentDateDisplayFormat,
  subscribeDateDisplayFormat
} from '@renderer/utils/dateDisplayText';
import { sqlColumnLookOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { PROVIDER_TAB_PAGE_SIZE, type ProviderResultView } from '@shared/providers/providerTab';
import {
  columnSignatureKey,
  type SqlColumn,
  type TabularPayload,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import type { ResultFullscreenMode } from '@shared/types';
import { createJsonExpansion } from '../json/providerQuery.expansion';
import { createGridColumns } from './columns/providerQuery.gridColumns';
import { createGridFindBar, createGridMatches } from './find/providerQuery.gridFind';
import { type DrawnTextOf, type GridSort, headerLabels, sortedRowIndexes } from './providerGrid';
import { createProviderLayout } from './providerQuery.layout';
import type { GridWindowInputs } from './window/providerQuery.gridWindow';
import { createGridWindow } from './window/providerQuery.gridWindow';

export { MIN_COLUMN_WIDTH, WIDTH_SAVE_DEBOUNCE_MS } from './columns/providerQuery.gridColumns';
export { SEARCH_DEBOUNCE_MS } from './find/providerQuery.gridFind';
export { storedPlaceOf } from './window/providerQuery.gridWindow';

/** The warning of a cell the user tried to edit that cannot be edited. */
export const NOT_EDITABLE_TITLE = 'This value cannot be edited';
/** The reason when the result has no editor at all (a write's result, a plan). */
export const RESULT_CANNOT_BE_EDITED_TEXT = 'This result cannot be edited.';

/** The selection: whole rows by loaded row index (MongoDB's). */
export type GridSelection = { kind: 'rows'; rows: ReadonlySet<number> };

export interface GridInputs extends GridWindowInputs {
  /** A table that is not the result's, such as a Redis value, with its key. */
  tabular?: {
    payload: ReadSignal<TabularPayload | null>;
    resultKey: ReadSignal<string | null>;
  };
}

export function createProviderGrid(ctx: Ctx, inputs: GridInputs) {
  const { tabId, record, result } = inputs;
  const payload = inputs.tabular?.payload ?? computed(() => tabularOf(result.value) ?? null);
  const resultKey = inputs.tabular?.resultKey ?? computed(() => result.value?.operationId ?? null);

  const columns = computed<readonly SqlColumn[]>(() => payload.value?.columns ?? []);
  const rows = computed(() => payload.value?.rows ?? []);
  const signatureKey = computed(() =>
    columns.value.length > 0 ? columnSignatureKey(columns.value) : null
  );

  // Cells of date columns draw in the display format, so Find matches that text.
  const dateFormat = signal(getCurrentDateDisplayFormat());
  ctx.onDispose(subscribeDateDisplayFormat(() => dateFormat.set(getCurrentDateDisplayFormat())));
  const drawnOf = computed(() => {
    dateFormat.value;
    const providerId = result.value?.providerId ?? record.value?.providerId;
    const drawn = columns.value.map((column): DrawnTextOf | null => {
      const { instant } = sqlColumnLookOf(providerId, column);
      if (instant) {
        return (text) => {
          const at = instant(text);
          return at ? dateDisplayParts(at).main : null;
        };
      }
      return column.category === 'date' || column.category === 'timestamp'
        ? formatCalendarText
        : null;
    });
    return (ordinal: number) => drawn[ordinal] ?? null;
  });

  const sort = signal<GridSort | null>(null);
  const { search, clearSearch, ...findBar } = createGridFindBar(ctx);
  const page = signal(1);
  /** The selected rows; the row gestures (`useRowSelectionGestures`) drive it too. */
  const rowSelection = createDocumentSelection();
  const selection = computed<GridSelection | null>(() =>
    rowSelection.selected.value.size > 0
      ? { kind: 'rows', rows: rowSelection.selected.value }
      : null
  );

  // A new result starts on its first page; a sort of a column it does not have ends.
  let shownOperation: string | null = null;
  let shownSignature: string | null = null;
  ctx.effect(() => {
    const operationId = resultKey.value;
    const key = signatureKey.value;
    if (operationId === shownOperation) return;
    shownOperation = operationId;
    page.set(1);
    // A selection cannot cross results.
    rowSelection.clear();
    if (key !== shownSignature) sort.set(null);
    shownSignature = key;
  });

  // A grid with no tab record (a Redis value or console) keeps its page size in this window.
  const pageSizeLocal = signal<number | null>(null);
  const pageSize = computed(
    () => record.value?.table.pageSize ?? pageSizeLocal.value ?? PROVIDER_TAB_PAGE_SIZE
  );
  const ordered = computed(() => sortedRowIndexes(rows.value, columns.value, sort.value));
  const pageCount = computed(() => Math.max(1, Math.ceil(ordered.value.length / pageSize.value)));
  const currentPage = computed(() => Math.min(page.value, pageCount.value));
  /** The page's first place in the shown order. */
  const startIndex = computed(() => (currentPage.value - 1) * pageSize.value);
  const pageIndexes = computed(() =>
    ordered.value.slice(startIndex.value, startIndex.value + pageSize.value)
  );
  const { displayColumns, saveView, tableWith, ...columnActions } = createGridColumns(ctx, {
    tabId,
    record,
    columns,
    rows,
    signatureKey
  });
  const matches = createGridMatches({
    search,
    rows,
    ordered,
    displayColumns,
    drawnOf,
    pages: { pageSize, pageCount, startIndex, pageIndexes }
  });

  const gridWindow = createGridWindow(ctx, inputs, {
    endSort: () => sort.set(null),
    saveResultLimit: (limit) => void saveView({ resultLimit: limit })
  });
  const { rowOffset } = gridWindow;

  // Fullscreen: this window's choice at once, the stored one otherwise.
  const fullscreenLocal = signal<ResultFullscreenMode | null | undefined>(undefined);
  const fullscreen = computed<ResultFullscreenMode | null>(() =>
    fullscreenLocal.value !== undefined
      ? fullscreenLocal.value
      : (record.value?.resultFullscreen ?? null)
  );
  // A change of the stored state answers from here on: this window's own save coming back, or
  // another window's later choice.
  let lastStored = record.peek()?.resultFullscreen ?? null;
  ctx.effect(() => {
    const stored = record.value?.resultFullscreen ?? null;
    if (stored === lastStored) return;
    lastStored = stored;
    fullscreenLocal.set(undefined);
  });
  function setFullscreen(mode: ResultFullscreenMode | null): void {
    if (fullscreen.peek() === mode) return;
    fullscreenLocal.set(mode);
    // A grid with no tab record (a Redis value or console) keeps it in this window.
    if (record.peek() !== undefined) void saveView({ resultFullscreen: mode });
  }

  const selectionCount = rowSelection.count;
  /** The open JSON cells. */
  const expansion = createJsonExpansion(ctx, { columns, rows, pageIndexes });
  /** The dragged editor height and the preview drawer, kept with the tab. */
  const layout = createProviderLayout(ctx, { tabId, record });

  return {
    expansion,
    layout,
    /** The table the grid draws: the result's rows, or the payload it was given. */
    payload,
    columns,
    displayColumns,
    selection,
    /** The selection state the row gestures drive (`useRowSelectionGestures`). */
    rowSelection,
    selectionCount,
    headers: computed(() => headerLabels(columns.value)),
    rows,
    sort,
    search,
    clearSearch,
    ...findBar,
    page: currentPage,
    pageCount,
    pageSize,
    /** Every loaded row index in the sort's order: the shown order across the pages. */
    ordered,
    /** The page's first place in the shown order. */
    startIndex,
    /** The row indexes of the page, in the sort's order. */
    pageIndexes,
    ...matches,
    ...columnActions,
    ...gridWindow,
    fullscreen,
    setFullscreen,
    /** Escape leaves window fullscreen, unless a text field takes it (as on a query tab). */
    exitWindowFullscreen(isInputFocused: boolean): void {
      if (fullscreen.peek() !== 'window' || isInputFocused) return;
      setFullscreen(null);
    },

    /** Select a row; Shift extends in the shown order, `toggle` (Ctrl or Cmd) adds or removes. */
    selectRow(rowIndex: number, options: { shift?: boolean; toggle?: boolean } = {}): void {
      const place = ordered.peek().indexOf(rowIndex);
      const anchor = rowSelection.anchor.peek();
      if (options.shift && anchor !== null && place >= 0) {
        const [a, b] = anchor <= place ? [anchor, place] : [place, anchor];
        rowSelection.addRange(ordered.peek().slice(a, b + 1));
        return;
      }
      if (options.toggle) rowSelection.toggle(rowIndex);
      else rowSelection.replace([rowIndex]);
      rowSelection.setAnchor(place >= 0 ? place : null);
    },
    clearSelection(): void {
      rowSelection.clear();
    },
    isSelected(rowIndex: number): boolean {
      return rowSelection.selected.peek().has(rowIndex);
    },
    /** The selection as a copy part: its rows in the sort's order. */
    selectionPart(): { rows: number[] } | null {
      const selected = rowSelection.selected.peek();
      if (selected.size === 0) return null;
      return { rows: ordered.peek().filter((index) => selected.has(index)) };
    },
    setSort(columnId: string, direction: 'asc' | 'desc' | null): void {
      sort.set(direction === null ? null : { columnId, direction });
      page.set(1);
      // A sort puts other rows in the selected places: the selection and the search go, as on a
      // query tab.
      rowSelection.clear();
      clearSearch();
    },
    /** None, ascending, descending, then none again. */
    toggleSort(columnId: string): void {
      const current = sort.peek();
      if (current?.columnId !== columnId) sort.set({ columnId, direction: 'asc' });
      else if (current.direction === 'asc') sort.set({ columnId, direction: 'desc' });
      else sort.set(null);
      page.set(1);
      rowSelection.clear();
      clearSearch();
    },
    /** Clears selection and search, except a find-bar move. */
    setPage(next: number, options: { searchNav?: boolean } = {}): void {
      const target = Math.max(1, Math.min(next, pageCount.peek()));
      if (target === currentPage.peek()) return;
      rowSelection.clear();
      if (!options.searchNav) clearSearch();
      page.set(target);
    },
    setPageSize(size: number): void {
      const table = tableWith({ pageSize: size });
      page.set(1);
      rowSelection.clear();
      clearSearch();
      if (table) void saveView({ table });
      else if (record.peek() === undefined) pageSizeLocal.set(size);
    },
    setView(view: ProviderResultView): void {
      if (record.peek()?.view === view) return;
      void saveView({ view });
    },
    /** A non-editable cell: the reason as a warning. */
    warnNotEditable(reason: string): void {
      ctx.deps.toast.warning(NOT_EDITABLE_TITLE, { detail: reason });
    },
    inspect(rowIndex: number, columnId: string): void {
      const ordinal = columns.peek().findIndex((column) => column.id === columnId);
      const row = rows.peek()[rowIndex];
      if (ordinal < 0 || !row) return;
      // The header's `#n` of a name the result repeats.
      const repeated = headerLabels(columns.peek())[ordinal]?.ordinal ?? null;
      ctx.deps.modals.openRegistry('postgresql-value-inspector', {
        column: columns.peek()[ordinal]!,
        cell: row[ordinal] ?? null,
        // The number the grid shows: the row's place in the shown order, counted from
        // the window's first row.
        rowNumber: rowOffset.peek() + ordered.peek().indexOf(rowIndex) + 1,
        ...(repeated !== null ? { ordinal: repeated } : {})
      });
    }
  };
}

export type ProviderGrid = ReturnType<typeof createProviderGrid>;
