/** The view contract, stated explicitly, group for group as the view reads it. */
import type { MCPActivityDetail, MCPActivityListRow } from '@renderer/data/queries/mcp';
import type {
  ActivityDetail,
  ActivityRow,
  ActivityState,
  ResponseStorageConfig
} from '@renderer/data/queries/operationLogs';
import type { ChoiceOption, ElementRef } from '@renderer/platform/viewTypes';
import type { Timeline } from './detail/logsModal.steps';
import type { LogViewId } from './filters/logsModal.views';
import type { LogListEntry } from './list/logsModal.nesting';
import type { DetailActions, DisplayState } from './logsModal.helpers';

export type {
  ActivityDetail,
  ActivityRow,
  ActivityState,
  DisplayState,
  LogListEntry,
  MCPActivityDetail,
  MCPActivityListRow
};

/** The Source filter's value: an `origin` the sidecar understands, or "don't filter". */
export type LogsSourceFilter = 'all' | 'user' | 'mcp' | 'system';

/** One view button: its ID, its words, and the Failed connections number. */

export interface LogsFilters {
  /** What the Type and Status filters amount to: the empty list's words read it. */
  viewId: LogViewId;
  /**
   * The Error rows of the list's own filter, above zero, while Status is not set, or `null`. The
   * count line offers them as "N failed", and the link sets Status Error.
   */
  failed: { count: number; show: () => void } | null;
  /**
   * The connection and catalog rows, or `null` while a Type or a run filter decides the
   * categories. `shown` is the switch; `hiddenCount` is how many rows it would add, 0 when it is
   * on or unknown.
   */
  minorWork: { shown: boolean; hiddenCount: number; setShown: (show: boolean) => void } | null;
  /** A connection row names no collection, so the connection views hide it unless it is set. */
  showCollectionFilter: boolean;
  /** With AI history, with Automatic rows, or with a value set. */
  showSourceFilter: boolean;
  /** The attempts-of-one-run filter: the run's summary, or `null` when it is off. */
  parentFilter: { label: string } | null;
  clearParentFilter: () => void;
  /** `category.action`, a category, or `all`. */
  operationTypeFilter: string;
  statusFilter: DisplayState | 'all';
  connectionFilter: string;
  timeRangeFilter: string;
  collectionFilter: string;
  searchInput: string;
  setSearchInput: (value: string) => void;
  handleOperationTypeChange: (value: string) => void;
  handleStatusChange: (value: string) => void;
  handleConnectionChange: (value: string) => void;
  handleTimeRangeChange: (value: string) => void;
  handleCollectionChange: (value: string) => void;
  sourceFilter: LogsSourceFilter;
  handleSourceChange: (value: string) => void;
  /** The database type, or `all`. */
  providerFilter: string;
  handleProviderChange: (value: string) => void;
  /** The filter shows when the logs hold more than one database type, or one is picked. */
  showProviderFilter: boolean;
  resetFilters: () => void;
  hasActiveFilters: boolean;
  activeFilterCount: number;
  /** The debounced, trimmed search — what the row highlighter matches on. */
  searchHighlight: string;
}

export interface LogsOptions {
  connectionOptions: ChoiceOption[];
  collectionOptions: ChoiceOption[];
  operationTypeOptions: ChoiceOption[];
  statusOptions: ChoiceOption[];
  timeRangeOptions: ChoiceOption[];
  sourceOptions: ChoiceOption[];
  providerOptions: ChoiceOption[];
  retentionOptions: ChoiceOption[];
  responseModeOptions: ChoiceOption[];
  responseMaxSizeOptions: ChoiceOption[];
}

export interface LogsList {
  /** The page's root rows (or every row of a flat list). */
  logs: ActivityRow[] | undefined;
  /** What the list draws: the rows, and under an open root its children. */
  entries: LogListEntry[];
  /** A change came while the list holds: the user reads down the first page, or a later one. */
  newActivity: boolean;
  /** Back to the live top of the first page. */
  showNewActivity: () => void;
  /** Whether the list nests children under their root: not in a flat list. */
  nested: boolean;
  /** Open or close a root's children. */
  toggleExpanded: (operationId: string) => void;
  /** "Show all N attempts": list one run's children with paging. */
  showAttemptsOf: (row: ActivityRow) => void;
  /**
   * First load and every re-key (a page or filter change) — never a background
   * poll refetch, which must not flash the list away. `isLoading`, not
   * `isFetching`, for exactly that reason.
   */
  isLoading: boolean;
  totalCount: number | undefined;
  totalPages: number;
  page: number;
  handlePrevPage: () => void;
  handleNextPage: () => void;
  connectionColorMap: Record<string, string | undefined>;
  /** The virtualiser's scroll element. View state, created in the bridge. */
  listContainerRef: ElementRef<HTMLDivElement | null>;
  /**
   * Why the list could not load, or `null`. Set only while there are no rows to show: a failed
   * background poll keeps the last rows on screen and says nothing.
   */
  loadError: string | null;
  /** Read the list again, from the load-error state's button. */
  retry: () => void;
}

export interface LogsSelection {
  log: ActivityRow | null;
  logId: string | null;
  /** The lazily fetched record: the request, the response, the legacy metadata, the parent. */
  detail: ActivityDetail | undefined;
  isDetailLoading: boolean;
  handleSelectLog: (logId: string) => void;
  /** The selected row's steps on its time scale, or `null` before they land. */
  timeline: Timeline | null;
  /** The steps read failed: one line, with Try again. */
  stepsFailed: boolean;
  retrySteps: () => void;
  /** A query's connection attempts, for the "Connection" block, or `undefined`. */
  attempts: ActivityRow[] | undefined;
  attemptsFailed: boolean;
  retryAttempts: () => void;
  /** What the detail offers for this row. */
  actions: DetailActions;
  handleOpenConnectionSettings: () => void;
  handleCopySummary: () => void;
  /** The Connections view on one profile. */
  showConnectionAttempts: (connectionId: string) => void;
}

export interface LogsMultiSelect {
  mode: boolean;
  selectedIds: Set<string>;
  handleToggleMultiSelect: () => void;
  toggleSelect: (logId: string) => void;
  selectAll: () => void;
  deselectAll: () => void;
  exitMultiSelect: () => void;
  handleBulkDelete: () => void;
  isBulkDeleting: boolean;
}

export interface LogsDiff {
  mode: boolean;
  logIds: [string | null, string | null];
  logA: ActivityDetail | undefined;
  logB: ActivityDetail | undefined;
  handleToggleDiffMode: () => void;
  handleDiffSelect: (logId: string) => void;
  /** Back to the list with side A kept, to pick another B (the narrow layout). */
  changeSecondSide: () => void;
  exitDiffMode: () => void;
}

export interface LogsSettings {
  showSettings: boolean;
  handleToggleSettings: () => void;
  retentionLimit: number | undefined;
  handleRetentionChange: (value: string) => void;
  responseConfig: ResponseStorageConfig | undefined;
  handleResponseModeChange: (value: string) => void;
  handleResponseMaxSizeChange: (value: string) => void;
  storageSize: number | undefined;
}

export interface LogsActions {
  handleClearLogs: () => void;
  /** Asks first. The detail pane's Delete button is the only caller. */
  handleDeleteLog: (logId: string) => void;
  handleCopyCode: (code: string) => void;
  /** Open as draft: a query's stored MongoDB request, in a tab that does not run it. */
  handleOpenInTab: (detail: ActivityDetail) => void;
  /** The whole filtered result to a file the user picks. */
  handleExport: (format: 'json' | 'csv') => void;
  /** "Include captured requests": off at every open, not kept in the place. */
  exportIncludeRequests: boolean;
  toggleIncludeRequests: () => void;
  /** The sidecar writes the file: the two export items are off. */
  isExporting: boolean;
  handleExportServerLogs: () => void;
  handleOpenReportIssue: () => void;
  /** An AI row's link to the call in AI Activity that produced it. */
  handleOpenAiActivity: (logId: string) => void;
  isClearPending: boolean;
  isAddTabPending: boolean;
}

export interface LogsCodeBlocks {
  collapsedBlocks: Set<string>;
  toggleCollapsed: (key: string) => void;
}

/**
 * The list/detail splitter. Pure presentation — a DOM ref and a drag percentage
 * — so it stays React-owned in the bridge, passed through under the key
 * the view already used.
 */
export interface LogsSplit {
  splitPercent: number;
  setSplitPercent: (value: number) => void;
  splitContainerRef: ElementRef<HTMLDivElement | null>;
}

export interface LogsHelpers {
  getStatusColor: (state: ActivityState | DisplayState) => string;
  getActivityTypeLabel: (row: Pick<ActivityRow, 'category' | 'action'>) => string;
}

/**
 * The narrow layout. The bridge measures the window; below 640 px it shows the list, and
 * a row opens its detail in the list's place. Below 560 px the views are one Select.
 */
export interface LogsLayout {
  narrow: boolean;
  /** The views row does not fit: it is one Select. */
  detailOpen: boolean;
  openDetail: (logId: string) => void;
  handleBack: () => void;
  /** The measuring ref, on the modal's root box in both layouts. */
  containerRef: (node: HTMLDivElement | null) => void;
}

/** Everything the Logs modal's view reads, group by group. */
export interface LogsModalController {
  /**
   * Has an assistant ever recorded anything? Gates the Source filter only.
   */
  hasAiActivity: boolean;
  filters: LogsFilters;
  options: LogsOptions;
  list: LogsList;
  selectedLog: LogsSelection;
  multiSelect: LogsMultiSelect;
  diff: LogsDiff;
  settings: LogsSettings;
  actions: LogsActions;
  codeBlocks: LogsCodeBlocks;
  split: LogsSplit;
  helpers: LogsHelpers;
  layout: LogsLayout;
}
