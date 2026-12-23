/**
 * The four built-in views of the Logs modal. A view is a base filter.
 * There are no views of the user's own.
 *
 * - **All** and **Queries and changes** list root rows. A query's connection attempts show under
 *   it, behind its chevron.
 * - **Connections** and **Failed connections** list every connection row flat (`mode: 'all'`). In
 *   the roots mode a connection row that a query opened has a parent and is not listed
 *   (`activityFilter.ts`), so these views would miss every attempt a query made.
 *
 * Catalog rows show only in All, so the two middle views keep them out of the way.
 *
 * The Type control works inside the view: its options come from the view's categories, so a
 * pick cannot leave the view. Failed connections sets the states itself, so the Status control
 * hides there: the view's name already says it.
 */

import type { ActivityFilter } from '@renderer/data/queries/operationLogs';
import type { LogsPresetFilter, LogsViewId } from '@renderer/workspace/modals/modalProps';
import {
  CATEGORY_ORDER,
  DISPLAY_STATES,
  type DisplayState,
  statesOf,
  typeCategoryOf,
  typeFilterOf
} from '../logsModal.helpers';

export type LogViewId = LogsViewId;
export type { LogsPresetFilter };

export interface LogView {
  id: LogViewId;
  label: string;
  /** The categories of the view. Absent for All. */
  categories?: readonly string[];
  /** The states the view sets. The Status control hides when it has them. */
  states?: readonly DisplayState[];
  /** Whether the view lists every row flat, children too, rather than the roots. */
  flat: boolean;
}

/**
 * The categories of real work: everything but the connection and catalog rows. The list keeps to
 * them by default, and they are the "Queries and changes" view.
 */
export const WORK_CATEGORIES = ['query', 'mutation', 'transfer', 'administration'] as const;

export const LOG_VIEWS: readonly LogView[] = [
  { id: 'all', label: 'All', flat: false },
  {
    id: 'work',
    label: 'Queries and changes',
    categories: WORK_CATEGORIES,
    flat: false
  },
  { id: 'connections', label: 'Connections', categories: ['connection'], flat: true },
  {
    id: 'failed-connections',
    label: 'Failed connections',
    categories: ['connection'],
    states: ['error'],
    flat: true
  }
];

/** The view for a stored or passed ID. An unknown ID reads as All and does not throw. */
export function logViewOf(id: string | undefined): LogView {
  return LOG_VIEWS.find((view) => view.id === id) ?? LOG_VIEWS[0]!;
}

/** The categories the Type control offers in a view. */
export function viewCategories(view: LogView): readonly string[] {
  return view.categories ?? CATEGORY_ORDER;
}

/** A Type value that the view can hold, or `all`. */
export function typeInView(view: LogView, type: string): string {
  const category = typeCategoryOf(type);
  return category === undefined || viewCategories(view).includes(category) ? type : 'all';
}

/**
 * The view a set of filters amounts to. There are no view tabs, because they would repeat the
 * Type and Status filters: Type Connections lists every connection row flat already
 * (`viewFilter`), and Status Error on it is Failed connections. The id stays for the empty
 * list's words and for a place saved earlier.
 */
export function derivedViewId(type: string, status: DisplayState | 'all'): LogViewId {
  if (typeCategoryOf(type) !== 'connection') return 'all';
  return status === 'error' ? 'failed-connections' : 'connections';
}

/**
 * The Type and Status a view id stands for, for a preset (Ctrl+K's log commands) or a place saved
 * when the view was a tab. A value the caller set itself wins.
 */
export function viewAsFilters(
  viewId: string | undefined,
  type: string,
  status: DisplayState | 'all'
): { type: string; status: DisplayState | 'all' } {
  const view = logViewOf(viewId);
  if (view.id !== 'connections' && view.id !== 'failed-connections') return { type, status };
  return {
    type: type === 'all' ? 'connection' : type,
    status: view.id === 'failed-connections' && status === 'all' ? 'error' : status
  };
}

/** The control values a preset sets. An unknown value is dropped. */
export function presetValues(preset: LogsPresetFilter | undefined): {
  type: string;
  status: DisplayState | 'all';
  connection: string;
  provider: string;
  parentOperationId: string | null;
} {
  const category = preset?.categories?.[0];
  const action = preset?.actions?.[0];
  const state = preset?.states?.[0];
  const filters = viewAsFilters(
    preset?.viewId,
    typeFilterOf(category === undefined ? undefined : action ? `${category}.${action}` : category),
    state !== undefined && DISPLAY_STATES.includes(state) ? state : 'all'
  );
  return {
    type: filters.type,
    status: filters.status,
    connection: preset?.connectionId ?? 'all',
    provider: preset?.providers?.[0] ?? 'all',
    parentOperationId: preset?.parentOperationId ?? null
  };
}

/**
 * The part of the filter that the view, the Type control, the Status control and the run filter
 * set. The other controls add their fields to it.
 */
export function viewFilter(
  view: LogView,
  type: string,
  status: DisplayState | 'all',
  parentOperationId: string | null
): ActivityFilter {
  const f: ActivityFilter = {};
  const category = typeCategoryOf(type);
  const categories = category === undefined ? view.categories : [category];
  if (categories) f.categories = [...categories] as NonNullable<ActivityFilter['categories']>;
  const action = type.includes('.') ? type.split('.')[1] : undefined;
  if (action) f.actions = [action as NonNullable<ActivityFilter['actions']>[number]];
  const states = view.states ?? (status === 'all' ? undefined : [status]);
  if (states) f.states = states.flatMap(statesOf);
  if (parentOperationId !== null) {
    // The children of one run. The route lists them flat.
    f.parentOperationId = parentOperationId;
  } else if (view.flat || category === 'connection' || category === 'catalog') {
    // A connection or catalog row can be a child, so a filter on one lists them flat too.
    f.mode = 'all';
  }
  return f;
}
