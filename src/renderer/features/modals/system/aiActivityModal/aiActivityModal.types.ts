/**
 * The AI Activity window's contract — what its controller hands its views.
 */

import type { MCPActivityDetail, MCPActivityListRow } from '@renderer/data/queries/mcp';
import type { RecordedCode } from '@renderer/features/modals/system/aiActivityModal/aiActivity';
import type { ChoiceOption, ElementRef } from '@renderer/platform/viewTypes';
import type { MCPActivityOutcome } from '@shared/mcp/mcpActivity';
import type { MCPRiskClass } from '@shared/mcp/mcpApprovals';

export interface LogsAiFilters {
  toolFilter: string;
  outcomeFilter: MCPActivityOutcome | 'all';
  riskFilter: MCPRiskClass | 'all';
  connectionFilter: string;
  /** Which assistant. `'all'` when it is not narrowing. */
  clientFilter: string;
  timeRangeFilter: string;
  searchInput: string;
  setSearchInput: (value: string) => void;
  handleToolChange: (value: string) => void;
  handleOutcomeChange: (value: string) => void;
  handleRiskChange: (value: string) => void;
  handleConnectionChange: (value: string) => void;
  handleClientChange: (value: string) => void;
  handleTimeRangeChange: (value: string) => void;
  resetFilters: () => void;
  hasActiveFilters: boolean;
  activeFilterCount: number;
  /** The debounced, trimmed search — what the row highlighter matches on. */
  searchHighlight: string;
}

export interface LogsAiOptions {
  toolOptions: ChoiceOption[];
  outcomeOptions: ChoiceOption[];
  riskOptions: ChoiceOption[];
  /** Shared with the operations half — the same connections, the same colours. */
  connectionOptions: ChoiceOption[];
  /**
   * EMPTY below two clients, and the filter is not rendered when it is: most installs have one
   * assistant, and a dropdown whose only choice is the one already applied is a control that
   * cannot do anything.
   */
  clientOptions: ChoiceOption[];
  timeRangeOptions: ChoiceOption[];
}

export interface LogsAiList {
  rows: MCPActivityListRow[] | undefined;
  /** First load and every re-key only — never a background poll. See `LogsList.isLoading`. */
  isLoading: boolean;
  totalCount: number | undefined;
  totalPages: number;
  page: number;
  handlePrevPage: () => void;
  handleNextPage: () => void;
  connectionColorMap: Record<string, string | undefined>;
  /** The AI list's own scroll element — a second ref, since both lists virtualise. */
  listContainerRef: ElementRef<HTMLDivElement | null>;
  /** Why the list could not load, or `null`. See `LogsList.loadError`. */
  loadError: string | null;
  retry: () => void;
}

export interface LogsAiSelection {
  row: MCPActivityListRow | null;
  rowId: string | null;
  /** The lazily fetched full record, including `argsFull`. */
  detail: MCPActivityDetail | undefined;
  isDetailLoading: boolean;
  handleSelectActivity: (id: string) => void;
  /**
   * The query this call submitted, preferring the untruncated copy — the detail pane's code
   * block, and what "Open in new tab" carries. `null` for a row that recorded no code.
   */
  code: RecordedCode | null;
  /** The engine of the row's connection, or undefined when the connection is not known. */
  codeProviderId: string | undefined;
}

export interface LogsAiActions {
  handleClearActivity: () => void;
  isClearActivityPending: boolean;
  /** Verified before it navigates: the link is soft and the log may be gone. */
  handleOpenOperationLog: (logId: string) => void;
  handleGoToTab: (tabId: string) => void;
  /**
   * False when the row names no tab, or the tab it names has been closed. A DETACHED tab is
   * reachable — the jump raises its window rather than activating it in a panel it does not have.
   */
  canGoToTab: boolean;
  /** Open the recorded query as a new query tab. Never autoruns — see the controller. */
  handleOpenInNewTab: () => void;
  /** There is a whole query and a connection to run it against. */
  canOpenInNewTab: boolean;
  /** The row named a tab that has since been closed — the case "Reopen tab" is named for. */
  tabWasClosed: boolean;
}

export interface LogsAi {
  filters: LogsAiFilters;
  options: LogsAiOptions;
  list: LogsAiList;
  selection: LogsAiSelection;
  actions: LogsAiActions;
  /** Bytes the audit table occupies — the settings section's AI line. */
  storageSize: number | undefined;
  /** Rows in the trail, unfiltered. Gates the switcher and labels the settings line. */
  totalEntries: number | undefined;
}
