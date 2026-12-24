/**
 * Central registry of UI features the debloater can hide, for the toggle UI (AppMenuDrawer) and the
 * render-site guards. IDs are stable and namespaced, and not menu-item ids: one feature can cover
 * several items (`import-database` and `import-collection` both carry `ctx.sidebar.import`). One id
 * hides the feature on every engine that has it; `engines` lets the Interface page tag and filter
 * rows. Default is visible: the stored map holds only explicit `false`, so new features appear
 * automatically.
 */

export type FeatureGroup =
  'Footer' | 'Sidebar' | 'Result views' | 'Result header' | 'Query toolbar' | 'Right-click menus';

/** The engines a feature can name, in the order the Interface page lists them. */
export type EngineId = 'mongodb' | 'postgresql' | 'clickhouse' | 'sqlite' | 'redis';

export const ENGINES: ReadonlyArray<{ id: EngineId; label: string }> = [
  { id: 'mongodb', label: 'MongoDB' },
  { id: 'postgresql', label: 'PostgreSQL' },
  { id: 'clickhouse', label: 'ClickHouse' },
  { id: 'sqlite', label: 'SQLite' },
  { id: 'redis', label: 'Redis' }
];

/** The three SQL engines, which the Interface page tags as one "SQL". */
const SQL_ENGINES: readonly EngineId[] = ['postgresql', 'clickhouse', 'sqlite'];

export interface FeatureDef {
  id: string;
  label: string;
  description?: string;
  group: FeatureGroup;
  /** Optional sub-grouping inside a group (organizes the long context-menu list). */
  subgroup?: string;
  /** The engines that have this feature; absent means every engine. */
  engines?: readonly EngineId[];
}

/** What the Interface page shows: every row, or one engine's rows and the rows of all engines. */
export type EngineFilter = EngineId | 'all';

/** Whether a feature's row shows under an engine filter. */
export function featureShownFor(feature: FeatureDef, filter: EngineFilter): boolean {
  return filter === 'all' || feature.engines === undefined || feature.engines.includes(filter);
}

/**
 * A row's engine tags: none for a feature of every engine, one "SQL" for the three SQL engines,
 * else each engine's name.
 */
export function engineTags(engines: readonly EngineId[] | undefined): string[] {
  if (engines === undefined) return [];
  const sql = SQL_ENGINES.every((id) => engines.includes(id));
  const tags: string[] = [];
  for (const { id, label } of ENGINES) {
    if (!engines.includes(id)) continue;
    if (sql && SQL_ENGINES.includes(id)) {
      if (!tags.includes('SQL')) tags.push('SQL');
    } else tags.push(label);
  }
  return tags;
}

/** Chart is the one view that may NOT be the sole remaining result view. */
export const CHART_VIEW_FEATURE_ID = 'result.view.chart';

/** Feature id for a result ViewType (mirrors the ViewType string value). */
export function resultViewFeatureId(viewType: string): string {
  return `result.view.${viewType}`;
}

/**
 * The views of a result that the debloater leaves on, in their order. When none is left, or only
 * Chart, the result keeps `fallback`, because a result must have a view that is not a chart.
 * MongoDB's results, SQL's and the Redis console's use it.
 */
export function visibleResultViews<T extends string>(
  all: readonly T[],
  isVisible: (featureId: string) => boolean,
  fallback: T
): T[] {
  const visible = all.filter((view) => isVisible(resultViewFeatureId(view)));
  const onlyChart =
    visible.length > 0 &&
    visible.every((view) => resultViewFeatureId(view) === CHART_VIEW_FEATURE_ID);
  if (visible.length === 0 || onlyChart) {
    return visible.includes(fallback) ? visible : [fallback, ...visible];
  }
  return visible;
}

/** Display order + a one-line "where does this live" hint shown under each group header. */
export const FEATURE_GROUPS: Array<{ group: FeatureGroup; description: string }> = [
  { group: 'Footer', description: 'Buttons in the bottom status bar' },
  { group: 'Sidebar', description: 'Sections of the left sidebar' },
  { group: 'Result views', description: 'View-mode tabs in query results' },
  { group: 'Result header', description: 'The bar above query results' },
  { group: 'Query toolbar', description: 'Buttons in the query editor toolbar' },
  {
    group: 'Right-click menus',
    description: 'Actions in right-click (context) menus, grouped by where you click'
  }
];

const MONGODB: readonly EngineId[] = ['mongodb'];
const MONGODB_SQL: readonly EngineId[] = ['mongodb', ...SQL_ENGINES];
const SQL: readonly EngineId[] = SQL_ENGINES;

export const FEATURE_REGISTRY: FeatureDef[] = [
  // The id stays `footer.taskProgress` although the feature is `currentOperations`:
  // the persisted map keys hidden features by id, so renaming one silently re-shows the
  // indicator for every user who had hidden it.
  { id: 'footer.taskProgress', label: 'Current operations', group: 'Footer' },
  { id: 'footer.hotkeys', label: 'Hotkeys button', group: 'Footer' },
  { id: 'footer.themeSelector', label: 'Theme selector', group: 'Footer' },
  {
    id: 'footer.zoom',
    label: 'Zoom control',
    description: 'When hidden, zoom stays on its keyboard shortcuts and ctrl+scroll.',
    group: 'Footer'
  },
  { id: 'footer.logs', label: 'Logs button', group: 'Footer' },
  { id: 'footer.mcp', label: 'AI button', group: 'Footer' },

  { id: 'sidebar.favorites', label: 'Favorite Queries section', group: 'Sidebar' },
  { id: 'sidebar.pinned', label: 'Pinned section', group: 'Sidebar' },
  { id: 'sidebar.newFolder', label: '“New folder” button', group: 'Sidebar' },
  { id: 'sidebar.rowRefresh', label: '“Refresh” button on tree rows', group: 'Sidebar' },

  // ── Result views (≥1 non-chart view always stays enabled; a SQL or Redis result whose
  //    views are all hidden keeps one, Table when it has one, through `visibleResultViews`) ───
  {
    id: 'result.view.tree',
    label: 'Tree view',
    group: 'Result views',
    engines: ['mongodb', 'redis']
  },
  { id: 'result.view.table', label: 'Table view', group: 'Result views' },
  {
    id: 'result.view.advanced_explain',
    label: 'Explain view',
    group: 'Result views',
    engines: MONGODB_SQL
  },
  { id: 'result.view.chart', label: 'Chart view', group: 'Result views' },
  { id: 'result.view.raw', label: 'Raw / JSON view', group: 'Result views' },
  { id: 'result.view.visual', label: 'Visual view', group: 'Result views', engines: MONGODB },

  // A SQL result's paging is in its header, so the whole header hides on MongoDB only.
  {
    id: 'resultHeader',
    label: 'Entire result header',
    group: 'Result header',
    engines: MONGODB
  },
  { id: 'resultHeader.viewSwitch', label: 'View switcher', group: 'Result header' },
  { id: 'resultHeader.stats', label: 'Result count & timing', group: 'Result header' },
  { id: 'resultHeader.export', label: 'Export button', group: 'Result header' },
  { id: 'resultHeader.fullscreen', label: 'Fullscreen button', group: 'Result header' },
  // The Redis console's header pages nothing, and the inspector's Load more is its own button.
  {
    id: 'resultHeader.loadMore',
    label: '“Load more” bar',
    description: 'On SQL, the bar with Previous rows and Next rows.',
    group: 'Result header',
    engines: MONGODB_SQL
  },

  { id: 'editor.explain', label: 'Explain button', group: 'Query toolbar', engines: MONGODB_SQL },
  {
    id: 'editor.selectors',
    label: 'Connection, database & schema selectors',
    group: 'Query toolbar'
  },
  {
    id: 'editor.dateHelper',
    label: 'Date helper button',
    group: 'Query toolbar',
    engines: MONGODB_SQL
  },
  {
    id: 'editor.aggregationBuilder',
    label: 'Aggregation builder toggle',
    group: 'Query toolbar',
    engines: MONGODB
  },
  { id: 'editor.favorites', label: 'Save to favorites button', group: 'Query toolbar' },

  // `engineCoverage.client.test.ts` checks each `engines` here against the sidebar actions that carry
  // the id.
  {
    id: 'ctx.sidebar.import',
    label: 'Import',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree'
  },
  {
    id: 'ctx.sidebar.export',
    label: 'Export',
    description: 'Also the Export button of the Redis key browser.',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree'
  },
  {
    id: 'ctx.sidebar.generateData',
    label: 'Generate data',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: MONGODB_SQL
  },
  {
    id: 'ctx.sidebar.analyzeSchema',
    label: 'Schema',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: MONGODB_SQL
  },
  {
    id: 'ctx.sidebar.stats',
    label: 'Calculate size / stats',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: MONGODB
  },
  {
    id: 'ctx.sidebar.createIndex',
    label: 'Create index',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: MONGODB_SQL
  },
  {
    id: 'ctx.sidebar.createTable',
    label: 'Create table, add column, table like this',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: SQL
  },
  {
    id: 'ctx.sidebar.hide',
    label: 'Hide in the tree',
    description: 'Show Again stays, so a hidden row can always come back.',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: ['mongodb', 'postgresql', 'clickhouse']
  },
  {
    id: 'ctx.sidebar.copyDdl',
    label: 'Copy DDL',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: SQL
  },
  {
    id: 'ctx.sidebar.copyAs',
    label: 'Copy as SELECT, INSERT, UPDATE',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: SQL
  },
  {
    id: 'ctx.sidebar.maintenance',
    label: 'Maintenance (Analyze, Vacuum, Optimize)',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: SQL
  },
  {
    id: 'ctx.sidebar.validation',
    label: 'Validation rules',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: MONGODB
  },
  {
    id: 'ctx.sidebar.pin',
    label: 'Pin / unpin',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree'
  },
  {
    id: 'ctx.sidebar.snippets',
    label: 'Snippets',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: MONGODB
  },
  {
    id: 'ctx.sidebar.clusterMonitor',
    label: 'Cluster Monitor',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: ['mongodb', 'postgresql', 'clickhouse', 'redis']
  },
  {
    id: 'ctx.sidebar.databaseMap',
    label: 'Database Map',
    group: 'Right-click menus',
    subgroup: 'Sidebar tree',
    engines: MONGODB_SQL
  },

  { id: 'ctx.tab.clone', label: 'Clone tab', group: 'Right-click menus', subgroup: 'Query tabs' },
  {
    id: 'ctx.tab.split',
    label: 'Split right / down',
    group: 'Right-click menus',
    subgroup: 'Query tabs'
  },
  {
    id: 'ctx.tab.moveToPanel',
    label: 'Move to panel',
    group: 'Right-click menus',
    subgroup: 'Query tabs'
  },
  { id: 'ctx.tab.detach', label: 'Detach tab', group: 'Right-click menus', subgroup: 'Query tabs' },
  {
    id: 'ctx.tab.reveal',
    label: 'Reveal in sidebar',
    group: 'Right-click menus',
    subgroup: 'Query tabs'
  },

  {
    id: 'ctx.result.copyExtras',
    label: 'Copy key / path / column name',
    group: 'Right-click menus',
    subgroup: 'Results'
  },
  {
    id: 'ctx.result.filterByValue',
    label: 'Filter by value',
    description: 'On SQL also Exclude This Value and the Sort Query rows.',
    group: 'Right-click menus',
    subgroup: 'Results',
    engines: MONGODB_SQL
  },
  {
    id: 'ctx.result.unsetField',
    label: 'Unset field',
    group: 'Right-click menus',
    subgroup: 'Results',
    engines: MONGODB_SQL
  },
  {
    id: 'ctx.result.editField',
    label: 'Edit field (modal / tab)',
    group: 'Right-click menus',
    subgroup: 'Results',
    engines: MONGODB
  },
  {
    id: 'ctx.result.cloneInsert',
    label: 'Clone / insert document or row',
    group: 'Right-click menus',
    subgroup: 'Results',
    engines: MONGODB_SQL
  },
  {
    id: 'ctx.result.showDiff',
    label: 'Show diff',
    group: 'Right-click menus',
    subgroup: 'Results'
  },
  {
    id: 'ctx.result.setDefaultView',
    label: 'Set default view',
    group: 'Right-click menus',
    subgroup: 'Results',
    engines: MONGODB
  },
  {
    id: 'ctx.result.relationship',
    label: 'Confirm reference / not a reference / add relationship',
    description: 'Show Referenced Document stays, because it is the link the row already shows.',
    group: 'Right-click menus',
    subgroup: 'Results',
    engines: MONGODB_SQL
  },

  {
    id: 'ctx.redis.copyBase64',
    label: 'Copy name as Base64',
    group: 'Right-click menus',
    subgroup: 'Redis keys',
    engines: ['redis']
  },
  {
    id: 'ctx.redis.deleteMatching',
    label: 'Delete keys matching pattern',
    group: 'Right-click menus',
    subgroup: 'Redis keys',
    engines: ['redis']
  }
];
