import type { DocumentSelectionHandle } from '@renderer/results/documentSelection';
import type { ResultActions, ResultMenuTarget } from '@renderer/results/resultViewer.actions';
export interface FlatRow {
  id: string;
  kind: 'document-header' | 'field';
  level: number;
  keyName: string | number;
  value: unknown;
  path: string;
  expandable: boolean;
  expanded: boolean;
  documentIndex: number;
  document: Record<string, unknown>;
  highlighted: boolean;
  dimmed: boolean;
}

// Data payload for the tree's field/document context menu — built in the view,
// consumed by TreeRow's onContextMenu prop and the view's menu-section builder.
export interface FieldContextData {
  type: 'field';
  keyName: string | number;
  value: unknown;
  path: string;
  documentIndex: number;
  document: Record<string, unknown>;
  /** The menu's target, captured when it opened. */
  target?: ResultMenuTarget;
}

export interface DocumentContextData {
  type: 'document';
  documentIndex: number;
  document: Record<string, unknown>;
  /** The menu's target, captured when it opened. */
  target?: ResultMenuTarget;
}

export type ContextData = FieldContextData | DocumentContextData;

export type SearchConfig = { mode: 'none' } | { mode: 'text'; term: string };

export type TreeViewController = {
  // Data
  flatRows: FlatRow[];
  startIndex: number;

  // Selection. The STATE is the controller's (`documentSelection.ts`) so it survives a
  // cross-panel move, which remounts this view; the gestures and the three commands that read it
  // stay in `useDocumentSelection`.
  pageDocumentIndices: number[];
  getSelectedDocs: (selected: ReadonlySet<number>) => Record<string, unknown>[];
  selection: DocumentSelectionHandle;

  // Expand/collapse
  expandedPaths: Set<string>;
  onToggle: (path: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;

  // Search
  searchInput: string;
  onSearchInput: (value: string) => void;
  onFlushSearch: () => void;
  showSearch: boolean;
  onToggleSearch: () => void;
  searchMode: SearchConfig;
  highlightTerm: string;
  matchingFieldIndices: number[];
  matchCount: number;
  /** The matching documents on the other pages; null while the search index builds. */
  otherPageMatches: number | null;

  // Sticky headers
  stickyHeaders: boolean;
  onToggleStickyHeaders: () => void;

  // Key column width
  keyColWidth: number;
  onKeyColWidthChange: (width: number) => void;

  // Page navigation for search
  findPageWithMatchCb: (fromPage: number, direction: 'next' | 'prev') => number | null;

  // Props pass-through
  data: unknown;
  currentPage: number;
  pageSize: number;
  totalPages: number | undefined;
  onPageChange: ((page: number) => void) | undefined;
  onValueEdit: ((path: string, value: unknown) => void) | undefined;
  isEditable: boolean;
  editingPath: string | null;
  onEditDocument: ((docIndex: number, doc: Record<string, unknown>) => void) | undefined;
  onFocusedDocChange:
    | ((doc: Record<string, unknown> | null, docIndex: number | null) => void)
    | undefined;
  onTogglePreview: (() => void) | undefined;
  previewOpen: boolean;
  resultActions: ResultActions | undefined;
  /** The result's generation: an open menu closes when it changes. */
  resultGeneration: string;
};
