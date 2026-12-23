/**
 * Stage 10, `m07-tabs-drop-page-size`: `tabs` loses `page_size`, which no build reads (page size
 * lives in `tabs.data`; `v1-baseline` keeps the column to reproduce 1.14.1). A rebuild through
 * `rebuildTable.ts` to the frozen DDL below; every other column, value, rowid and index survives.
 * An index on `page_size`, or a `tabs` column no v1 format has, stops startup before the copy. The
 * DDL keeps its own copy of the tab kinds. The ledger row counts the tabs and the non-NULL dropped
 * values.
 */
import type { Database } from 'bun:sqlite';
import { rebuildTable } from '../rebuildTable';
import type { MigrationStage } from './stage';

/** `tabs` after this stage, as inside `CREATE TABLE tabs (…)`. */
const TABS_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('query', 'markdown', 'json-viewer', 'cluster-monitor', 'user-management', 'database-map')),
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

const TABS_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_tabs_panel ON tabs(panel_id)',
  'CREATE INDEX IF NOT EXISTS idx_tabs_type ON tabs(type)',
  'CREATE INDEX IF NOT EXISTS idx_tabs_closed_at ON tabs(closed_at)'
];

function count(sqlite: Database, sql: string): number {
  return (sqlite.query(sql).get() as { n: number }).n;
}

export const tabsDropPageSizeStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm07-tabs-drop-page-size',
  rebuilds: () => ['tabs'],
  drops: { columns: ['tabs.page_size'], tables: [] },
  apply(sqlite) {
    const tabs = count(sqlite, 'SELECT count(*) AS n FROM tabs');
    const droppedValues = count(
      sqlite,
      'SELECT count(*) AS n FROM tabs WHERE page_size IS NOT NULL'
    );
    rebuildTable(sqlite, {
      table: 'tabs',
      columnsSql: TABS_COLUMNS_SQL,
      indexes: TABS_INDEXES,
      consumes: ['page_size']
    });
    return { tabs, droppedValues };
  }
};
