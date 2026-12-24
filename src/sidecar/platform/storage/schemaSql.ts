/**
 * The head schema: every `CREATE TABLE` and `CREATE INDEX` of a store that has run every stage. A
 * fresh install creates it in one transaction (`storeStartup.ts`); an existing store reaches it
 * through `migrationStages.ts`, and `freshSchema.unit.test.ts` checks they agree. A schema change goes
 * here and into a new stage at the end of the list. `v1-baseline` never reads this file. The full
 * list is `.wiki/guides/db-guide.md`.
 */

import type { Database } from 'bun:sqlite';
import { TABS_COLUMNS_SQL, TABS_INDEXES_SQL } from './tabsTable';

/** Create every head table and index, if it is not already there. */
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
      -- Provider identity (stage m01-connections-identity)
      provider_id TEXT NOT NULL DEFAULT 'mongodb',
      config_revision INTEGER NOT NULL DEFAULT 1,
      -- A provider's own configuration; NULL for MongoDB, which keeps its columns below. The URI
      -- is MongoDB's and may be NULL for another provider (stage p01-connections-provider-config)
      provider_config_version INTEGER NOT NULL DEFAULT 1,
      provider_config TEXT,
      name TEXT NOT NULL UNIQUE,
      uri TEXT,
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
      auto_schema_analysis TEXT,
      schema_sample_size TEXT,
      store_result_docs TEXT,
      -- A result's inline edits and deletes wait for Apply: 1 is on, NULL or 0 is off (stage ms01-mongodb-stage-edits)
      stage_edits INTEGER,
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

    -- The listings the catalog cache holds (stage 5, m04-mongodb-catalog-listings)
    CREATE TABLE IF NOT EXISTS mongodb_catalog_listings (
      connection_id TEXT NOT NULL,
      listing TEXT NOT NULL CHECK (listing IN ('databases', 'collections', 'indexes')),
      database TEXT NOT NULL DEFAULT '',
      collection TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL CHECK (state IN ('complete', 'stale', 'unverified')),
      listed_at INTEGER NOT NULL,
      PRIMARY KEY (connection_id, listing, database, collection),
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
    );

    -- A provider's cached catalog objects, by locator (stage p01-provider-catalog).
    -- MongoDB keeps its own cache above. Time columns in ms.
    CREATE TABLE IF NOT EXISTS provider_resources (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL,
      config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
      locator_version INTEGER NOT NULL,
      locator_key TEXT NOT NULL,
      locator TEXT NOT NULL,
      parent_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      metadata TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      stale INTEGER NOT NULL DEFAULT 0,
      UNIQUE(connection_id, locator_key)
    );

    -- The listings provider_resources holds, with their coverage
    CREATE TABLE IF NOT EXISTS provider_catalog_scopes (
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
      parent_key TEXT NOT NULL,
      filter_key TEXT NOT NULL,
      -- The normalized filter JSON [1,kinds,showSystem]; filter_key is its SHA-256
      filter TEXT NOT NULL,
      listing_generation INTEGER NOT NULL,
      coverage TEXT NOT NULL CHECK (coverage IN ('partial', 'complete', 'stale')),
      observed_at INTEGER NOT NULL,
      PRIMARY KEY (connection_id, parent_key, filter_key)
    );

    -- The stored copy of each SQL object's description, which Browse reads
    CREATE TABLE IF NOT EXISTS provider_descriptions (
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      locator_key TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
      description TEXT NOT NULL,
      described_at INTEGER NOT NULL,
      PRIMARY KEY (connection_id, locator_key)
    );

    -- A provider's pins, by durable locator; no foreign key to a cache row
    CREATE TABLE IF NOT EXISTS provider_pins (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL,
      locator_version INTEGER NOT NULL,
      locator_key TEXT NOT NULL,
      locator TEXT NOT NULL,
      display_name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      UNIQUE(connection_id, locator_key)
    );

    -- A write's identity and outcome. A deleted profile keeps its receipts: connection_id goes
    -- NULL and target_connection_id stays. No endpoint, user, SQL or parameter is stored here:
    -- command is the command tag (INSERT, UPDATE) and affected_rows a decimal count.
    CREATE TABLE IF NOT EXISTS provider_write_receipts (
      operation_id TEXT PRIMARY KEY,
      connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
      provider_id TEXT NOT NULL,
      request_digest TEXT NOT NULL,
      submitted_digest TEXT NOT NULL,
      modified_by_user INTEGER NOT NULL DEFAULT 0 CHECK (modified_by_user IN (0, 1)),
      requester_id TEXT NOT NULL,
      target_connection_id TEXT NOT NULL,
      config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
      target_database TEXT NOT NULL,
      source_tab_id TEXT,
      origin TEXT NOT NULL CHECK (origin IN ('user', 'mcp')),
      phase TEXT NOT NULL CHECK (phase IN ('registered', 'executing', 'commit-pending', 'not-dispatched', 'committed', 'rolled-back', 'unknown')),
      command TEXT,
      affected_rows TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      -- 1: one receipt for a whole transaction of several statements
      in_transaction INTEGER NOT NULL DEFAULT 0 CHECK (in_transaction IN (0, 1))
    );

    -- Favorite queries table
    CREATE TABLE IF NOT EXISTS favorite_queries (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'query',
      name TEXT NOT NULL,
      connection_id TEXT,
      -- 'mongodb' for a query favorite, NULL for markdown
      provider_id TEXT,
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
      tree_config TEXT,
      page_size INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      -- The deleted connection's name, for a favorite kept with no connection (stage m02-favorites-former-name)
      former_connection_name TEXT,
      -- A provider favorite's native request and view state (stage p01-saved-work-variants);
      -- NULL for a MongoDB or markdown favorite, which keep the columns above
      provider_request TEXT,
      provider_view_state TEXT,
      -- 'assistant' for a favorite saved over MCP, NULL for the user's (stage sv01-favorite-saved-by)
      saved_by TEXT,
      -- A deleted connection's favorites are kept with no connection (stage m01-favorites-set-null)
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE SET NULL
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
      default_result_view TEXT,
      auto_schema_analysis INTEGER DEFAULT 1,
      schema_sample_size INTEGER DEFAULT 50,
      feature_visibility TEXT,
      updated_at INTEGER NOT NULL
    );

    -- Operation logs table: one row per operation lifecycle (stage p01-operation-logs-activity).
    -- A row with no activity_version was written before 2.1: operation_type, the names
    -- and query_code describe it. A newer row uses the activity columns below.
    CREATE TABLE IF NOT EXISTS operation_logs (
      id TEXT PRIMARY KEY,
      operation_type TEXT CHECK(operation_type IN ('query', 'export', 'import', 'rename', 'copy', 'delete', 'create', 'other')),
      connection_id TEXT,
      connection_name TEXT,
      db_name TEXT,
      collection_name TEXT,
      query_code TEXT,
      query_response TEXT,
      -- NULL while the operation is active
      duration_ms INTEGER,
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'success', 'error', 'cancelled', 'unknown', 'interrupted')),
      error TEXT,
      result_metadata TEXT,
      origin TEXT,
      created_at INTEGER NOT NULL,
      provider_id TEXT,
      provider_request TEXT,
      operation_id TEXT,
      parent_operation_id TEXT,
      activity_version INTEGER,
      category TEXT,
      action TEXT,
      source TEXT,
      target_snapshot TEXT,
      -- Seconds, as created_at
      started_at INTEGER,
      finished_at INTEGER,
      activity_metadata TEXT,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE SET NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_operation_logs_operation_id ON operation_logs(operation_id);

    -- The phases of one operation, in order; times in ms. At most 64 per operation.
    CREATE TABLE IF NOT EXISTS operation_log_steps (
      operation_id TEXT NOT NULL REFERENCES operation_logs(operation_id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 64),
      phase TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      outcome TEXT,
      metadata TEXT,
      PRIMARY KEY (operation_id, sequence)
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
      updated_at INTEGER NOT NULL DEFAULT 0,
      -- Stage m07-mcp-tools-to-review appends it
      tools_to_review TEXT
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
      created_at INTEGER NOT NULL,
      -- Stage m07-mcp-activity-identity appends these four
      operation_id TEXT,
      submitted_digest TEXT,
      executed_digest TEXT,
      modified_by_user INTEGER
    );

    -- Sidebar tree nodes table
    CREATE TABLE IF NOT EXISTS sidebar_tree_nodes (
      id TEXT PRIMARY KEY,
      section TEXT NOT NULL CHECK(section IN ('favorites', 'pinned', 'connections')),
      -- pinned_resource: a provider_pins row (stage p01-saved-work-variants)
      node_type TEXT NOT NULL CHECK(node_type IN ('folder', 'connection', 'favorite_query', 'pinned_collection', 'pinned_resource')),
      parent_id TEXT REFERENCES sidebar_tree_nodes(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      name TEXT,
      is_collapsed INTEGER DEFAULT 0,
      item_id TEXT,
      created_at INTEGER NOT NULL
    );

    -- A leftover of the paid versions that existing stores keep. Only the secrets sweep reads it,
    -- to re-encrypt license_key and customer_email on an old store.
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
    CREATE INDEX IF NOT EXISTS idx_operation_logs_operation_type ON operation_logs(operation_type);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_connection_id ON operation_logs(connection_id);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_created ON operation_logs(created_at, id);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_provider ON operation_logs(provider_id, created_at, id);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_category ON operation_logs(category, created_at, id);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_state ON operation_logs(status, created_at, id);
    CREATE INDEX IF NOT EXISTS idx_operation_logs_parent ON operation_logs(parent_operation_id);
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
    CREATE INDEX IF NOT EXISTS idx_provider_resources_parent ON provider_resources(connection_id, parent_key, kind, name);
    CREATE INDEX IF NOT EXISTS idx_provider_resources_order ON provider_resources(connection_id, parent_key, name, kind,
      CAST(json_extract(metadata, '$.oid') AS INTEGER));
    CREATE INDEX IF NOT EXISTS idx_provider_write_receipts_unfinished ON provider_write_receipts(updated_at)
      WHERE phase IN ('registered', 'executing', 'commit-pending');
    CREATE INDEX IF NOT EXISTS idx_provider_write_receipts_target ON provider_write_receipts(target_connection_id, target_database, created_at);
    CREATE INDEX IF NOT EXISTS idx_provider_write_receipts_connection ON provider_write_receipts(connection_id);

  `);
}
