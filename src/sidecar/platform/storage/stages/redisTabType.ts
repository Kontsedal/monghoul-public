/**
 * Stage 21, `sn05-redis-tab-type`: the `tabs` type CHECK takes `redis`, one type for both Redis
 * views (the view is a field of the row's data). No release wrote a `redis` tab before, so no row
 * is mapped. The rebuild keeps every row, rowid, value and index; the runner turns foreign keys off
 * around it (so `tab_results` and `detached_windows` stay) and checks them before commit. An
 * unknown column is carried and named in the ledger row, which counts the tabs. The DDL is frozen
 * here with its own copy of the tab kinds; `redis` goes last, so the head CHECK text equals this
 * one.
 */
import { rebuildTable } from '../rebuildTable';
import type { MigrationStage } from './stage';

/** `tabs` after this stage, as inside `CREATE TABLE tabs (…)`. */
const TABS_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('query', 'markdown', 'json-viewer', 'cluster-monitor', 'user-management', 'database-map', 'provider-query', 'redis')),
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

export const redisTabTypeStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'sn05-redis-tab-type',
  rebuilds: () => ['tabs'],
  carries: ['tabs'],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    const tabs = rebuildTable(sqlite, {
      table: 'tabs',
      columnsSql: TABS_COLUMNS_SQL,
      indexes: [],
      carryUnknown: true
    });
    const carried = tabs.carried.map((column) => `tabs.${column}`);
    return { tabs: tabs.rows, ...(carried.length > 0 ? { carried } : {}) };
  }
};
