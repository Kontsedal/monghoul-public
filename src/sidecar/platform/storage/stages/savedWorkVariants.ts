/**
 * Stage 13, `p01-saved-work-variants`: saved work can name a provider other than MongoDB.
 *
 * - `favorite_queries` gains `provider_request` (a provider favourite's native request) and
 *   `provider_view_state`, NULL for every existing favourite.
 * - `tabs` is rebuilt so its type CHECK takes `provider-query`.
 * - `sidebar_tree_nodes` is rebuilt so its node CHECK takes `pinned_resource` (a `provider_pins`
 *   row); MongoDB pins keep `pinned_collection`.
 *
 * No release wrote either new value before, so no row is mapped. The rebuilds keep every row,
 * rowid, value and parent link; each table's indexes come back from their own SQL (every store has
 * them since `v1-baseline`; an index a user dropped stays dropped). The runner turns foreign keys
 * off around the stage and checks them before commit. No earlier stage rebuilds
 * `sidebar_tree_nodes`, so an unknown column inspection kept is carried, and the ledger row names
 * it.
 *
 * The target DDL is frozen here, with its own copy of the tab kinds, so a later stage cannot change
 * this one. The ledger row counts the favourites, tabs and nodes.
 */
import type { Database } from 'bun:sqlite';
import { rebuildTable } from '../rebuildTable';
import type { MigrationStage } from './stage';

/** `tabs` after this stage, as inside `CREATE TABLE tabs (…)`. */
const TABS_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('query', 'markdown', 'json-viewer', 'cluster-monitor', 'user-management', 'database-map', 'provider-query')),
  title TEXT NOT NULL,
  "order" INTEGER NOT NULL DEFAULT 0,
  panel_id TEXT REFERENCES panels(id) ON DELETE SET NULL,
  favorite_id TEXT,
  data TEXT,
  closed_at INTEGER,
  last_active_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
`;

/** `sidebar_tree_nodes` after this stage. */
const NODES_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  section TEXT NOT NULL CHECK(section IN ('favorites', 'pinned', 'connections')),
  node_type TEXT NOT NULL CHECK(node_type IN ('folder', 'connection', 'favorite_query', 'pinned_collection', 'pinned_resource')),
  parent_id TEXT REFERENCES sidebar_tree_nodes(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  name TEXT,
  is_collapsed INTEGER DEFAULT 0,
  item_id TEXT,
  created_at INTEGER NOT NULL
`;

function count(sqlite: Database, table: string): number {
  return (sqlite.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

export const savedWorkVariantsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'p01-saved-work-variants',
  rebuilds: () => ['tabs', 'sidebar_tree_nodes'],
  carries: ['tabs', 'sidebar_tree_nodes'],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('ALTER TABLE favorite_queries ADD COLUMN provider_request TEXT');
    sqlite.exec('ALTER TABLE favorite_queries ADD COLUMN provider_view_state TEXT');
    const tabs = rebuildTable(sqlite, {
      table: 'tabs',
      columnsSql: TABS_COLUMNS_SQL,
      indexes: [],
      carryUnknown: true
    });
    const nodes = rebuildTable(sqlite, {
      table: 'sidebar_tree_nodes',
      columnsSql: NODES_COLUMNS_SQL,
      indexes: [],
      carryUnknown: true
    });
    const carried = [
      ...tabs.carried.map((column) => `tabs.${column}`),
      ...nodes.carried.map((column) => `sidebar_tree_nodes.${column}`)
    ];
    return {
      favorites: count(sqlite, 'favorite_queries'),
      tabs: tabs.rows,
      sidebarNodes: nodes.rows,
      ...(carried.length > 0 ? { carried } : {})
    };
  }
};
