/**
 * What the Logs modal keeps while another modal covers it, so Report Issue and AI Activity hops
 * return to the same filters, page and selection (`workspace/modals/coveredModalMemory.ts` has the
 * keying). Not kept: the narrow layout's open detail, the "New activity" mark, the export's
 * "Include captured requests" tick, and select and compare modes, which are tasks in progress. A
 * sibling module (`.wiki/guides/client-architecture.md`).
 */
import type { Ctx } from '@kontsedal/olas-core';
import {
  coveredModalKey,
  recallCoveredState,
  rememberCoveredState,
  takeHandBack
} from '@renderer/workspace/modals/coveredModalMemory';
import type { LogsWalk } from './list/logsModal.paging';
import type { DisplayState, LogsSourceFilter } from './logsModal.types';

/**
 * The view's own place, which the bridge writes and reads: the splitter and the list's scroll
 * position. A plain object rather than signals, because nothing renders from it after the first
 * frame, and the SAME object is what the memory keeps, so a write that lands after the controller
 * is disposed still counts.
 */
export interface LogsViewMemo {
  splitPercent?: number;
  scrollTop?: number;
}

export interface LogsPlace {
  /** `category.action` or `all`; an older place may hold a 2.0 type (`typeFilterOf` maps it). */
  operationTypeFilter: string;
  statusFilter: DisplayState | 'all';
  connectionFilter: string;
  timeRangeFilter: string;
  collectionFilter: string;
  sourceFilter: LogsSourceFilter;
  /** The database type; a place kept before it has none. */
  providerFilter?: string;
  /** The view. A place kept before it has none and reads as All. */
  viewId?: string;
  /** The attempts-of-one-run filter and the run's summary. */
  parentOperationId?: string | null;
  /** The connection and catalog rows show. A place kept before it has none: hidden. */
  showMinorWork?: boolean;
  parentLabel?: string | null;
  /** The operation IDs of the open rows. */
  expandedIds?: string[];
  search: string;
  /** The page, its cursors and the boundary, so a modal that comes back keeps its page. */
  walk: LogsWalk;
  selectedLogId: string | null;
  collapsedBlocks: string[];
  showSettings: boolean;
  view: LogsViewMemo;
}

export interface RecalledLogsPlace {
  /** The stack entry's key, or `null` outside the stack. Pass it back to `keepLogsPlace`. */
  key: object | null;
  /** The place this entry had when it was covered, if it was. */
  restored: LogsPlace | undefined;
  /**
   * A log AI Activity handed back on its way out. It wins over the remembered selection: going
   * back through the link names the log to land on.
   */
  handedBack: string | undefined;
  viewMemo: LogsViewMemo;
}

/** Call during construction: after that, the stack's top may be another modal. */
export function recallLogsPlace(modalId: string): RecalledLogsPlace {
  const key = coveredModalKey(modalId);
  const restored = recallCoveredState<LogsPlace>(key);
  return { key, restored, handedBack: takeHandBack(modalId), viewMemo: restored?.view ?? {} };
}

/**
 * Save the place on EVERY dispose. It is read only when the same stack entry is built again, so a
 * close leaves it under an entry nobody will publish again, and the `WeakMap` lets it go.
 */
export function keepLogsPlace(ctx: Ctx, key: object | null, read: () => LogsPlace): void {
  ctx.onDispose(() => rememberCoveredState(key, read()));
}
