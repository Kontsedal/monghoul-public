/**
 * Tab and layout builders. The workspace is read through three procedures that must agree:
 * `workspace.getShell` (structure and `tabMeta`), `workspace.get` (the same plus tab bodies,
 * without results) and `tab.get` (one body with its result). `workspace(...)` derives all three
 * from one list, so a story cannot describe a workspace that disagrees with itself. The builder
 * strips `result` from `workspace.get`, so a component that reads a result off the wrong read fails
 * here as in the app.
 */

import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type {
  ClusterMonitorTab,
  DatabaseMapTab,
  ExplainStats,
  JSONViewerTab,
  LayoutNode,
  MarkdownTab,
  Panel,
  QueryResult,
  QueryTab,
  Tab,
  TabMeta,
  TabWithoutResult,
  UserManagementTab,
  Workspace,
  WorkspaceShell
} from '@shared/types';

let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${++sequence}`;

type QueryTabInput = Partial<QueryTab> & { code: string; title: string };

export function queryTab(input: QueryTabInput): QueryTab {
  const tab: QueryTab = {
    id: nextId('tab'),
    type: 'query',
    connectionId: 'conn-prod',
    dbName: 'shop',
    order: 0,
    active: false,
    viewType: 'tree',
    editorMode: 'code',
    /*
     * 35, matching what `queryTab.view.tsx` gives a tab with nothing persisted.
     *
     * Keeping it equal to the real default means a screenshot shows what a user's first tab shows,
     * which is the whole point of these
     * being whole-app scenes. `HERO` overrides it lower still; a story that wants a dragged
     * separator should say so explicitly.
     */
    editorSplitSize: 35,
    pageSize: 50,
    ...input
  };
  return withSource(tab);
}

/**
 * A run's source on a result that names its collection: the app stores it with
 * every run, and a document write goes to it. Without it every edit refuses with "Run the query
 * again to edit", which is how `Marketing/Inline Edit` lost its editor without anyone seeing: the
 * scene's double-click opened a toast, and the pixel baseline was accepted over it. The source is
 * the tab's own profile and database at the profile's revision, and the rows are stored documents.
 */
function withSource(tab: QueryTab): QueryTab {
  const result = tab.result;
  // A `source` key, even an undefined one, is the result's own: `source: undefined` stands for a
  // result stored before 2.0, which has none.
  if (!result?.collectionName || 'source' in result) return tab;
  return {
    ...tab,
    result: {
      ...result,
      source: {
        connectionId: tab.connectionId,
        database: tab.dbName,
        operationId: `op-${tab.id}`,
        configRevision: 1,
        documents: true
      }
    }
  };
}

export function markdownTab(
  input: Partial<MarkdownTab> & { title: string; content: string }
): MarkdownTab {
  return { id: nextId('tab'), type: 'markdown', order: 0, active: false, ...input };
}

/** A PostgreSQL draft on the `Analytics` profile's `warehouse` database. */
export function providerQueryTab(
  input: Partial<ProviderQueryTab> & { title: string; text: string }
): ProviderQueryTab {
  const { text, ...rest } = input;
  return {
    id: nextId('tab'),
    type: 'provider-query',
    order: 0,
    active: false,
    connectionId: 'conn-analytics',
    providerId: 'postgresql',
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'warehouse',
      schema: 'sales',
      text,
      parameters: []
    },
    requestRevision: 1,
    resultLimit: 1000,
    view: 'table',
    table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
    ...rest
  };
}

export function jsonViewerTab(
  input: Partial<JSONViewerTab> & { title: string; content: string }
): JSONViewerTab {
  return { id: nextId('tab'), type: 'json-viewer', order: 0, active: false, ...input };
}

export function clusterMonitorTab(input: Partial<ClusterMonitorTab> = {}): ClusterMonitorTab {
  return {
    id: nextId('tab'),
    type: 'cluster-monitor',
    title: 'Cluster · Production',
    connectionId: 'conn-prod',
    pollIntervalMs: 5000,
    order: 0,
    active: false,
    ...input
  };
}

export function databaseMapTab(input: Partial<DatabaseMapTab> = {}): DatabaseMapTab {
  return {
    id: nextId('tab'),
    type: 'database-map',
    title: 'Map: shop',
    connectionId: 'conn-prod',
    dbName: 'shop',
    order: 0,
    active: false,
    ...input
  };
}

export function userManagementTab(input: Partial<UserManagementTab> = {}): UserManagementTab {
  return {
    id: nextId('tab'),
    type: 'user-management',
    title: 'Users · Production',
    connectionId: 'conn-prod',
    order: 0,
    active: false,
    ...input
  };
}

/**
 * A finished run: rows and timings, plus what the story needs. No default `explainStats`: a default
 * `IXSCAN _id_` would name the wrong index for most queries; a story that shows the header passes
 * its own (`ixscan`, `collscan`). Pass `collectionName` when the story needs editing: `isEditable`
 * requires it, so without it a scene finds no `.tv-cell--editable` cell. It is not defaulted
 * because an aggregation across collections has none.
 */
export function result(value: unknown, overrides: Partial<QueryResult> = {}): QueryResult {
  return {
    value: value as QueryResult['value'],
    executedAt: '2026-10-31T09:59:22.104Z',
    executionTimeMs: 14,
    connectionTimeMs: 2,
    resultLimit: 1000,
    hasMore: false,
    ...overrides
  };
}

/**
 * The plan badge for a query an index could serve.
 *
 * `indexName` has to name an index that exists on the collection in `fixtures/connections.ts`,
 * and one whose key the query's own filter or sort can be read by. A badge naming an index that
 * could not have run the query is staged data, which is why `result()` supplies no badge of its
 * own.
 */
export function ixscan(indexName: string, count: number): ExplainStats {
  return {
    docsExamined: count,
    keysExamined: count,
    nReturned: count,
    executionTimeMs: 14,
    planSummary: 'IXSCAN',
    indexName
  };
}

/**
 * The plan badge for a query no index could serve, so no index is named.
 *
 * `docsExamined` is the whole collection, because that is what a scan reads. Pass the fixture
 * collection's `documentCount` from `fixtures/connections.ts`; it defaults to the returned count
 * for a fixture whose collection has no size.
 */
export function collscan(count: number, docsExamined = count): ExplainStats {
  return {
    docsExamined,
    keysExamined: 0,
    nReturned: count,
    executionTimeMs: 14,
    planSummary: 'COLLSCAN'
  };
}

/** A run still in flight — the result pane's busy state. */
// The run started a few seconds before the scene loads: the timer counts from the real clock, so a
// fixed date made every running scene read millions of seconds.
export function running(startedAt = new Date(Date.now() - 4_000).toISOString()): QueryResult {
  return { executing: true, startedAt };
}

/** A run that failed — the result pane's error state. */
export function failed(error: string): QueryResult {
  return { error, executedAt: '2026-10-31T09:59:22.104Z', executionTimeMs: 8 };
}

export type PanelSpec = {
  id: string;
  name?: string;
  tabs: Tab[];
  /** Defaults to the first tab. */
  activeTabId?: string;
};

export function panel(
  id: string,
  tabs: Tab[],
  options: Omit<PanelSpec, 'id' | 'tabs'> = {}
): PanelSpec {
  return { id, tabs, ...options };
}

export type WorkspaceFixture = {
  shell: WorkspaceShell;
  workspace: Workspace;
  /** With results — what `tab.get` answers. */
  tabs: Tab[];
  /** For `tab.get`, which is keyed by id. */
  byId: Record<string, Tab>;
};

export type WorkspaceOptions = {
  /** Omit for a single panel. With two or more panels this decides how they divide the space. */
  direction?: 'horizontal' | 'vertical';
  /** Percentages, one per panel. Defaults to an even split. */
  sizes?: number[];
  activePanelId?: string;
  /**
   * Rows of panel ids, for a nested split (a vertical split of horizontal splits), which the app's
   * recursive layout already supports.
   *
   *   grid: [['a', 'b'], ['c', 'd']]   two rows of two
   *
   * Every panel passed to `workspace()` must appear once. `direction` and `sizes` are ignored when
   * this is set.
   */
  grid?: string[][];
};

export function workspace(panels: PanelSpec[], options: WorkspaceOptions = {}): WorkspaceFixture {
  const allTabs: Tab[] = [];
  const panelMap: Record<string, Panel> = {};
  const tabMeta: Record<string, TabMeta> = {};

  for (const spec of panels) {
    const tabIds = spec.tabs.map((tab) => tab.id);
    const activeTabId = spec.activeTabId ?? tabIds[0];

    panelMap[spec.id] = {
      id: spec.id,
      ...(spec.name ? { name: spec.name } : {}),
      tabIds,
      ...(activeTabId ? { activeTabId } : {})
    };

    spec.tabs.forEach((tab, index) => {
      const placed: Tab = {
        ...tab,
        panelId: spec.id,
        order: index,
        active: tab.id === activeTabId
      };
      allTabs.push(placed);
      tabMeta[placed.id] = {
        type: placed.type,
        title: placed.title,
        ...('connectionId' in placed ? { connectionId: placed.connectionId } : {}),
        ...('origin' in placed && placed.origin ? { origin: placed.origin } : {})
      };
    });
  }

  const layout = buildLayout(panels, options);
  const activePanelId = options.activePanelId ?? panels[0]?.id;

  const shell: WorkspaceShell = {
    windows: [{ id: 'main', type: 'main', layout }],
    panels: panelMap,
    version: 1,
    tabMeta,
    ...(activePanelId ? { activePanelId } : {})
  };

  return {
    shell,
    workspace: {
      windows: shell.windows,
      panels: panelMap,
      tabs: Object.fromEntries(allTabs.map((tab) => [tab.id, withoutResult(tab)])),
      version: 1,
      ...(activePanelId ? { activePanelId } : {})
    },
    tabs: allTabs,
    byId: Object.fromEntries(allTabs.map((tab) => [tab.id, tab]))
  };
}

function buildLayout(panels: PanelSpec[], options: WorkspaceOptions): LayoutNode {
  const first = panels[0];
  if (!first) throw new Error('a workspace needs at least one panel');

  if (options.grid) {
    const listed = options.grid.flat();
    const known = new Set(panels.map((p) => p.id));
    for (const id of listed) {
      if (!known.has(id)) throw new Error(`grid names panel "${id}", which the workspace has no`);
    }
    if (listed.length !== panels.length) {
      throw new Error(
        `grid places ${listed.length} panels but the workspace has ${panels.length}. ` +
          'Every panel has to appear in the grid exactly once.'
      );
    }
    const rows = options.grid.map((row) => rowLayout(row));
    const evenRow = Math.round(100 / rows.length);
    return rows.length === 1
      ? rows[0]!
      : { type: 'split', direction: 'vertical', children: rows, sizes: rows.map(() => evenRow) };
  }

  if (panels.length === 1) return { type: 'panel', panelId: first.id };

  const even = Math.round(100 / panels.length);
  return {
    type: 'split',
    direction: options.direction ?? 'horizontal',
    children: panels.map((spec) => ({ type: 'panel' as const, panelId: spec.id })),
    sizes: options.sizes ?? panels.map(() => even)
  };
}

function rowLayout(ids: string[]): LayoutNode {
  const only = ids[0];
  if (!only) throw new Error('a grid row needs at least one panel');
  if (ids.length === 1) return { type: 'panel', panelId: only };
  const even = Math.round(100 / ids.length);
  return {
    type: 'split',
    direction: 'horizontal',
    children: ids.map((panelId) => ({ type: 'panel' as const, panelId })),
    sizes: ids.map(() => even)
  };
}

/**
 * `Omit<Tab, 'result'>` distributes over the union in the type; at runtime the key has to
 * actually go, because `'result' in tab` is how some call sites decide whether one was loaded.
 */
function withoutResult(tab: Tab): TabWithoutResult {
  const { result: _result, ...rest } = tab as QueryTab;
  return rest as TabWithoutResult;
}
