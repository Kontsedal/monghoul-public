/**
 * The 1.14.1 store, frozen: the shape `v1-baseline` brings a v1 store to.
 *
 * Every value here is what tag v1.14.1 creates on its launch: the `CREATE TABLE` statements of
 * `createTables` (`schemaSql.ts`), the columns `migrateSchema` adds when they are absent, in its
 * order (in 1.x), the indexes, the tab types of the tabs `CHECK` and the scope it writes
 * into an absent MCP scope. They were captured from the frozen launch in `tests/helpers/v1Launch.ts`.
 * The head schema (`schemaSql.ts`) changes with later stages; this file never does, because a
 * landed stage keeps its body. `v1BaselineStage.unit.test.ts` checks that the stage takes every v1
 * fixture to the structure the frozen launch gives it.
 */

/** The tab types the 1.14.1 tabs `CHECK` accepts. */
export const V1_TAB_TYPES = [
  'query',
  'markdown',
  'json-viewer',
  'cluster-monitor',
  'user-management',
  'database-map'
] as const;

/** Every 1.14.1 table with the column list of its `CREATE TABLE`, in `createTables` order. */
export const V1_TABLES: readonly (readonly [table: string, columnsSql: string])[] = [
  [
    'workspace',
    `
      id INTEGER PRIMARY KEY DEFAULT 1,
      layout TEXT NOT NULL,
      active_panel_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    `
  ],
  [
    'panels',
    `
      id TEXT PRIMARY KEY,
      name TEXT,
      active_tab_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    `
  ],
  [
    'tabs',
    `
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('query', 'markdown', 'json-viewer', 'cluster-monitor', 'user-management', 'database-map')),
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
    `
  ],
  [
    'tab_results',
    `
      tab_id TEXT PRIMARY KEY,
      result TEXT,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
    `
  ],
  [
    'detached_windows',
    `
      id TEXT PRIMARY KEY,
      tab_id TEXT NOT NULL UNIQUE,
      bounds TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
    `
  ],
  [
    'connections',
    `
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
    `
  ],
  [
    'databases',
    `
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      name TEXT NOT NULL,
      stats TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
      UNIQUE(connection_id, name)
    `
  ],
  [
    'collections',
    `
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
    `
  ],
  [
    'indexes',
    `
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
    `
  ],
  [
    'favorite_queries',
    `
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
    `
  ],
  [
    'pinned_collections',
    `
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      db_name TEXT NOT NULL,
      collection_name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
      UNIQUE(connection_id, db_name, collection_name)
    `
  ],
  [
    'themes',
    `
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      config TEXT NOT NULL,
      is_built_in INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    `
  ],
  [
    'ui_state',
    `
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
    `
  ],
  [
    'operation_logs',
    `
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
    `
  ],
  [
    'mcp_settings',
    `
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
    `
  ],
  [
    'mcp_activity',
    `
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
    `
  ],
  [
    'sidebar_tree_nodes',
    `
      id TEXT PRIMARY KEY,
      section TEXT NOT NULL CHECK(section IN ('favorites', 'pinned', 'connections')),
      node_type TEXT NOT NULL CHECK(node_type IN ('folder', 'connection', 'favorite_query', 'pinned_collection')),
      parent_id TEXT REFERENCES sidebar_tree_nodes(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      name TEXT,
      is_collapsed INTEGER DEFAULT 0,
      item_id TEXT,
      created_at INTEGER NOT NULL
    `
  ],
  [
    'license',
    `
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
    `
  ],
  [
    'snippets',
    `
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      code TEXT NOT NULL,
      "order" INTEGER NOT NULL DEFAULT 0,
      is_default_query INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    `
  ],
  [
    'database_map_relationships',
    `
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
    `
  ],
  [
    'database_map_scans',
    `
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
    `
  ],
  [
    'schema_curation',
    `
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      db_name TEXT NOT NULL,
      collection_name TEXT NOT NULL,
      curation TEXT,
      updated_at INTEGER NOT NULL
    `
  ],
  [
    'kv',
    `
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    `
  ]
];

/** The columns 1.14.1 adds to an existing table, in its order: table, column, definition. */
export const V1_ADDED_COLUMNS: readonly (readonly [
  table: string,
  column: string,
  definition: string
])[] = [
  ['license', 'downgrade_reason', 'TEXT'],
  ['license', 'unverified_since', 'INTEGER'],
  ['favorite_queries', 'table_config', 'TEXT'],
  ['favorite_queries', 'tree_config', 'TEXT'],
  ['ui_state', 'default_result_view', 'TEXT'],
  ['ui_state', 'installed_at', 'INTEGER'],
  ['ui_state', 'launch_count', 'INTEGER DEFAULT 0'],
  ['ui_state', 'last_version', 'TEXT'],
  ['ui_state', 'session_started_at', 'INTEGER'],
  ['ui_state', 'session_ended_at', 'INTEGER'],
  ['ui_state', 'session_version', 'TEXT'],
  ['ui_state', 'auto_schema_analysis', 'INTEGER DEFAULT 1'],
  ['ui_state', 'schema_sample_size', 'INTEGER DEFAULT 50'],
  ['connections', 'auto_schema_analysis', 'TEXT'],
  ['connections', 'schema_sample_size', 'TEXT'],
  ['connections', 'store_result_docs', 'TEXT'],
  ['connections', 'auto_run_on_open', 'INTEGER'],
  ['connections', 'atlas_config', 'TEXT'],
  ['ui_state', 'date_display_format', "TEXT DEFAULT 'iso'"],
  ['ui_state', 'keybinding_overrides', 'TEXT'],
  ['ui_state', 'feature_visibility', 'TEXT'],
  ['ui_state', 'secret_key_id', 'TEXT'],
  ['ui_state', 'secrets_migrated_at', 'INTEGER'],
  ['mcp_settings', 'scope', 'TEXT'],
  ['operation_logs', 'origin', 'TEXT'],
  ['mcp_settings', 'tool_policy', 'TEXT'],
  ['mcp_settings', 'activity_args_mode', 'TEXT'],
  ['mcp_settings', 'blocked_categories', 'TEXT'],
  ['mcp_settings', 'blocked_tools', 'TEXT'],
  ['mcp_settings', 'skip_query_tabs', 'INTEGER'],
  ['mcp_activity', 'client_name', 'TEXT'],
  ['mcp_activity', 'client_version', 'TEXT'],
  ['tabs', 'last_active_at', 'INTEGER']
];

/** The 1.14.1 indexes, the tabs indexes included. */
export const V1_INDEXES: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS idx_sidebar_tree_nodes_section ON sidebar_tree_nodes(section)',
  'CREATE INDEX IF NOT EXISTS idx_sidebar_tree_nodes_parent ON sidebar_tree_nodes(parent_id)',
  'CREATE INDEX IF NOT EXISTS idx_sidebar_tree_nodes_item ON sidebar_tree_nodes(item_id)',
  'CREATE INDEX IF NOT EXISTS idx_operation_logs_created_at ON operation_logs(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_operation_logs_operation_type ON operation_logs(operation_type)',
  'CREATE INDEX IF NOT EXISTS idx_operation_logs_status ON operation_logs(status)',
  'CREATE INDEX IF NOT EXISTS idx_operation_logs_connection_id ON operation_logs(connection_id)',
  'CREATE INDEX IF NOT EXISTS idx_mcp_activity_created_at ON mcp_activity(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_mcp_activity_outcome ON mcp_activity(outcome)',
  'CREATE INDEX IF NOT EXISTS idx_mcp_activity_connection_id ON mcp_activity(connection_id)',
  'CREATE INDEX IF NOT EXISTS idx_mcp_activity_session_id ON mcp_activity(session_id)',
  'CREATE INDEX IF NOT EXISTS idx_databases_connection ON databases(connection_id)',
  'CREATE INDEX IF NOT EXISTS idx_collections_database ON collections(database_id)',
  'CREATE INDEX IF NOT EXISTS idx_indexes_collection ON indexes(collection_id)',
  'CREATE INDEX IF NOT EXISTS idx_favorite_queries_connection ON favorite_queries(connection_id)',
  'CREATE INDEX IF NOT EXISTS idx_favorite_queries_last_used ON favorite_queries(last_used_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_pinned_collections_connection ON pinned_collections(connection_id)',
  'CREATE INDEX IF NOT EXISTS idx_database_map_relationships_db ON database_map_relationships(connection_id, db_name)',
  'CREATE INDEX IF NOT EXISTS idx_database_map_scans_db ON database_map_scans(connection_id, db_name, started_at)',
  'CREATE INDEX IF NOT EXISTS idx_tabs_panel ON tabs(panel_id)',
  'CREATE INDEX IF NOT EXISTS idx_tabs_type ON tabs(type)',
  'CREATE INDEX IF NOT EXISTS idx_tabs_closed_at ON tabs(closed_at)'
];

/** The tabs indexes, which the tabs rebuild creates again after the swap. */
export const V1_TABS_INDEXES: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS idx_tabs_panel ON tabs(panel_id)',
  'CREATE INDEX IF NOT EXISTS idx_tabs_type ON tabs(type)',
  'CREATE INDEX IF NOT EXISTS idx_tabs_closed_at ON tabs(closed_at)'
];

/** The value 1.14.1 writes into an absent MCP scope (`defaultMCPScope()`), as stored. */
export const V1_DEFAULT_MCP_SCOPE_JSON = '{"mode":"all","connections":[]}';
