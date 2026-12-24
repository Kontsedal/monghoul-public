/**
 * The tab strip's actions: the descriptor of every row of
 * a tab's context menu. The menu (`workspace/tabPanel/useTabContextMenu`)
 * builds each row from its descriptor and registers a handler per ID.
 *
 * Split Right, Split Down and Close Other Tabs need another tab in the panel. A panel with one tab
 * shows them disabled with the reason, so the rows stay where a user looks for them.
 */
import {
  type ActionDescriptor,
  createActionRegistry
} from '@renderer/workspace/providers/providerActions';
import type { TabType } from '@shared/tabTypes';
import { TAB_TYPES } from '@shared/tabTypes';

/** The tab a menu opened on, captured at the open. */
export interface TabMenuTarget {
  tabId: string;
  type: TabType;
  /** How many tabs the tab's panel holds. */
  panelTabCount: number;
}

type Descriptor = ActionDescriptor<TabType, TabMenuTarget>;

/** The reason a row that needs another tab in the panel is off. */
export const ONLY_TAB_IN_PANEL = 'This is the only tab in the panel';

const needsAnotherTab = (target: TabMenuTarget) =>
  target.panelTabCount > 1
    ? ({ ok: true } as const)
    : ({ ok: false, reason: ONLY_TAB_IN_PANEL } as const);

const EVERY_TAB = TAB_TYPES;

const TAB_ACTIONS: readonly Descriptor[] = [
  // A PostgreSQL draft runs, stops and explains from its tab too.
  {
    id: 'query.execute',
    label: 'Execute Query',
    icon: 'run',
    targets: ['query', 'provider-query']
  },
  { id: 'query.stop', label: 'Stop Query', icon: 'stop', targets: ['query', 'provider-query'] },
  {
    id: 'query.explain',
    label: 'Explain Query',
    icon: 'explain',
    featureId: 'editor.explain',
    targets: ['provider-query']
  },
  // Run all statements of a SQL draft.
  {
    id: 'query.runScript',
    label: 'Run All Statements',
    icon: 'runScript',
    targets: ['provider-query']
  },
  {
    // A query, a note and a PostgreSQL draft carry a document of their own.
    id: 'tab.clone',
    label: 'Clone Tab',
    icon: 'clone',
    featureId: 'ctx.tab.clone',
    targets: ['query', 'markdown', 'provider-query']
  },
  {
    id: 'tab.revealInSidebar',
    label: 'Reveal in Sidebar',
    icon: 'reveal',
    featureId: 'ctx.tab.reveal',
    // A SQL draft reveals its table, else its database; a Redis tab its database.
    targets: ['query', 'provider-query', 'redis']
  },
  { id: 'tab.rename', label: 'Rename Tab', icon: 'rename', targets: EVERY_TAB },
  {
    id: 'panel.splitRight',
    label: 'Split Right',
    icon: 'splitRight',
    featureId: 'ctx.tab.split',
    targets: EVERY_TAB,
    availability: needsAnotherTab
  },
  {
    id: 'panel.splitDown',
    label: 'Split Down',
    icon: 'splitDown',
    featureId: 'ctx.tab.split',
    targets: EVERY_TAB,
    availability: needsAnotherTab
  },
  {
    id: 'tab.moveToPanel',
    label: 'Move to Panel',
    icon: 'move',
    featureId: 'ctx.tab.moveToPanel',
    targets: EVERY_TAB
  },
  { id: 'panel.rename', label: 'Rename Panel', icon: 'rename', targets: EVERY_TAB },
  {
    id: 'tab.detach',
    label: 'Open in New Window',
    icon: 'detach',
    featureId: 'ctx.tab.detach',
    targets: EVERY_TAB
  },
  // The closes keep their danger styling.
  { id: 'tab.close', label: 'Close Tab', icon: 'close', targets: EVERY_TAB, danger: true },
  {
    id: 'tab.closeOthers',
    label: 'Close Other Tabs',
    icon: 'closeOthers',
    targets: EVERY_TAB,
    danger: true,
    availability: needsAnotherTab
  },
  { id: 'tab.closeAiTabs', label: 'Close AI Tabs', icon: 'ai', targets: EVERY_TAB, danger: true }
];

export const TAB_ACTION_REGISTRY = createActionRegistry(TAB_ACTIONS);
