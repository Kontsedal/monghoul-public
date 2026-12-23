/**
 * The 1.14.1 launch, frozen: `createTables`, `migrateSchema` and the tabs rebuild as tag v1.14.1
 * ships them.
 *
 * The v2 store replaces `migrateSchema` with explicit stages and changes `schemaSql.ts` and
 * `tabsTable.ts`. The v1 characterization tests (`tests/unit/v1StoreFixtures.test.ts`) must still
 * open a store the way 1.14.1 opens it, so they launch through this copy and not through
 * `src/sidecar/platform/storage/`. This file is a permanent test helper. Do not change it when the
 * app code changes.
 *
 * Each declaration after the imports and the two constants below is a verbatim copy of a
 * declaration in one of the files in `V1_LAUNCH_SOURCES`, at tag `V1_LAUNCH_TAG`, with its doc
 * comment. Only the imports differ. The test "the frozen 1.14.1 launch matches tag v1.14.1 byte for
 * byte" reads each file from the tag, compares its SHA-256 with the hash below, and compares each
 * declaration here with the one in the tag, character for character.
 *
 * Two of the files are outside `platform/storage/`. The launch writes their values into the
 * store, so they are copied too: `TAB_TYPES` sets the tabs `CHECK`, and `defaultMCPScope` is the
 * scope that `backfillAbsentMCPScope` writes. A later tab kind or a later default scope must not
 * change what this launch does. `logger` comes from the app, because the launch only reports
 * through it and writes nothing with it.
 */
import type { Database } from 'bun:sqlite';
import { logger } from '@sidecar/platform/logger';

/** The release whose launch this file freezes. */
export const V1_LAUNCH_TAG = 'v1.14.1';

/** The source files at `V1_LAUNCH_TAG`, their SHA-256, and the declarations copied from each. */
export const V1_LAUNCH_SOURCES = [
  {
    path: 'src/shared/tabTypes.ts',
    sha256: 'd4e60de2e1b2d95a7bd026a0674cd398af9fd437d3939b1f63222ece1eda110c',
    declarations: ['TAB_TYPES']
  },
  {
    path: 'src/shared/mcpScope.ts',
    sha256: 'f9cbf39f145b8b87163396a862cb55702a817a43c839a0898bf9b373006e4d7a',
    declarations: ['MCPScopeConnection', 'MCPScope', 'defaultMCPScope']
  },
  {
    path: 'src/main/platform/storage/tabsTable.ts',
    sha256: 'c5f235012e96333b29db23e2d8e3066ec0588ccb50b3761737691a5b52a39d17',
    declarations: [
      'TAB_TYPE_CHECK',
      'TABS_COLUMNS_SQL',
      'TABS_INDEXES_SQL',
      'columnsOf',
      'tabsTableAcceptsEveryType',
      'rebuildTabsTable',
      'rebuildTabsTableForNewTypes'
    ]
  },
  {
    path: 'src/main/platform/storage/schemaSql.ts',
    sha256: 'a8a4f901b16ddd482d1038912fe3d60af84b866eb19530c54d9faad7bcc00a39',
    declarations: ['createTables']
  },
  {
    path: 'src/main/platform/storage/migrations.ts',
    sha256: '6b6000c364362568e61fd4949031de015fa22368cd73ba4e07ab304019f530dc',
    declarations: ['backfillAbsentMCPScope', 'migrateSchema']
  }
] as const;

// Copied verbatim from tag v1.14.1, in the order of `V1_LAUNCH_SOURCES`. Do not edit.

/**
 * Every tab type, once.
 *
 * `TabType`, the Drizzle enum on `tabs.type` (`src/main/platform/storage/schema.ts`) and the raw
 * `CHECK` on the same column (`src/main/platform/storage/tabsTable.ts`) all read this tuple. They
 * were three hand-written lists before, and a type added to one and not the others made the new
 * tab fail to save.
 *
 * A value added here makes the next launch rebuild the tabs table, because SQLite cannot alter a
 * `CHECK`. `rebuildTabsTableForNewTypes` does that and copies every column across.
 */
export const TAB_TYPES = [
  'query',
  'markdown',
  'json-viewer',
  'cluster-monitor',
  'user-management',
  'database-map'
] as const;

export interface MCPScopeConnection {
  connectionId: string;
  /** `null` or absent allows every database in the connection. */
  databases?: string[] | null;
}

export interface MCPScope {
  mode: 'all' | 'selected';
  connections: MCPScopeConnection[];
}

export function defaultMCPScope(): MCPScope {
  return { mode: 'all', connections: [] };
}

/** `CHECK(type IN ('query', 'markdown', …))`, built from `TAB_TYPES`. */
export const TAB_TYPE_CHECK = `CHECK(type IN (${TAB_TYPES.map((type) => `'${type}'`).join(', ')}))`;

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
      page_size INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    `;

export const TABS_INDEXES_SQL = `
    CREATE INDEX IF NOT EXISTS idx_tabs_panel ON tabs(panel_id);
    CREATE INDEX IF NOT EXISTS idx_tabs_type ON tabs(type);
    CREATE INDEX IF NOT EXISTS idx_tabs_closed_at ON tabs(closed_at);`;

function columnsOf(sqlite: Database, table: string): string[] {
  return (sqlite.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (column) => column.name
  );
}

/** True when the stored `tabs` table accepts every value in `TAB_TYPES`. */
export function tabsTableAcceptsEveryType(sqlite: Database): boolean {
  const definition = sqlite
    .query("SELECT sql FROM sqlite_master WHERE type='table' AND name='tabs'")
    .get() as { sql: string } | null;
  if (!definition?.sql) return true;
  return TAB_TYPES.every((type) => definition.sql.includes(`'${type}'`));
}

/**
 * Rebuild `tabs` from `TABS_COLUMNS_SQL`, keeping every row and every column the old table and
 * the new one share. A column the old table lacks comes up empty, the same as an `ALTER TABLE
 * ADD COLUMN` would leave it.
 *
 * `tab_results` and `detached_windows` reference `tabs(id) ON DELETE CASCADE`, so foreign keys
 * are off for the swap: a `DROP TABLE tabs` with them on would delete every stored result and
 * every detached window's bounds.
 * `PRAGMA foreign_keys` can only be toggled outside a transaction.
 */
export function rebuildTabsTable(sqlite: Database): void {
  sqlite.exec('PRAGMA foreign_keys=OFF');
  sqlite.exec('BEGIN');
  try {
    sqlite.exec(`CREATE TABLE tabs_new (${TABS_COLUMNS_SQL});`);
    const kept = new Set(columnsOf(sqlite, 'tabs'));
    const copied = columnsOf(sqlite, 'tabs_new')
      .filter((column) => kept.has(column))
      .map((column) => `"${column}"`)
      .join(', ');
    sqlite.exec(`
      INSERT INTO tabs_new (${copied}) SELECT ${copied} FROM tabs;
      DROP TABLE tabs;
      ALTER TABLE tabs_new RENAME TO tabs;
      ${TABS_INDEXES_SQL}
    `);
    sqlite.exec('COMMIT');
  } catch (err) {
    sqlite.exec('ROLLBACK');
    throw err;
  } finally {
    sqlite.exec('PRAGMA foreign_keys=ON');
  }
}

/**
 * Rebuild `tabs` when its stored `CHECK` rejects a type in `TAB_TYPES`. Idempotent: once the
 * table accepts every type this is one `sqlite_master` read.
 *
 * @returns true when it rebuilt the table.
 */
export function rebuildTabsTableForNewTypes(sqlite: Database): boolean {
  if (tabsTableAcceptsEveryType(sqlite)) return false;
  rebuildTabsTable(sqlite);
  logger.info({ tabTypes: TAB_TYPES }, 'Rebuilt the tabs table to accept every tab type');
  return true;
}

/** Create every table and index, if it is not already there. */
export function createTables(sqlite: Database): void {
  sqlite.exec(`
    -- Workspace table
    CREATE TABLE IF NOT EXISTS workspace (
      id INTEGER PRIMARY KEY DEFAULT 1,
      layout TEXT NOT NULL,
      active_panel_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Panels table
    CREATE TABLE IF NOT EXISTS panels (
      id TEXT PRIMARY KEY,
      name TEXT,
      active_tab_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Tabs table — type-specific fields in JSON data column
    CREATE TABLE IF NOT EXISTS tabs (${TABS_COLUMNS_SQL});

    -- Tab results table (1:1 with tabs, separated to avoid loading large results)
    CREATE TABLE IF NOT EXISTS tab_results (
      tab_id TEXT PRIMARY KEY,
      result TEXT,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
    );

    -- Detached windows table
    CREATE TABLE IF NOT EXISTS detached_windows (
      id TEXT PRIMARY KEY,
      tab_id TEXT NOT NULL UNIQUE,
      bounds TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
    );

    -- Connections table — auth/filter/protection in JSON blobs
    CREATE TABLE IF NOT EXISTS connections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      uri TEXT NOT NULL,
      color TEXT,
      timeout INTEGER,
      sort_order INTEGER NOT NULL DEFAULT 0,
      connection_mode TEXT CHECK(connection_mode IN ('uri', 'form')),
      host TEXT,
      port INTEGER,
      default_database TEXT,
      connection_type TEXT CHECK(connection_type IN ('direct', 'replica-set')),
      replica_set_name TEXT,
      read_preference TEXT CHECK(read_preference IN ('primary', 'primaryPreferred', 'secondary', 'secondaryPreferred', 'nearest')),
      result_cap INTEGER,
      auto_explain INTEGER,
      auto_run_on_open INTEGER,
      auth_config TEXT,
      ssh_config TEXT,
      ssl_config TEXT,
      filter_config TEXT,
      write_protection TEXT,
      atlas_config TEXT,
      server_version TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Databases table — stats in JSON blob
    CREATE TABLE IF NOT EXISTS databases (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      name TEXT NOT NULL,
      stats TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
      UNIQUE(connection_id, name)
    );

    -- Collections table — stats/schema/validation in JSON blobs
    CREATE TABLE IF NOT EXISTS collections (
      id TEXT PRIMARY KEY,
      database_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'collection',
      stats TEXT,
      schema TEXT,
      validation TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (database_id) REFERENCES databases(id) ON DELETE CASCADE,
      UNIQUE(database_id, name)
    );

    -- Indexes table — properties/stats in JSON blobs
    CREATE TABLE IF NOT EXISTS indexes (
      id TEXT PRIMARY KEY,
      collection_id TEXT NOT NULL,
      name TEXT NOT NULL,
      keys TEXT NOT NULL,
      properties TEXT,
      stats TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE,
      UNIQUE(collection_id, name)
    );

    -- Favorite queries table
    CREATE TABLE IF NOT EXISTS favorite_queries (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'query',
      name TEXT NOT NULL,
      connection_id TEXT,
      db_name TEXT,
      code TEXT NOT NULL,
      description TEXT,
      last_used_at INTEGER,
      sort_order INTEGER NOT NULL DEFAULT 0,
      view_type TEXT,
      pinned_columns TEXT,
      read_preference TEXT,
      chart_config TEXT,
      table_config TEXT,
      page_size INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
    );

    -- Pinned collections table
    CREATE TABLE IF NOT EXISTS pinned_collections (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      db_name TEXT NOT NULL,
      collection_name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
      UNIQUE(connection_id, db_name, collection_name)
    );

    -- Themes table
    CREATE TABLE IF NOT EXISTS themes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      config TEXT NOT NULL,
      is_built_in INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- UI State table (singleton)
    CREATE TABLE IF NOT EXISTS ui_state (
      id INTEGER PRIMARY KEY DEFAULT 1,
      sidebar_width INTEGER DEFAULT 20,
      sidebar_visible INTEGER DEFAULT 1,
      expanded_tree_items TEXT,
      collapsed_sections TEXT,
      main_window_bounds TEXT,
      active_theme_id TEXT,
      log_retention_limit INTEGER DEFAULT 500,
      log_response_mode TEXT DEFAULT 'stripped',
      log_response_max_size_kb INTEGER DEFAULT 10,
      telemetry_enabled INTEGER DEFAULT 1,
      installed_at INTEGER,
      launch_count INTEGER DEFAULT 0,
      last_version TEXT,
      session_started_at INTEGER,
      session_ended_at INTEGER,
      session_version TEXT,
      tips_enabled INTEGER DEFAULT 1,
      auto_update_enabled INTEGER DEFAULT 1,
      dismissed_tips TEXT,
      device_id TEXT,
      secret_key_id TEXT,
      secrets_migrated_at INTEGER,
      date_display_format TEXT DEFAULT 'iso',
      keybinding_overrides TEXT,
      updated_at INTEGER NOT NULL
    );

    -- Operation logs table
    CREATE TABLE IF NOT EXISTS operation_logs (
      id TEXT PRIMARY KEY,
      operation_type TEXT NOT NULL CHECK(operation_type IN ('query', 'export', 'import', 'rename', 'copy', 'delete', 'create', 'other')),
      connection_id TEXT,
      connection_name TEXT,
      db_name TEXT,
      collection_name TEXT,
      query_code TEXT,
      query_response TEXT,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('success', 'error', 'cancelled')),
      error TEXT,
      result_metadata TEXT,
      origin TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE SET NULL
    );

    -- MCP Settings table (singleton)
    CREATE TABLE IF NOT EXISTS mcp_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 0,
      token TEXT NOT NULL DEFAULT '',
      review_mode_enabled INTEGER NOT NULL DEFAULT 0,
      port INTEGER NOT NULL DEFAULT 27320,
      scope TEXT,
      tool_policy TEXT,
      activity_args_mode TEXT,
      blocked_categories TEXT,
      blocked_tools TEXT,
      skip_query_tabs INTEGER,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    -- MCP activity table (persistent audit trail of AI tool calls).
    -- No CHECK constraints and no foreign key on connection_id — see schema.ts for why
    -- (growing vocabularies SQLite cannot ALTER; "connection not found" must be recordable).
    CREATE TABLE IF NOT EXISTS mcp_activity (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      tool_name TEXT,
      session_id TEXT,
      client_name TEXT,
      client_version TEXT,
      risk_class TEXT,
      connection_id TEXT,
      connection_name TEXT,
      db_name TEXT,
      args_summary TEXT,
      args_full TEXT,
      outcome TEXT NOT NULL,
      error TEXT,
      approval_decision TEXT,
      approval_decided_at INTEGER,
      approval_latency_ms INTEGER,
      duration_ms INTEGER,
      operation_log_id TEXT,
      tab_id TEXT,
      -- Epoch MILLISECONDS, unlike every other created_at in this file (whole seconds) -- see schema.ts
      created_at INTEGER NOT NULL
    );

    -- Sidebar tree nodes table
    CREATE TABLE IF NOT EXISTS sidebar_tree_nodes (
      id TEXT PRIMARY KEY,
      section TEXT NOT NULL CHECK(section IN ('favorites', 'pinned', 'connections')),
      node_type TEXT NOT NULL CHECK(node_type IN ('folder', 'connection', 'favorite_query', 'pinned_collection')),
      parent_id TEXT REFERENCES sidebar_tree_nodes(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      name TEXT,
      is_collapsed INTEGER DEFAULT 0,
      item_id TEXT,
      created_at INTEGER NOT NULL
    );

    -- License table (singleton)
    CREATE TABLE IF NOT EXISTS license (
      id INTEGER PRIMARY KEY DEFAULT 1,
      tier TEXT NOT NULL DEFAULT 'free',
      license_key TEXT,
      subscription_id TEXT,
      account_id TEXT,
      customer_email TEXT,
      plan_type TEXT,
      activated_at INTEGER,
      expires_at INTEGER,
      signature TEXT,
      downgrade_reason TEXT,
      unverified_since INTEGER,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    -- Snippets table (user-configurable code templates)
    CREATE TABLE IF NOT EXISTS snippets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      code TEXT NOT NULL,
      "order" INTEGER NOT NULL DEFAULT 0,
      is_default_query INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Database Map: one row per relationship between two collections' fields. See schema.ts.
    CREATE TABLE IF NOT EXISTS database_map_relationships (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      db_name TEXT NOT NULL,
      source_collection TEXT NOT NULL,
      source_path TEXT NOT NULL,
      target_collection TEXT NOT NULL,
      target_path TEXT NOT NULL,
      tier TEXT NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      evidence TEXT,
      verdict TEXT,
      verdict_origin TEXT,
      verdict_at INTEGER,
      origin TEXT NOT NULL,
      note TEXT,
      mcp_client TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(connection_id, db_name, source_collection, source_path, target_collection, target_path)
    );

    -- Database Map: one row per scan of one database
    CREATE TABLE IF NOT EXISTS database_map_scans (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      db_name TEXT NOT NULL,
      status TEXT NOT NULL,
      options TEXT,
      checkpoint TEXT,
      collections TEXT,
      summary TEXT,
      snapshot TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    -- What the user decided about a collection's schema (v1.14.0)
    CREATE TABLE IF NOT EXISTS schema_curation (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      db_name TEXT NOT NULL,
      collection_name TEXT NOT NULL,
      curation TEXT,
      updated_at INTEGER NOT NULL
    );

    -- Key-value store
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Indexes for performance
    CREATE INDEX IF NOT EXISTS idx_sidebar_tree_nodes_section ON sidebar_tree_nodes(section);
    CREATE INDEX IF NOT EXISTS idx_sidebar_tree_nodes_parent ON sidebar_tree_nodes(parent_id);
    CREATE INDEX IF NOT EXISTS idx_sidebar_tree_nodes_item ON sidebar_tree_nodes(item_id);
    ${TABS_INDEXES_SQL}
    CREATE INDEX IF NOT EXISTS idx_operation_logs_created_at ON operation_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_operation_type ON operation_logs(operation_type);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_status ON operation_logs(status);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_connection_id ON operation_logs(connection_id);
    CREATE INDEX IF NOT EXISTS idx_mcp_activity_created_at ON mcp_activity(created_at);
    CREATE INDEX IF NOT EXISTS idx_mcp_activity_outcome ON mcp_activity(outcome);
    CREATE INDEX IF NOT EXISTS idx_mcp_activity_connection_id ON mcp_activity(connection_id);
    CREATE INDEX IF NOT EXISTS idx_mcp_activity_session_id ON mcp_activity(session_id);
    CREATE INDEX IF NOT EXISTS idx_databases_connection ON databases(connection_id);
    CREATE INDEX IF NOT EXISTS idx_collections_database ON collections(database_id);
    CREATE INDEX IF NOT EXISTS idx_indexes_collection ON indexes(collection_id);
    CREATE INDEX IF NOT EXISTS idx_favorite_queries_connection ON favorite_queries(connection_id);
    CREATE INDEX IF NOT EXISTS idx_favorite_queries_last_used ON favorite_queries(last_used_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pinned_collections_connection ON pinned_collections(connection_id);
    CREATE INDEX IF NOT EXISTS idx_database_map_relationships_db ON database_map_relationships(connection_id, db_name);
    CREATE INDEX IF NOT EXISTS idx_database_map_scans_db ON database_map_scans(connection_id, db_name, started_at);

  `);
}

/**
 * Stamp an ABSENT MCP scope with the permissive default it has always been READ as.
 *
 * `scope` arrived in v1.8.2 with no DDL default, so a row written before it reads NULL — and so
 * does a column whose JSON is syntactically broken, which `storage/jsonColumn.ts` degrades to
 * `null` rather than failing the sidecar's boot. The two were indistinguishable, so the read had
 * to stay permissive to avoid revoking access on every existing install, and a corrupted
 * permission column therefore granted an assistant every connection.
 *
 * Once every legacy row carries an explicit scope, NULL means only "corrupt" — which is what
 * `MCPSettingsRepository.get` denies on. Nothing writes NULL again: every insert and update in
 * that repository writes the merged scope, and a fresh install has no row at all until one does.
 *
 * Idempotent, so running it on every open costs one indexed UPDATE that matches nothing.
 * Exported so a test can drive the statement rather than infer it from the migration list.
 */
export function backfillAbsentMCPScope(sqlite: Database): void {
  sqlite
    .query('UPDATE mcp_settings SET scope = ? WHERE scope IS NULL')
    .run(JSON.stringify(defaultMCPScope()));
}

/** Bring an existing database up to the current schema. Safe to run on every open. */
export function migrateSchema(sqlite: Database): void {
  // v1.4.5: add downgrade_reason to license table
  try {
    sqlite.exec('ALTER TABLE license ADD COLUMN downgrade_reason TEXT');
  } catch {
    // Column already exists — ignore
  }

  // v1.12.2: add unverified_since to license table. A licence already on disk gets NULL, which
  // reads as confirmed, so the offline allowance starts at the first launch that cannot confirm
  // it rather than retroactively.
  try {
    sqlite.exec('ALTER TABLE license ADD COLUMN unverified_since INTEGER');
  } catch {
    // Column already exists — ignore
  }

  // v1.4.8: add table_config to favorite_queries
  try {
    sqlite.exec('ALTER TABLE favorite_queries ADD COLUMN table_config TEXT');
  } catch {
    // Column already exists — ignore
  }

  // tree_config for favorite_queries
  try {
    sqlite.exec('ALTER TABLE favorite_queries ADD COLUMN tree_config TEXT');
  } catch {
    // Column already exists — ignore
  }

  // v1.4.17: add default_result_view to ui_state
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN default_result_view TEXT');
  } catch {
    // Column already exists — ignore
  }

  // v1.12.0: the telemetry lifecycle columns. `ui_state` had no `createdAt`, so nothing could
  // tell a first launch from the two-hundredth.
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN installed_at INTEGER');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN launch_count INTEGER DEFAULT 0');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN last_version TEXT');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN session_started_at INTEGER');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN session_ended_at INTEGER');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN session_version TEXT');
  } catch {}

  // v1.4.19: add auto schema analysis settings to ui_state and connections
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN auto_schema_analysis INTEGER DEFAULT 1');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN schema_sample_size INTEGER DEFAULT 50');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE connections ADD COLUMN auto_schema_analysis TEXT');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE connections ADD COLUMN schema_sample_size TEXT');
  } catch {}

  // v1.12.0: whether this connection's result documents reach disk
  try {
    sqlite.exec('ALTER TABLE connections ADD COLUMN store_result_docs TEXT');
  } catch {}

  // v1.5.2: auto-run tab code on open
  try {
    sqlite.exec('ALTER TABLE connections ADD COLUMN auto_run_on_open INTEGER');
  } catch {}

  // v1.8.0: Atlas Admin API credentials (per-connection, main-process only)
  try {
    sqlite.exec('ALTER TABLE connections ADD COLUMN atlas_config TEXT');
  } catch {}

  // v1.5.4: result viewer date display format
  try {
    sqlite.exec("ALTER TABLE ui_state ADD COLUMN date_display_format TEXT DEFAULT 'iso'");
  } catch {}

  // v1.5.12: customizable keybinding overrides
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN keybinding_overrides TEXT');
  } catch {}

  // v1.6.3: feature visibility map (UI debloater)
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN feature_visibility TEXT');
  } catch {}

  // v1.12.0: which root key protects the secrets here, and when they were last swept
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN secret_key_id TEXT');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE ui_state ADD COLUMN secrets_migrated_at INTEGER');
  } catch {}

  // v1.8.2: MCP access scope (allowed connections/databases)
  try {
    sqlite.exec('ALTER TABLE mcp_settings ADD COLUMN scope TEXT');
  } catch {}

  // v1.10.0: who caused the operation ('user' | 'mcp'). No DEFAULT — an existing row genuinely
  // does not know, and `operationLogsRepository` reads NULL as 'user' rather than pretending
  // the column was backfilled.
  try {
    sqlite.exec('ALTER TABLE operation_logs ADD COLUMN origin TEXT');
  } catch {}

  // v1.10.0: per-risk-class MCP tool policy, and how much of a tool call's arguments the audit
  // trail keeps. Both NULL-defaulted in the repository read.
  try {
    sqlite.exec('ALTER TABLE mcp_settings ADD COLUMN tool_policy TEXT');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE mcp_settings ADD COLUMN activity_args_mode TEXT');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE mcp_settings ADD COLUMN blocked_categories TEXT');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE mcp_settings ADD COLUMN blocked_tools TEXT');
  } catch {}

  // v1.11.0: whether an ungated `execute_query` runs without opening a tab. No DEFAULT — the
  // repository reads NULL as false, so an install that upgrades keeps the tab it has always had.
  try {
    sqlite.exec('ALTER TABLE mcp_settings ADD COLUMN skip_query_tabs INTEGER');
  } catch {}

  // v1.11.0: give every legacy MCP scope an explicit value, which is what lets a NULL one mean
  // "corrupt" rather than "old". See `backfillAbsentMCPScope` above — it has to run AFTER the
  // v1.8.2 ALTER that adds the column, which is why it is here rather than beside it.
  try {
    backfillAbsentMCPScope(sqlite);
  } catch {}

  // v1.10.0: the `mcp_activity` TABLE needs no entry here — `CREATE TABLE IF NOT EXISTS` in
  // `createTables()` above runs on every open, fresh install or upgrade alike. Its client
  // columns DO: they were added after the table, so any install that already opened a build
  // carrying the table has it without them, and `CREATE TABLE IF NOT EXISTS` will not add a
  // column to a table that exists.
  try {
    sqlite.exec('ALTER TABLE mcp_activity ADD COLUMN client_name TEXT');
  } catch {}
  try {
    sqlite.exec('ALTER TABLE mcp_activity ADD COLUMN client_version TEXT');
  } catch {}

  // v1.10.0: when a tab was last brought to the front. NULL on every existing row, which is
  // why `searchTabs` orders `last_active_at` before `created_at` rather than instead of it —
  // an install upgrading into this column has a whole workspace of NULLs and would otherwise
  // get an arbitrary "Recent" list until every tab had been clicked once.
  try {
    sqlite.exec('ALTER TABLE tabs ADD COLUMN last_active_at INTEGER');
  } catch {}

  // Drop the vestigial execution_mode column (was telemetry-only, never branched
  // behavior). Guarded: no-ops on DBs that never had it or already dropped it.
  try {
    sqlite.exec('ALTER TABLE connections DROP COLUMN execution_mode');
  } catch {}

  // v1.7.0 onwards: widen the tabs CHECK when `TAB_TYPES` gained a type. SQLite cannot ALTER a
  // CHECK, so this rebuilds the table, and it copies every column the old table has. It runs
  // after every `ALTER TABLE tabs` above; the rebuilt table has every column either way, because
  // it is built from the same DDL as a fresh install. See `tabsTable.ts`.
  try {
    rebuildTabsTableForNewTypes(sqlite);
  } catch (err) {
    logger.error({ err }, 'Failed to rebuild the tabs table for a new tab type');
  }

  /**
   * v1.9.0: retire the legacy folder mechanism.
   *
   * The live folder store moved to `sidebar_tree_nodes` and was BACKFILLED — every
   * `sidebar_folders` row became a `folder` node under the same id, and every item's
   * `folder_id` became its node's `parent_id` — so the three `folder_id` columns hold nothing
   * the tree does not already hold.
   *
   * They were not harmless. Their foreign keys still pointed at `sidebar_folders(id)` with
   * `PRAGMA foreign_keys` ON, so a folder made by the live tree router — the only kind the app
   * or MCP can make — is not a row those FKs accept, and all three `moveToFolder` procedures
   * threw `FOREIGN KEY constraint failed` for every folder in the product.
   *
   * Order matters and was measured: `ALTER TABLE ... DROP COLUMN` on a column carrying a foreign
   * key is allowed (SQLite 3.53), but dropping the PARENT table first leaves the child columns
   * pointing at nothing and every later write fails `no such table: main.sidebar_folders`.
   * Columns first, table second.
   *
   * Each step is independently guarded, so a database that has already been through this — or
   * one created fresh from `createTables`, which declares none of it — walks through the
   * catches.
   */
  for (const table of ['connections', 'favorite_queries', 'pinned_collections']) {
    try {
      sqlite.exec(`ALTER TABLE ${table} DROP COLUMN folder_id`);
      logger.info({ table }, 'Dropped the legacy folder_id column');
    } catch {
      // Already dropped, or never existed on a fresh database — ignore
    }
  }
  try {
    sqlite.exec('DROP TABLE IF EXISTS sidebar_folders');
  } catch (err) {
    logger.error({ err }, 'Failed to drop the legacy sidebar_folders table');
  }
}
