/**
 * The head `tabs` table's DDL, which `createTables()` (`schemaSql.ts`) builds.
 *
 * `TAB_TYPE_CHECK` reads `TAB_TYPES` and `STORAGE_ONLY_TAB_TYPES`. SQLite cannot change a
 * `CHECK`, so a new tab type is a new stage that rebuilds the table with `rebuildTable.ts`;
 * `v1-baseline` widens a v1 table to the 1.14.1 types only, from its frozen copy of this DDL.
 *
 * **One of the files in the schema dance.** A new tabs column goes in `TABS_COLUMNS_SQL`, in the
 * Drizzle table in `schema.ts`, and in a new stage.
 */

import { TAB_TYPES } from '@shared/tabTypes';

/**
 * The kinds the store takes before the app has them; none now. A new kind goes last in
 * `TAB_TYPES`, so the CHECK text equals the text of the stage that added it. A kind in both lists
 * fails `savedWorkVariantsStage.unit.test.ts`.
 */
export const STORAGE_ONLY_TAB_TYPES = [] as const;

/** `CHECK(type IN ('query', 'markdown', …))`, built from `TAB_TYPES` and the storage-only kinds. */
const TAB_TYPE_CHECK = `CHECK(type IN (${[...TAB_TYPES, ...STORAGE_ONLY_TAB_TYPES]
  .map((type) => `'${type}'`)
  .join(', ')}))`;

/** The column list of `CREATE TABLE tabs (…)`, without the parentheses. */
export const TABS_COLUMNS_SQL = `
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL ${TAB_TYPE_CHECK},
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

export const TABS_INDEXES_SQL = `
    CREATE INDEX IF NOT EXISTS idx_tabs_panel ON tabs(panel_id);
    CREATE INDEX IF NOT EXISTS idx_tabs_type ON tabs(type);
    CREATE INDEX IF NOT EXISTS idx_tabs_closed_at ON tabs(closed_at);`;
