/**
 * The table header's and the result view tab's menus.
 *
 * Their rows come from descriptors that keep their row ids and feature ids, so a hidden feature
 * stays hidden. Their handlers belong to the view that opens
 * them (the table's copy, pin, fit and sort, the viewer's default view), so each call makes its
 * menu with the caller's handlers.
 */

import type { ToastService } from '@renderer/platform/services';
import { type ActionMenuSection, createActionMenu } from '@renderer/workspace/providers/actionMenu';
import {
  type ActionAvailability,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';

/** The table header a menu opened on. */
export interface HeaderMenuTarget {
  readonly column: string;
  readonly pinned: boolean;
  /** How the loaded rows are sorted by this column, or `null` when they are not. */
  readonly sort: 'asc' | 'desc' | null;
}

/** The handlers of the header menu: each engine's table passes its own. */
export interface HeaderMenuHandlers {
  copyName: (column: string) => void;
  togglePin: (column: string) => void;
  fitWidth: (column: string) => void;
  /** Sort the loaded rows by the column, or end the sort with `null`. No query runs. */
  sort: (column: string, direction: 'asc' | 'desc' | null) => void;
}

/** The title of the sort rows' section: they sort the loaded rows only. */
export const LOADED_ROWS_SECTION_TITLE = 'Loaded rows';

/** Why a sort row is off: the rows are sorted that way already, or not sorted at all. */
const sortedText = (direction: 'asc' | 'desc') =>
  `The loaded rows are sorted ${direction === 'asc' ? 'ascending' : 'descending'} by this column`;
export const NOT_SORTED_TEXT = 'The loaded rows are not sorted by this column';

const HEADER_ACTIONS = createActionRegistry<'header', HeaderMenuTarget>([
  // The cell menu's Copy Column Name: its ID, icon and feature, so hiding it hides both.
  {
    id: 'result.copyFieldName',
    label: 'Copy Column Name',
    icon: 'key',
    featureId: 'ctx.result.copyExtras',
    targets: ['header']
  },
  { id: 'result.column.togglePin', label: 'Pin Column', icon: 'pin', targets: ['header'] },
  {
    id: 'result.column.fitWidth',
    label: 'Fit Column Width',
    icon: 'fitWidth',
    targets: ['header']
  },
  {
    id: 'result.column.sortAsc',
    label: 'Sort Ascending',
    icon: 'sortAsc',
    targets: ['header'],
    availability: (t): ActionAvailability =>
      t.sort === 'asc' ? { ok: false, reason: sortedText('asc') } : { ok: true }
  },
  {
    id: 'result.column.sortDesc',
    label: 'Sort Descending',
    icon: 'sortDesc',
    targets: ['header'],
    availability: (t): ActionAvailability =>
      t.sort === 'desc' ? { ok: false, reason: sortedText('desc') } : { ok: true }
  },
  {
    id: 'result.column.clearSort',
    label: 'Clear Sort',
    icon: 'clear',
    targets: ['header'],
    availability: (t): ActionAvailability =>
      t.sort === null ? { ok: false, reason: NOT_SORTED_TEXT } : { ok: true }
  }
]);

/**
 * The header's menu: Copy Column Name; Pin or Unpin Column, Fit Column Width; and the sort of the
 * loaded rows, as a click on the header sorts them. Every engine's table draws this one menu.
 * A SQL result passes `isLive`, so a menu of an older result runs nothing.
 */
export function headerMenu(
  target: HeaderMenuTarget,
  handlers: HeaderMenuHandlers,
  options: { isLive?: () => boolean; toast?: Pick<ToastService, 'info'> } = {}
): ActionMenuSection[] {
  const { isLive, toast } = options;
  const menu = createActionMenu<'header', HeaderMenuTarget>({
    registry: HEADER_ACTIONS,
    kindOf: () => 'header',
    ...(isLive ? { isLive: () => isLive() } : {}),
    ...(toast ? { toast } : {}),
    handlers: {
      'result.copyFieldName': (t) => handlers.copyName(t.column),
      'result.column.togglePin': (t) => handlers.togglePin(t.column),
      'result.column.fitWidth': (t) => handlers.fitWidth(t.column),
      'result.column.sortAsc': (t) => handlers.sort(t.column, 'asc'),
      'result.column.sortDesc': (t) => handlers.sort(t.column, 'desc'),
      'result.column.clearSort': (t) => handlers.sort(t.column, null)
    }
  });
  return [
    {
      id: 'copy',
      items: [menu.row('result.copyFieldName', target, { rowId: 'copy-key', icon: true })]
    },
    {
      id: 'pin',
      items: [
        menu.row('result.column.togglePin', target, {
          rowId: 'toggle-pin',
          icon: true,
          label: target.pinned ? 'Unpin Column' : 'Pin Column'
        }),
        menu.row('result.column.fitWidth', target, { rowId: 'fit-width', icon: true })
      ]
    },
    {
      id: 'loaded-sort',
      title: LOADED_ROWS_SECTION_TITLE,
      items: [
        menu.row('result.column.sortAsc', target, { rowId: 'sort-asc', icon: true }),
        menu.row('result.column.sortDesc', target, { rowId: 'sort-desc', icon: true }),
        menu.row('result.column.clearSort', target, { rowId: 'clear-sort', icon: true })
      ]
    }
  ];
}

/** The view tab a menu opened on: the Table or the Tree tab. */
export interface ViewTabTarget {
  readonly view: string;
  /** The view's name in a label: "Table", "Tree". */
  readonly viewLabel: string;
  /** The app-wide default view, or `null` for auto-detect. */
  readonly defaultView: string | null;
}

/** Reset to auto-detect's reason when there is no default to reset. */
export const NO_DEFAULT_VIEW = 'No default view is set';

const VIEW_TAB_ACTIONS = createActionRegistry<'viewTab', ViewTabTarget>([
  {
    id: 'result.view.setDefault',
    label: 'Set as default view',
    icon: 'settings',
    featureId: 'ctx.result.setDefaultView',
    targets: ['viewTab'],
    availability: (t): ActionAvailability =>
      t.defaultView === t.view
        ? { ok: false, reason: `${t.viewLabel} is the default view` }
        : { ok: true }
  },
  {
    id: 'result.view.resetDefault',
    label: 'Reset to auto-detect',
    icon: 'refresh',
    featureId: 'ctx.result.setDefaultView',
    targets: ['viewTab'],
    availability: (t): ActionAvailability =>
      t.defaultView == null ? { ok: false, reason: NO_DEFAULT_VIEW } : { ok: true }
  }
]);

/**
 * The view tab's menu. Reset to auto-detect shows disabled with its reason when no default is
 * set.
 */
export function viewTabMenu(
  target: ViewTabTarget,
  setDefault: (view: string | null) => void
): ActionMenuSection[] {
  const menu = createActionMenu<'viewTab', ViewTabTarget>({
    registry: VIEW_TAB_ACTIONS,
    kindOf: () => 'viewTab',
    handlers: {
      'result.view.setDefault': (t) => setDefault(t.view),
      'result.view.resetDefault': () => setDefault(null)
    }
  });
  const isDefault = target.defaultView === target.view;
  return [
    {
      id: 'default-view',
      items: [
        menu.row('result.view.setDefault', target, {
          rowId: 'set-default',
          label: isDefault
            ? `${target.viewLabel} is the default view`
            : `Set ${target.viewLabel} as default view`
        }),
        menu.row('result.view.resetDefault', target, { rowId: 'clear-default' })
      ]
    }
  ];
}
