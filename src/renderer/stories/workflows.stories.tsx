/**
 * Workflows across the app, one scene each: the unavailable tab, the stopped
 * auto-run, the result menus bound to their result, the sidebar's collection and database menus,
 * the delete confirmation from the connection's menu, the palette's categories, its connection
 * filter and its command targets.
 *
 * Each scene drives the app through its own seams: a right click on the real row, the palette's
 * own command. A menu row that is off says why in
 * its `title`, which a still does not draw; `menuKeyboard.client.test.tsx` and `detachedWindow.client.test.tsx`
 * read it in the DOM.
 */

import type { Meta, StoryObj } from '@storybook/react';
import { PRODUCTION, STAGING, treeNode, UI_STATE } from '../../../.storybook/fixtures';
import {
  AUTO_RUN_STOPPED,
  DETACHED_ORDERS_TAB,
  DETACHED_UNAVAILABLE_TAB,
  detachedWorkspace,
  ORDERS_WITH_SOURCE,
  ORDERS_WITHOUT_SOURCE,
  UNAVAILABLE_CONNECTION
} from '../../../.storybook/fixtures/workspacesWorkflows';
import { click, command, fill, rightClick } from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Workflows', ...fullscreen };
export default meta;

/**
 * A query tab whose connection was deleted: the bar says the query cannot run and
 * offers a connection to move it to; the code and the last result stay readable, and Run is off.
 */
export const ConnectionUnavailable: StoryObj = scene({ workspace: UNAVAILABLE_CONNECTION });

/** An auto-run that stopped before a write: the reason and a Run button, no error. */
export const AutoRunStopped: StoryObj = scene({ workspace: AUTO_RUN_STOPPED });

// The result menus.

const SELECT_ROW = (n: number) => `button[aria-label="Select row ${n}"]`;
const ROW_INDEX = (n: number) => `[role="row"][aria-rowindex="${n + 1}"] .tv-cell--idx-select`;

/** Two rows selected, then a right click inside the selection: the bulk menu for both. */
export const ResultBulkMenu: StoryObj = scene({
  workspace: ORDERS_WITH_SOURCE,
  steps: [click(SELECT_ROW(1)), click(SELECT_ROW(2)), rightClick(ROW_INDEX(1))]
});

/**
 * The same menu over a result with no source stamp, as a result stored before 2.0 reads: the
 * write rows are there and off, each with "Run the query again to edit" as its reason.
 */
export const ResultBulkMenuStale: StoryObj = scene({
  workspace: ORDERS_WITHOUT_SOURCE,
  steps: [click(SELECT_ROW(1)), click(SELECT_ROW(2)), rightClick(ROW_INDEX(1))]
});

/** A row's menu: one row's copies, its filter and its writes. */
export const ResultRowMenu: StoryObj = scene({
  workspace: ORDERS_WITH_SOURCE,
  steps: [rightClick(ROW_INDEX(1))]
});

export const ResultHeaderMenu: StoryObj = scene({
  workspace: ORDERS_WITH_SOURCE,
  steps: [rightClick('[data-testid="table-header-status"]')]
});

/** The Table view tab's menu: its default view. */
export const ResultViewTabMenu: StoryObj = scene({
  workspace: ORDERS_WITH_SOURCE,
  steps: [rightClick('[data-testid="result-view-table"]')]
});

// The sidebar's menus.

const STAGING_SHOP_OPEN = {
  'uiState.get': {
    ...UI_STATE,
    expandedTreeItems: [treeNode.connection(STAGING.id), treeNode.db(STAGING.id, 'shop')]
  }
};

/** A database's menu on Staging: its maps, its exports, its writes. */
export const DatabaseMenu: StoryObj = scene({
  world: STAGING_SHOP_OPEN,
  steps: [rightClick(`[data-testid="tree-node-${treeNode.db(STAGING.id, 'shop')}"]`)]
});

/** A collection's menu on Staging: its snippets, its pin, its writes. */
export const CollectionMenu: StoryObj = scene({
  world: STAGING_SHOP_OPEN,
  steps: [
    rightClick(`[data-testid="tree-node-${treeNode.collection(STAGING.id, 'shop', 'orders')}"]`)
  ]
});

/**
 * Delete from the connection's menu: the confirmation names what goes and what stays,
 * here the open query tabs on Production that stay with Select connection and Copy query.
 */
export const DeleteFromConnectionMenu: StoryObj = scene({
  world: {
    // The dialog reads the connection's open tabs itself (`tab.search`).
    'tab.search': ['orders · find', 'Revenue by day'].map((title, i) => ({
      id: `tab-prod-${i}`,
      type: 'query',
      title,
      data: { connectionId: PRODUCTION.id, dbName: 'shop' },
      code: '',
      closedAt: null,
      lastActiveAt: null,
      createdAt: new Date(0)
    }))
  },
  steps: [
    rightClick(`[data-testid="tree-node-connection:${PRODUCTION.id}"]`),
    click('[data-testid="menu-item-delete"] button')
  ]
});

// The palette.

const PALETTE_INPUT = '[data-testid="command-palette-input"]';

/** "orders" with the Objects category picked: the collections only, the counts beside. */
export const PaletteObjects: StoryObj = scene({
  steps: [
    command('app.toggleCommandPalette'),
    fill(PALETTE_INPUT, 'orders'),
    click('[data-testid="command-palette-pill-Objects"]')
  ]
});

/** The connection filter open: All connections, the current tab's connection, and each one. */
export const PaletteConnectionFilter: StoryObj = scene({
  steps: [
    command('app.toggleCommandPalette'),
    fill(PALETTE_INPUT, 'shop'),
    click('[data-testid="command-palette-connection-filter"] [role="combobox"]')
  ]
});

/** `>` over a query tab: the commands that act on it name it on their second line. */
export const PaletteCommandTargets: StoryObj = scene({
  steps: [command('app.toggleCommandPalette'), fill(PALETTE_INPUT, '>')]
});

// A detached window.

/** The open tabs list, which a detached window's palette reads for its own tab. */
const OPEN_TAB_ROW = {
  'tab.search': [
    {
      id: DETACHED_ORDERS_TAB.id,
      type: 'query',
      title: DETACHED_ORDERS_TAB.title,
      data: { connectionId: 'conn-staging', dbName: 'shop' },
      code: DETACHED_ORDERS_TAB.code,
      closedAt: null,
      lastActiveAt: null,
      createdAt: new Date(0)
    }
  ]
};

/** A query tab in its own window: its title bar, its toolbar and its result, with no sidebar. */
export const DetachedQuery: StoryObj = scene({
  workspace: detachedWorkspace(DETACHED_ORDERS_TAB),
  detachedTabId: DETACHED_ORDERS_TAB.id,
  world: OPEN_TAB_ROW
});

/** Ctrl+K in the detached window: its own palette, with the commands that name its tab. */
export const DetachedPalette: StoryObj = scene({
  workspace: detachedWorkspace(DETACHED_ORDERS_TAB),
  detachedTabId: DETACHED_ORDERS_TAB.id,
  world: OPEN_TAB_ROW,
  steps: [command('app.toggleCommandPalette'), fill(PALETTE_INPUT, '>')]
});

/** A row's menu in the detached window, bound to its result as in the main window. */
export const DetachedResultMenu: StoryObj = scene({
  workspace: detachedWorkspace(DETACHED_ORDERS_TAB),
  detachedTabId: DETACHED_ORDERS_TAB.id,
  world: OPEN_TAB_ROW,
  steps: [rightClick(ROW_INDEX(1))]
});

/** The detached window of a tab whose connection was deleted: the same bar as the main window. */
export const DetachedUnavailable: StoryObj = scene({
  workspace: detachedWorkspace(DETACHED_UNAVAILABLE_TAB),
  detachedTabId: DETACHED_UNAVAILABLE_TAB.id
});
