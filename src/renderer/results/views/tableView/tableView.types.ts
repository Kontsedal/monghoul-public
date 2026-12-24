import type { ElementRef, StateSetter, ValueRef } from '@renderer/platform/viewTypes';
import type { DocumentSelectionHandle } from '@renderer/results/documentSelection';
import type { ResultActions, ResultMenuTarget } from '@renderer/results/resultViewer.actions';
import type { TableConfig } from '@shared/types';

export interface CellContextData {
  type: 'cell';
  column: string;
  value: unknown;
  rowIndex: number;
  document: Record<string, unknown>;
  /** The menu's target, captured when it opened. */
  target?: ResultMenuTarget;
}

export interface RowContextData {
  type: 'row';
  rowIndex: number;
  document: Record<string, unknown>;
  /** The menu's target, captured when it opened. */
  target?: ResultMenuTarget;
}

/** A right-click on the table's empty places: the result's own menu. */
export interface BackgroundContextData {
  type: 'background';
  target?: ResultMenuTarget;
}

export type ContextData = CellContextData | RowContextData | BackgroundContextData;

type SortDirection = 'asc' | 'desc';
export interface SortState {
  column: string;
  direction: SortDirection;
}

export interface FocusedCell {
  /** Visual row position (displayIndex) */
  row: number;
  /** Column index in the ordered columns array */
  col: number;
}

export type TableSearchConfig = { mode: 'none' } | { mode: 'text'; term: string };

export type RowEntry =
  | {
      type: 'data';
      doc: Record<string, unknown>;
      originalIndex: number;
      displayIndex: number;
    }
  | { type: 'expanded'; originalIndex: number; column: string; value: unknown };

type SortedIndexedDoc = { doc: Record<string, unknown>; pageOffset: number };

export const ROW_HEIGHT = 26;
export const ROW_HEIGHT_SMALL = 24;
export const INDEX_COL_WIDTH = 40;
export const INDEX_COL_WIDTH_SMALL = 32;
export const MIN_COL_WIDTH = 60;
export const DEFAULT_COL_WIDTH = 160;
export const ID_COL_WIDTH = 220;

// Expanded-panel geometry (`estimateExpandedHeight`, and the drag that overrides it).
//
// The panel an expanded cell opens is a FIXED box with its own scrollbar, so these only have to
// be close.

/**
 * Fixed cost around the tree: the 8px drag handle (`.tv-expand-resize-handle`), the panel's 1px
 * top and bottom border, its 24px breadcrumb header plus that header's 1px rule, and the
 * content area's `p-2` — `nestedDataViewer.tsx`, `tableView.css`.
 */
export const EXPANDED_PANEL_CHROME = 8 + 2 + 25 + 16;

/** One `TreeNode` row: its `py-1` pair over the line box of `text-sm` / `text-xs`. */
export const NESTED_ROW_HEIGHT = 28;
export const NESTED_ROW_HEIGHT_SMALL = 24;

/** Children a `TreeNode` renders before it stops and offers "Show N more". */
export const TREE_NODE_INITIAL_LIMIT = 50;

/**
 * Bounds for a panel the user DRAGGED. Deliberately wider on both sides than the band
 * `estimateExpandedHeight` holds itself to, so a drag can always take a panel past the
 * automatic size in either direction.
 */
export const EXPANDED_PANEL_DRAG_MIN = 100;
export const EXPANDED_PANEL_DRAG_MAX = 800;

export interface TableViewProps {
  data: unknown;
  onValueEdit?: (path: string, value: unknown) => void;
  isEditable?: boolean;
  /** The path the edit bar writes to (`doc[3].meta.tier`): its cell carries the mark. */
  editingPath?: string | null;
  currentPage?: number;
  pageSize?: number;
  onEditDocument?: (documentIndex: number, document: Record<string, unknown>) => void;
  isSmall?: boolean;
  initialPinnedColumns?: string[];
  onPinnedColumnsChange?: (columns: string[]) => void;
  initialTableConfig?: TableConfig;
  /**
   * The hub's persist. It may RETURN the write — the close-path flush below awaits whatever comes
   * back, so a quit inside the 500ms debounce lands the config instead of losing it.
   */
  onTableConfigChange?: (config: TableConfig) => unknown;
  totalPages?: number;
  onPageChange?: (page: number) => void;
  /** Called when the focused row changes (drives preview drawer content) */
  onFocusedDocChange?: (doc: Record<string, unknown> | null, docIndex: number | null) => void;
  /** Toggle the preview drawer (Cmd/Ctrl+I) */
  onTogglePreview?: () => void;
  /** Whether the preview drawer is currently open */
  previewOpen?: boolean;
  /**
   * The result menus' actions: every menu row and the selection bar run
   * through them. Absent only where a view is drawn on its own.
   */
  resultActions?: ResultActions;
  /** The result's generation: an open menu closes when it changes. */
  resultGeneration?: string;
}

export type TableViewController = {
  // Data
  documents: Record<string, unknown>[];
  paginatedDocs: Record<string, unknown>[];
  sortedIndexedDocs: SortedIndexedDoc[];
  sortedDocs: Record<string, unknown>[];
  startIndex: number;

  // Columns
  columns: string[];
  columnWidths: Map<string, number>;
  setColumnWidths: StateSetter<Map<string, number>>;
  pinnedColumns: Set<string>;
  pinnedLeftOffsets: Map<string, number>;
  lastPinnedColumn: string | null;
  togglePinColumn: (column: string) => void;

  // Column order
  columnOrder: string[] | null;
  setColumnOrder: StateSetter<string[] | null>;

  // Sort
  sortState: SortState | null;
  handleSort: (column: string) => void;
  /** The header menu's sort rows: one direction, or `null` to end the sort. */
  setSort: (column: string, direction: 'asc' | 'desc' | null) => void;
  wasDraggingRef: ValueRef<boolean>;

  // Search
  searchInput: string;
  searchTerm: string;
  showSearch: boolean;
  searchMode: TableSearchConfig;
  handleSearchInput: (value: string) => void;
  toggleSearch: () => void;
  setSearchInput: StateSetter<string>;
  setSearchTerm: StateSetter<string>;
  setShowSearch: StateSetter<boolean>;
  searchInputRef: ElementRef<HTMLInputElement | null>;
  searchDebounceRef: ValueRef<ReturnType<typeof setTimeout> | undefined>;

  // Search matches
  dimmedOriginalIndices: Set<number> | null;
  matchingDisplayIndices: number[];
  cellMatchMap: Map<number, Set<number>>;
  cellMatchKeys: Map<number, string>;
  searchMatchCount: number;
  /** The matches on the pages before this one (`searchMatchCount` counts every page). */
  matchesBefore: number;
  currentSearchMatchIndex: number;
  findMatchCol: (displayIdx: number) => number;
  findPageWithMatchCb: (fromPage: number, direction: 'next' | 'prev') => number | null;
  navigateSearchMatch: (direction: 'next' | 'prev') => void;
  pendingSearchNavRef: ValueRef<'next' | 'prev' | null>;

  // Row entries (for virtualizer)
  rowEntries: RowEntry[];
  displayToVirtualIndex: Map<number, number>;
  displayToOriginalIndex: Map<number, number>;

  // Expanded rows
  expandedRows: Map<number, { column: string; value: unknown }>;
  setExpandedRows: StateSetter<Map<number, { column: string; value: unknown }>>;
  expandedHeights: Map<number, number>;
  setExpandedHeights: StateSetter<Map<number, number>>;
  toggleRowExpansion: (rowIndex: number, column: string, value: unknown) => void;

  // Selection. The STATE is the controller's (`documentSelection.ts`) so it survives a
  // cross-panel move, which remounts this view; the gestures and the three commands that read it
  // stay in `useDocumentSelection`.
  pageDocumentIndices: number[];
  getSelectedDocs: (selectedRows: ReadonlySet<number>) => Record<string, unknown>[];
  selection: DocumentSelectionHandle;

  // Layout
  rowHeight: number;
  idxWidth: number;
  totalRowWidth: number;
  maxDisplayIndex: number;

  // Hover popover position computation
  computePopoverPosition: (rect: DOMRect) => { top?: number; bottom?: number; left: number };

  // Props pass-through
  data: unknown;
  isEditable: boolean;
  editingPath: string | null;
  isSmall: boolean;
  currentPage: number;
  pageSize: number;
  onValueEdit: ((path: string, value: unknown) => void) | undefined;
  onEditDocument: ((documentIndex: number, document: Record<string, unknown>) => void) | undefined;
  onPinnedColumnsChange: ((columns: string[]) => void) | undefined;
  totalPages: number | undefined;
  onPageChange: ((page: number) => void) | undefined;
  onFocusedDocChange:
    | ((doc: Record<string, unknown> | null, docIndex: number | null) => void)
    | undefined;
  onTogglePreview: (() => void) | undefined;
  previewOpen: boolean;
  resultActions: ResultActions | undefined;
  /** The result's generation: an open menu closes when it changes. */
  resultGeneration: string;
};
