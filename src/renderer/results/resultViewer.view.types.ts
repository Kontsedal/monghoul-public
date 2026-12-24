import type { ExportResultDropdownApi } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import type { ResultActions } from '@renderer/results/resultViewer.actions';
import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
import type { ResultViewerStagedApply } from '@renderer/results/resultViewer.stagedApply';
import type { ResultViewerStaging } from '@renderer/results/resultViewer.staging';
import type { EditableType, EditingState } from '@renderer/results/values/documentEdit';
import type { DraftMarks } from '@renderer/results/values/mongoDraftMarks';
import type { ResultType, ViewType } from '@renderer/results/values/resultTypes';
import type { MongodbPlanHistoryApi } from '@renderer/results/views/explainView/explainView.history';
import type {
  ChartConfig,
  QueryTab,
  ResultFullscreenMode,
  TableConfig,
  TreeConfig
} from '@shared/types';
import type { MongoEditApi } from './components/edit/mongoEditLayer';

/**
 * Feature props — `QueryTab` mounts ResultViewer with these (index.tsx / bridge).
 *
 * ResultViewer's controller is OWNED by the query member as a `ctx.child`,
 * so the view ATTACHES to it by `api` rather than constructing it. The record /
 * `resultFullscreen` / `onResultFullscreenChange` reach the controller as handed-down
 * signals (not props here); only the DOM-sourced `tabFullscreenTarget` (the portal element)
 * and `isSmall` (the responsive gauge) stay React props — they are view state, not
 * controller state.
 */
export type ResultViewerProps = {
  api: ResultViewerApi;
  tabFullscreenTarget?: HTMLDivElement | null;
  isSmall?: boolean;
};

export type ResultViewerController = {
  // Core
  tab: QueryTab;
  resultType: ResultType;
  supportedViews: ViewType[];
  /** Whether to render the result header at all (master toggle on + ≥1 part visible). */
  showResultHeader: boolean;
  documentCount: number;
  totalPages: number;
  collectionName: string | undefined;
  isEditable: boolean;

  // View state
  currentView: ViewType | null;
  /**
   * The controller for whatever `currentView` is, owned by the hub's `views` collection and handed
   * to the child the view renders. `null` for the view types with no controller (`RAW`, `VISUAL`)
   * and before the view-selection effects have picked one. Deliberately untyped past `unknown`:
   * there is one member at a time and its key is `currentView`, so each child narrows to its own
   * api at the point it is rendered.
   */
  viewApi: unknown;
  /**
   * The export dropdown's controller, owned by the hub and handed through `ResultHeader` to the
   * button. `null` exactly when the button is not rendered.
   */
  exportApi: ExportResultDropdownApi | null;
  onViewChange: (view: ViewType) => void;

  // Pagination
  currentPage: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;

  // Load more
  isLoadingMore: boolean;
  onLoadMore: (limit: number) => void;
  /** The Run of a stopped auto-run's prompt. */
  onRunQuery: () => void;

  // Fullscreen
  resultFullscreen: ResultFullscreenMode | null | undefined;
  onResultFullscreenChange: ((mode: ResultFullscreenMode | null) => void) | undefined;
  isFullscreen: boolean;
  isWindowFullscreen: boolean;
  /**
   * The window is narrower than the compact breakpoint: the header and the pagination bar take
   * this in window fullscreen, where the result covers the window and the panel's width says
   * nothing. `false` out of window fullscreen.
   */
  isWindowSmall: boolean;
  tabFullscreenTarget: HTMLDivElement | null | undefined;

  // Editing
  editingState: EditingState | null;
  isSaving: boolean;
  editingEnumValues: string[] | undefined;
  onValueEdit: (path: string, value: unknown) => void;
  onEditTypeChange: (type: EditableType) => void;
  onEditValueChange: (val: unknown) => void;
  onSaveAndClose: () => void;
  onCancelEdit: () => void;
  /** MongoDB's value edit for the anchored editor's layer: the signals and the calls. */
  editLayer: MongoEditApi;
  /** The result with the staged edits over it: the table and the tree show it. */
  shownValue: unknown;
  /** The staged edits: the band over the result reads them (`mongoDraftStrip.tsx`). */
  staging: ResultViewerStaging;
  /** Review, Apply, Stop and the last apply's outcome line. */
  stagedApply: ResultViewerStagedApply;
  /** The marks of the staged edits: the table, the tree and the nested viewer draw them. */
  draftMarks: DraftMarks;
  /** The panel was dragged to a sliver with an edit open: it cancels, with a toast. */
  onEditHidden: () => void;

  // Context menu handlers
  /** The result menus' actions and the selection bar's. */
  resultActions: ResultActions;
  /** The result's generation: an open menu closes when it changes. */
  resultGeneration: string;
  /** The window's current tab is this one: its table or tree takes the `result.*` commands. */
  isCurrentTab: boolean;
  /** The tab's plan history, once an Explain view showed. */
  planHistory: MongodbPlanHistoryApi | null;
  /** Mod+E and the preview drawer's Edit (the menus run `resultActions`). */
  onEditDocument: (docIndex: number, doc: Record<string, unknown>) => void;

  // Chart
  onChartConfigSave: (config: ChartConfig) => void;

  // Table config
  onPinnedColumnsChange: (columns: string[]) => void;
  onTableConfigChange: (config: TableConfig) => unknown;

  // Tree config
  initialTreeConfig: TreeConfig | undefined;
  onTreeConfigChange: (config: TreeConfig) => unknown;

  // Preview drawer
  previewOpen: boolean;
  previewWidth: number;
  previewDoc: Record<string, unknown> | null;
  previewDocIndex: number | null;
  onTogglePreview: () => void;
  onPreviewWidthChange: (width: number) => void;
  onFocusedDocChange: (doc: Record<string, unknown> | null, docIndex: number | null) => void;

  // Default view preference
  defaultResultView: string | null;
  onSetDefaultResultView: (view: string | null) => void;

  // Execution timer
  execElapsed: string;

  // Connection data for ExplainView
  connectionName: string | undefined;

  // Platform
  needsTitleBarTopPadding: boolean;
  isSmall: boolean;
};
