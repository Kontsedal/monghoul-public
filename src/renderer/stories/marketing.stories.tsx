/**
 * The website's shots, numbered as in its plan: the real window, re-shot with one command.
 *   bun run shot 'Marketing/*' --width 1680 --height 1050 --scale 2
 */

import type { Meta, StoryObj } from '@storybook/react';
import {
  MCP_ACTIVITY,
  MCP_SETTINGS_ON,
  mockError,
  movingServerStatus,
  PENDING_APPROVALS,
  PRODUCTION,
  PRODUCTION_VIA_BASTION,
  profileViewOf,
  RUNNING_OPERATIONS,
  STAGING,
  treeNode,
  UI_STATE
} from '../../../.storybook/fixtures';
import {
  BLANK_EDITOR,
  BUILDER,
  BUILDER_JOINED,
  CHART_GRID,
  CHART_VIEW,
  CLUSTER_MONITOR,
  EVENTS_TABLE,
  EVENTS_TABLE_PINNED,
  HERO,
  LOOKUP_BUILDER,
  SPLIT_HORIZONTAL,
  TREE_VIEW
} from '../../../.storybook/fixtures/workspaces';
import { FULL_MINUTE } from '../../../.storybook/monitorSteps';
import {
  caret,
  click,
  command,
  doubleClick,
  drawer,
  editorAction,
  hover,
  modal,
  scrollTo,
  suggest,
  typeInEditor,
  typeKeys,
  wait
} from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Marketing', ...fullscreen };
export default meta;

/** The tree expanded down to collections, so the hero shot has depth on the left. */
const EXPANDED = {
  'uiState.get': {
    ...UI_STATE,
    expandedTreeItems: [
      treeNode.connection('conn-prod'),
      treeNode.db('conn-prod', 'shop'),
      treeNode.db('conn-prod', 'analytics')
    ]
  }
};

/** 1. Hero: the whole app at work, with its own tighter editor split. */
export const Hero: StoryObj = scene({
  workspace: HERO,
  world: EXPANDED,
  /*
   * The caret types one more accumulator on the `$group` line, so the completion offers
   * `$customer.`, a field only the `$lookup` above created.
   */
  steps: [
    caret(4, 13),
    // Clear the rest of the token so the list is the whole joined shape rather than the one word
    // already on the line. A completion popup offering only what is already typed proves nothing.
    editorAction('deleteWordRight'),
    suggest()
  ]
});

/** 2. Schema-aware autocomplete, mid-keystroke. */
export const Autocomplete: StoryObj = scene({
  workspace: BLANK_EDITOR,
  world: EXPANDED,
  steps: [typeInEditor("db.collection('orders').find({ "), suggest()]
});

/** 3. The aggregation builder, four stages in. */
export const AggregationBuilder: StoryObj = scene({ workspace: BUILDER, world: EXPANDED });

/** 3b. The builder on a `$lookup`, for `/docs/guides/build-a-lookup/`. */
export const LookupBuilder: StoryObj = scene({ workspace: LOOKUP_BUILDER, world: EXPANDED });

/** 4. The table: 60 rows virtualized, `country` pinned, sorted on `durationMs`. */
export const TableView: StoryObj = scene({ workspace: EVENTS_TABLE_PINNED, world: EXPANDED });

/**
 * 4b. A cell in the inline editor. It needs `result.collectionName` and the run's `source`, which
 * `queryTab()` adds, or the edit refuses.
 */
export const InlineEdit: StoryObj = scene({
  workspace: EVENTS_TABLE_PINNED,
  world: EXPANDED,
  steps: [doubleClick('.tv-cell--editable')]
});

/** 5. Tree view, with the BSON type column carrying real types. */
export const TreeView: StoryObj = scene({ workspace: TREE_VIEW, world: EXPANDED });

/** 6. A chart built from a month of daily totals. */
export const Charts: StoryObj = scene({ workspace: CHART_VIEW, world: EXPANDED });

/** Eight saved charts in the split layout; shoot it wide. */
export const ChartGrid: StoryObj = scene({ workspace: CHART_GRID, world: EXPANDED });

/** 7. Cluster monitoring with 13 samples in the 1m window, ending resumed. */
export const ClusterMonitor: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { ...EXPANDED, 'monitoring.getServerStatus': movingServerStatus() },
  steps: FULL_MINUTE
});

/** 8. Schema analysis, over a collection with sparse fields and detected enums. */
export const SchemaAnalysis: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [
    modal('analyze-schema', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders'
    })
  ]
});

/** 9. The theme editor, previewing against the live app. */
export const ThemeEditor: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [drawer('theme-editor')]
});

/** 9b. The theme editor after Generate Theme, for `/docs/guides/make-a-custom-theme/`. */
export const ThemeRefine: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [
    // The generate form sits behind the New theme button.
    drawer('theme-editor'),
    click('[data-testid="theme-new"]'),
    // An orange brand rather than the default green, so the repaint shows: a draft from the
    // default swatch looks like Monghoul Dark, and the shot would prove nothing about the preview.
    click('[data-testid="theme-swatch-f97316"]'),
    click('[data-testid="theme-generate"]'),
    wait(400)
  ]
});

/** 10. The connection dialog, on a real Atlas replica set. */
export const ConnectionDialog: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION) })]
});

/** The connection dialog on the tab that holds the SSH tunnel. */
export const SshTunnel: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [
    modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION_VIA_BASTION) }),
    click('[data-testid="connection-tab-security"]')
  ]
});

/** The Advanced tab's Write Protection with a scoped configuration. */
export const WriteProtection: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [
    modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION) }),
    click('[data-testid="connection-tab-advanced"]'),
    scrollTo('[data-testid="write-protection-section"]')
  ]
});

/** A failed connection test with a wrong `authSource` message, for the troubleshooting page. */
export const ConnectionTestFailed: StoryObj = scene({
  workspace: TREE_VIEW,
  world: {
    ...EXPANDED,
    'providerProfiles.test': mockError(
      'Authentication failed. MongoServerError: bad auth : authentication failed'
    )
  },
  steps: [
    modal('edit-connection', { mode: 'edit', profile: profileViewOf(PRODUCTION) }),
    click('[data-testid="connection-test-btn"]'),
    wait(600)
  ]
});

/** 11. AI access — the settings and the activity trail behind them. */
export const AiAccess: StoryObj = scene({
  workspace: TREE_VIEW,
  world: { ...EXPANDED, 'mcp.getSettings': MCP_SETTINGS_ON, 'mcp.getActivity': MCP_ACTIVITY },
  steps: [modal('mcp', {})]
});

/**
 * 11b. A destructive query on a protected collection awaiting approval, which turns on every part
 * of the card. Opened with `mcp.focusApprovals`.
 */
export const McpApproval: StoryObj = scene({
  // A full table behind the drawer rather than HERO's five rows, because the approval card sits
  // on the right and HERO leaves the bottom half of the shot empty.
  workspace: EVENTS_TABLE,
  world: {
    ...EXPANDED,
    'mcp.getSettings': MCP_SETTINGS_ON,
    'mcp.listPendingApprovals': PENDING_APPROVALS,
    'mcp.getActivity': MCP_ACTIVITY
  },
  steps: [command('mcp.focusApprovals')]
});

/** 7b. The cluster monitor's Operations screen. */
export const ClusterOperations: StoryObj = scene({
  workspace: CLUSTER_MONITOR,
  world: { ...EXPANDED, 'monitoring.getServerStatus': movingServerStatus() },
  steps: [
    click('[data-testid="monitor-view-operations"]'),
    // The rows are an accordion, so the second click opens the second row.
    click('tr[aria-expanded="false"]'),
    click('tr[aria-expanded="false"]')
  ]
});

/** 10b. Export on its collection destination: `prefillTarget` is the drag-to-copy path. */
export const CopyCollection: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [
    modal('export-collection', {
      connectionId: PRODUCTION.id,
      dbName: 'shop',
      collectionName: 'orders',
      prefillTarget: { connectionId: STAGING.id, dbName: 'shop' }
    })
  ]
  // No `click('summary')` here. The advanced disclosure belongs to the FILE destinations; on the
  // collection destination the Copy Options section is open already, and the click would throw.
});

/** 7c. The footer's operations panel in its four states; Monghoul's work, not the server's. */
export const CurrentOperations: StoryObj = scene({
  workspace: TREE_VIEW,
  world: { ...EXPANDED, 'operations.listOperations': RUNNING_OPERATIONS },
  // The pointer rests on the export's Cancel, which shows on hover: the site's caption names "a
  // way to cancel", and without the hover the popover shows none.
  steps: [
    click('[data-testid="footer-operations-btn"]'),
    wait(700),
    hover('[aria-label="Cancel operation"]'),
    wait(300)
  ]
});

/** 12. Two panels side by side, with the sidebar in full. */
export const MultiPanel: StoryObj = scene({ workspace: SPLIT_HORIZONTAL, world: EXPANDED });

/** A collection row's hover preview; the scene hovers and waits out the delay. */
export const HoverPreview: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [
    hover(`[data-testid="tree-node-${treeNode.collection('conn-prod', 'shop', 'orders')}"]`),
    // The card opens on a delay, so a screenshot taken on the next frame catches nothing.
    wait(900)
  ]
});

/** The zoom control's popover, opened by a click. */
export const ZoomControl: StoryObj = scene({
  workspace: TREE_VIEW,
  world: EXPANDED,
  steps: [click('[data-testid="footer-zoom-btn"]'), wait(350)]
});

/** `shop.orders` with its four indexes listed under it in the tree. */
const ORDERS_INDEXES_OPEN = {
  'uiState.get': {
    ...UI_STATE,
    expandedTreeItems: [
      treeNode.connection('conn-prod'),
      treeNode.db('conn-prod', 'shop'),
      treeNode.collection('conn-prod', 'shop', 'orders'),
      treeNode.indexes('conn-prod', 'shop', 'orders')
    ]
  }
};

/** An index's hover card with its usage count, on the compound `customerId_1_placedAt_-1`. */
export const IndexUsage: StoryObj = scene({
  workspace: TREE_VIEW,
  world: ORDERS_INDEXES_OPEN,
  steps: [
    hover(
      `[data-testid="tree-node-${treeNode.index('conn-prod', 'shop', 'orders', 'customerId_1_placedAt_-1')}"]`
    ),
    wait(900)
  ]
});

/** A `$group` offered `$customer.*` fields that only the `$lookup` created. */
export const PipelineJoinedFields: StoryObj = scene({
  workspace: BUILDER_JOINED,
  world: EXPANDED,
  steps: [
    // The per-stage fields come from a module the builder imports lazily, and until it has loaded
    // every stage is offered the base collection's fields, so `$customer.` would offer nothing.
    wait(1500),
    caret(1, 9),
    // As keyboard input, so the `.` opens the list the way a keystroke does. See `typeKeys`.
    typeKeys('$customer.')
  ]
});
