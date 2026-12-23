CREATE TABLE collections (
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
CREATE TABLE connections (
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
    , auto_schema_analysis TEXT, schema_sample_size TEXT, store_result_docs TEXT, provider_id TEXT NOT NULL DEFAULT 'mongodb', config_revision INTEGER NOT NULL DEFAULT 1);
CREATE TABLE database_map_relationships (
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
CREATE TABLE database_map_scans (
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
CREATE TABLE databases (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      name TEXT NOT NULL,
      stats TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
      UNIQUE(connection_id, name)
    );
CREATE TABLE detached_windows (
      id TEXT PRIMARY KEY,
      tab_id TEXT NOT NULL UNIQUE,
      bounds TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
    );
CREATE TABLE "favorite_queries" (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'query',
  name TEXT NOT NULL,
  connection_id TEXT,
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
  updated_at INTEGER NOT NULL, former_connection_name TEXT,
  FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE SET NULL
);
CREATE TABLE indexes (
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
CREATE TABLE kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
CREATE TABLE license (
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
CREATE TABLE mcp_activity (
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
    , operation_id TEXT, submitted_digest TEXT, executed_digest TEXT, modified_by_user INTEGER);
CREATE TABLE mcp_settings (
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
    , tools_to_review TEXT);
CREATE TABLE migration_ledger (
      stage_id TEXT PRIMARY KEY,
      ordinal INTEGER NOT NULL UNIQUE CHECK (ordinal >= 1),
      app_version TEXT NOT NULL,
      applied_at INTEGER NOT NULL,
      detected_format TEXT NOT NULL,
      backup_file TEXT,
      details TEXT
    );
CREATE TABLE mongodb_catalog_listings (
        connection_id TEXT NOT NULL,
        listing TEXT NOT NULL CHECK (listing IN ('databases', 'collections', 'indexes')),
        database TEXT NOT NULL DEFAULT '',
        collection TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL CHECK (state IN ('complete', 'stale', 'unverified')),
        listed_at INTEGER NOT NULL,
        PRIMARY KEY (connection_id, listing, database, collection),
        FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
      );
CREATE TABLE operation_logs (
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
CREATE TABLE panels (
      id TEXT PRIMARY KEY,
      name TEXT,
      active_tab_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
CREATE TABLE pinned_collections (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL,
      db_name TEXT NOT NULL,
      collection_name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
      UNIQUE(connection_id, db_name, collection_name)
    );
CREATE TABLE schema_curation (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      db_name TEXT NOT NULL,
      collection_name TEXT NOT NULL,
      curation TEXT,
      updated_at INTEGER NOT NULL
    );
CREATE TABLE sidebar_tree_nodes (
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
CREATE TABLE snippets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      code TEXT NOT NULL,
      "order" INTEGER NOT NULL DEFAULT 0,
      is_default_query INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
CREATE TABLE tab_results (
      tab_id TEXT PRIMARY KEY,
      result TEXT,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
    );
CREATE TABLE "tabs" (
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
);
CREATE TABLE themes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      config TEXT NOT NULL,
      is_built_in INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
CREATE TABLE ui_state (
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
    , default_result_view TEXT, auto_schema_analysis INTEGER DEFAULT 1, schema_sample_size INTEGER DEFAULT 50, feature_visibility TEXT);
CREATE TABLE workspace (
      id INTEGER PRIMARY KEY DEFAULT 1,
      layout TEXT NOT NULL,
      active_panel_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
CREATE INDEX idx_collections_database ON collections(database_id);
CREATE INDEX idx_database_map_relationships_db ON database_map_relationships(connection_id, db_name);
CREATE INDEX idx_database_map_scans_db ON database_map_scans(connection_id, db_name, started_at);
CREATE INDEX idx_databases_connection ON databases(connection_id);
CREATE INDEX idx_favorite_queries_connection ON favorite_queries(connection_id);
CREATE INDEX idx_favorite_queries_last_used ON favorite_queries(last_used_at DESC);
CREATE INDEX idx_indexes_collection ON indexes(collection_id);
CREATE INDEX idx_mcp_activity_connection_id ON mcp_activity(connection_id);
CREATE INDEX idx_mcp_activity_created_at ON mcp_activity(created_at);
CREATE INDEX idx_mcp_activity_outcome ON mcp_activity(outcome);
CREATE INDEX idx_mcp_activity_session_id ON mcp_activity(session_id);
CREATE INDEX idx_operation_logs_connection_id ON operation_logs(connection_id);
CREATE INDEX idx_operation_logs_created_at ON operation_logs(created_at);
CREATE INDEX idx_operation_logs_operation_type ON operation_logs(operation_type);
CREATE INDEX idx_operation_logs_status ON operation_logs(status);
CREATE INDEX idx_pinned_collections_connection ON pinned_collections(connection_id);
CREATE INDEX idx_sidebar_tree_nodes_item ON sidebar_tree_nodes(item_id);
CREATE INDEX idx_sidebar_tree_nodes_parent ON sidebar_tree_nodes(parent_id);
CREATE INDEX idx_sidebar_tree_nodes_section ON sidebar_tree_nodes(section);
CREATE INDEX idx_tabs_closed_at ON tabs(closed_at);
CREATE INDEX idx_tabs_panel ON tabs(panel_id);
CREATE INDEX idx_tabs_type ON tabs(type);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('d60efa67-a549-4b06-a889-ff69dcd12d6b', '70bcef0d-8a18-490a-a5dc-8ba542bb8c78', 'orders', 'collection', '{"dataSize":1024,"storageSize":4096,"documentCount":2,"avgDocumentSize":512,"indexCount":2,"totalIndexSize":4096,"calculatedAt":"2026-10-07T12:06:40.054Z"}', '{"fields":[{"name":"_id","types":["ObjectId"],"count":2},{"name":"status","types":["String"],"count":2,"enumValues":["paid","pending"],"values":[{"value":"paid","type":"String","count":1},{"value":"pending","type":"String","count":1}]},{"name":"total","types":["Int32"],"count":2},{"name":"customerId","types":["ObjectId"],"count":2}],"sampleSize":50,"analyzedAt":"2026-01-02T03:04:05.000Z","version":2,"documentCount":2,"origin":"modal"}', NULL, 1791374800, 1792054800);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('18b3780b-6ae8-4f37-9959-5ff3356a8286', '70bcef0d-8a18-490a-a5dc-8ba542bb8c78', 'customers', 'collection', NULL, NULL, NULL, 1791374800, 1792054800);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('20000000-0000-4000-8000-000000000008', '20000000-0000-4000-8000-000000000007', 'events', 'collection', NULL, NULL, NULL, 1792054800, 1792054800);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('20000000-0000-4000-8000-000000000009', '20000000-0000-4000-8000-000000000007', 'daily_totals', 'view', NULL, NULL, NULL, 1792054800, 1792054800);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('20000000-0000-4000-8000-00000000000a', '20000000-0000-4000-8000-000000000007', 'checked', 'collection', NULL, NULL, '{"hasValidator":true,"level":"strict","action":"error"}', 1792054800, 1792054800);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs", "provider_id", "config_revision") VALUES ('fixture-conn-scram', 'Fixture SCRAM', 'mongodb://fixture-user@127.0.0.1:27017/?authSource=admin', '#4f8cff', NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"scram-sha-256","authSource":"admin","username":"fixture-user","password":"$ENC$ieN6RwyHbW2QY2dk$Zu4RtijxDwcpLhZRhuaPNA==$nYZl+YGtt/mBDhkKMkRhTkto","savePassword":true}', '{"enabled":true,"host":"bastion.example.invalid","port":22,"username":"fixture-ssh","authMethod":"password","password":"$ENC$3KQObbI55gpy7Pg8$37t/j9Gwir4WacZffNXmXg==$G/TNuBaDsRyd9sjJxqFSKadp"}', NULL, NULL, NULL, NULL, '7.0.12', 1791374799, 1791374799, NULL, NULL, NULL, 'mongodb', 1);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs", "provider_id", "config_revision") VALUES ('fixture-conn-aws', 'Fixture AWS', 'mongodb://cluster.example.invalid:27017/', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"aws-iam","awsAccessKeyId":"AKIAFIXTURE0000","awsSecretAccessKey":"$ENC$lIQbFrmbUIQCqE7p$rPaY7hkJObq7EpjuybnwCw==$AYQqPVrRIpNrFr/aLbmtr5jL","awsSessionToken":"$ENC$YswZKruZNSymggJ9$V1JRg7TaI+3ZfD104OFz4A==$N5p8wesntNNkH/ECz8lY/kY="}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374799, 1791374799, NULL, NULL, NULL, 'mongodb', 1);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs", "provider_id", "config_revision") VALUES ('fixture-conn-x509', 'Fixture X.509', 'mongodb://x509.example.invalid:27017/?authMechanism=MONGODB-X509&tls=true', NULL, NULL, 2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"x509","x509CertificatePath":"/fixtures/certs/client.pem","x509CertificatePassphrase":"$ENC$ry3P5CKBcbrtqCFb$0F9867aFOhqLoOEDoBJkRA==$LkTEgHlaqRHRf2oko0F/l0aBzZLcoF0="}', NULL, '{"enabled":true,"allowInvalidCertificates":false,"caCertificatePath":"/fixtures/certs/ca.pem"}', NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL, NULL, NULL, 'mongodb', 1);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs", "provider_id", "config_revision") VALUES ('fixture-conn-kerberos', 'Fixture Kerberos', 'mongodb://kerberos.example.invalid:27017/?authMechanism=GSSAPI&authSource=%24external', NULL, NULL, 3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"kerberos","username":"fixture-principal@EXAMPLE.INVALID","kerberosServiceName":"mongodb","kerberosCredentialCache":"/fixtures/krb5cc_fixture"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL, NULL, NULL, 'mongodb', 1);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs", "provider_id", "config_revision") VALUES ('fixture-conn-atlas', 'Fixture Atlas', 'mongodb+srv://cluster0.example.invalid/', NULL, NULL, 5, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"scram-sha-256","username":"fixture-atlas-user","password":"$ENC$obXeHQZXCIHOI1H3$vuepa4UR+bq2l+dcDJmMPg==$OMLQpaNtlCR8K0u5QX/7bJCZRZn1hqsLtg==","savePassword":true}', NULL, NULL, NULL, NULL, '{"authType":"api-key","projectId":"fixture0000000000000000a1","publicKey":"fixtureatlaspub","privateKey":"$ENC$27o7pLfYet4t1X6k$NzU3n+Zqi8T52ftn7UGs7w==$NULwlJLbDHJ/V6+fcszhROdKtLFxYDxDIw==","clusterName":"Cluster0"}', NULL, 1791374800, 1791374800, NULL, NULL, NULL, 'mongodb', 1);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs", "provider_id", "config_revision") VALUES ('fixture-conn-atlas-sa', 'Fixture Atlas service account', 'mongodb+srv://cluster1.example.invalid/', NULL, NULL, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"none"}', NULL, NULL, NULL, NULL, '{"authType":"service-account","projectId":"fixture0000000000000000a2","clientId":"mdb_sa_id_fixture0001","clientSecret":"$ENC$S3wDoW6rziWDZ4RK$tf7do9IqnikwwrJIV5g+OA==$0rceenxcodm4ij3YzN8dnFellSK8mxl9hjXu","secretExpiresAt":"2027-01-02T00:00:00.000Z","clusterName":"Cluster1"}', NULL, 1791374800, 1791374800, NULL, NULL, NULL, 'mongodb', 1);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs", "provider_id", "config_revision") VALUES ('fixture-conn-future', 'Fixture future provider', 'test-kv://fixture.invalid:7000', NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1792055400, 1792055400, NULL, NULL, NULL, 'test-kv', 3);
INSERT INTO "database_map_relationships" ("id", "connection_id", "db_name", "source_collection", "source_path", "target_collection", "target_path", "tier", "score", "evidence", "verdict", "verdict_origin", "verdict_at", "origin", "note", "mcp_client", "created_at", "updated_at") VALUES ('fixture-map-orders-customer', 'fixture-conn-scram', 'shop', 'orders', 'customerId', 'customers', '_id', 'likely', 72, NULL, 'confirmed', 'user', 1767323045000, 'user', 'Every order names its customer.', NULL, 1767323045000, 1767323045000);
INSERT INTO "database_map_scans" ("id", "connection_id", "db_name", "status", "options", "checkpoint", "collections", "summary", "snapshot", "started_at", "finished_at", "updated_at") VALUES ('fixture-map-scan-shop', 'fixture-conn-scram', 'shop', 'finished', '{"sampleSize":100,"deadlineSeconds":60,"verify":true}', '{"done":["customers","orders"]}', '{"customers":{"kind":"collection","documents":1,"read":true,"sampled":1,"status":"done"},"orders":{"kind":"collection","documents":2,"read":true,"sampled":2,"status":"done"}}', '{"progress":{"collectionsDone":2,"collectionsTotal":2},"budget":{"valuesChecked":2,"valuesBudget":2000,"commands":6},"found":{"verified":0,"likely":1},"gaps":[],"elapsedMs":840}', NULL, 1767323045000, 1767323045840, 1767323045840);
INSERT INTO "databases" ("id", "connection_id", "name", "stats", "created_at", "updated_at") VALUES ('70bcef0d-8a18-490a-a5dc-8ba542bb8c78', 'fixture-conn-scram', 'shop', '{"dataSize":2048,"storageSize":8192,"indexSize":4096,"calculatedAt":"2026-10-07T12:06:40.051Z"}', 1791374800, 1791374800);
INSERT INTO "databases" ("id", "connection_id", "name", "stats", "created_at", "updated_at") VALUES ('20000000-0000-4000-8000-000000000007', 'fixture-conn-scram', 'analytics', NULL, 1792054800, 1792054800);
INSERT INTO "detached_windows" ("id", "tab_id", "bounds", "created_at", "updated_at") VALUES ('a0b15b95-f809-4927-a5e4-c70d7838e586', 'fixture-tab-detached', '{"x":140,"y":90,"width":960,"height":640}', 1791374800, 1791374800);
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "provider_id", "db_name", "code", "description", "last_used_at", "sort_order", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "tree_config", "page_size", "created_at", "updated_at", "former_connection_name") VALUES ('fixture-fav-orders', 'query', 'Big orders', 'fixture-conn-scram', 'mongodb', 'shop', 'db.orders.find({ total: { $gt: 100 } })', NULL, NULL, 0, 'table', '"[\"status\"]"', 'secondaryPreferred', '"{\"chartType\":\"bar\",\"xAxisField\":\"status\",\"aggregation\":\"count\"}"', '"{\"sortColumn\":\"total\",\"sortDirection\":\"desc\"}"', '"{\"keyColWidth\":180}"', 50, 1791374800, 1791374800, NULL);
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "provider_id", "db_name", "code", "description", "last_used_at", "sort_order", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "tree_config", "page_size", "created_at", "updated_at", "former_connection_name") VALUES ('fixture-fav-notes', 'markdown', 'Shop notes', NULL, NULL, NULL, '# Shop notes

Refunds go through the support queue.', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL);
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "provider_id", "db_name", "code", "description", "last_used_at", "sort_order", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "tree_config", "page_size", "created_at", "updated_at", "former_connection_name") VALUES ('20000000-0000-4000-8000-00000000000f', 'query', 'LDAP users', NULL, 'mongodb', 'directory', 'db.users.find({ active: true })', NULL, NULL, 2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1792054920, 1792054920, 'Fixture LDAP');
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('3f339cf7-e351-4421-925a-111608ded6c2', 'd60efa67-a549-4b06-a889-ff69dcd12d6b', '_id_', '{"_id":1}', '{}', '{"size":2048}', 1791374800, 1791374800);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('84e3b045-ea99-40b4-b68e-1360ac742577', 'd60efa67-a549-4b06-a889-ff69dcd12d6b', 'status_1_total_-1', '{"status":1,"total":-1}', '{}', '{"size":2048,"accessOps":3,"accessSince":"2026-01-02T03:04:05.000Z"}', 1791374800, 1791374800);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('20000000-0000-4000-8000-00000000000b', '20000000-0000-4000-8000-000000000008', '_id_', '{"_id":1}', '{}', '{}', 1792054800, 1792054800);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('20000000-0000-4000-8000-00000000000c', '20000000-0000-4000-8000-000000000008', 'ts_-1', '{"ts":-1}', '{"expireAfterSeconds":2592000}', '{}', 1792054800, 1792054800);
INSERT INTO "kv" ("key", "value") VALUES ('lastSeenVersion', '1.14.1');
INSERT INTO "kv" ("key", "value") VALUES ('databaseMap.hiddenFindings:fixture-conn-scram:shop', '["no-index:orders:customerId"]');
INSERT INTO "kv" ("key", "value") VALUES ('startup.served', '{"count":1,"id":"20000000-0000-4000-8000-5e5e5e5e5e5e"}');
INSERT INTO "license" ("id", "tier", "license_key", "subscription_id", "account_id", "customer_email", "plan_type", "activated_at", "expires_at", "signature", "downgrade_reason", "unverified_since", "updated_at") VALUES (1, 'pro', '$ENC$PukWYS5NwNGPMBrc$qbPwa5h2O3HZkL398bHD3g==$+W0K/EJdBNKXrb8824MdjBfr+g4jvM1i', '4242', '1717', '$ENC$oKGvxAlRt1ZDrL6p$+2xD5om+mRa4vRB096HCDA==$LEhqU/q+RQ8sixPDluiBS4vLn7wHlD+BCMImczA=', 'lifetime', 1767323045000, NULL, '160b5104f45c9e6787e31fbbd1e207a3cb082044efe5b65bed1f54ca61ad951e', NULL, NULL, 1791374800166);
INSERT INTO "mcp_activity" ("id", "type", "tool_name", "session_id", "client_name", "client_version", "risk_class", "connection_id", "connection_name", "db_name", "args_summary", "args_full", "outcome", "error", "approval_decision", "approval_decided_at", "approval_latency_ms", "duration_ms", "operation_log_id", "tab_id", "created_at", "operation_id", "submitted_digest", "executed_digest", "modified_by_user") VALUES ('3AElRVkCsRo7d271bswk3', 'tool_call', 'execute_query', 'fixture-session-0001', 'Fixture Client', '1.0.0', 'destructive', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', '{"code":"db.orders.find({ status: ''paid'' })"}', NULL, 'success', NULL, 'approved', 1767323045900, 900, 12, NULL, 'fixture-tab-paid', 1767323045000, NULL, NULL, NULL, NULL);
INSERT INTO "mcp_activity" ("id", "type", "tool_name", "session_id", "client_name", "client_version", "risk_class", "connection_id", "connection_name", "db_name", "args_summary", "args_full", "outcome", "error", "approval_decision", "approval_decided_at", "approval_latency_ms", "duration_ms", "operation_log_id", "tab_id", "created_at", "operation_id", "submitted_digest", "executed_digest", "modified_by_user") VALUES ('sfZj8pMnw1FVhwE2r3ohc', 'tool_call', 'query_execute', 'fixture-mcp-session', 'Fixture Client', '1.0.0', 'read', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', '{"database":"shop","language":"javascript"}', NULL, 'success', NULL, 'approved', 1792055282000, 2000, 4, 'K17gbdRttm-mPq0izrf8r', 'fixture-v2-tab-run', 1792055280000, 'fixture-op-mcp', 'sha256:fixture-submitted', 'sha256:fixture-executed', 1);
INSERT INTO "mcp_settings" ("id", "enabled", "token", "review_mode_enabled", "port", "scope", "tool_policy", "activity_args_mode", "blocked_categories", "blocked_tools", "skip_query_tabs", "updated_at", "tools_to_review") VALUES (1, 1, '$ENC$j4tRyUE0dMhwGcQP$Z7SoPXXdVH0LjbJcbbDeXQ==$38V4shTrWXY7PN2hPeZLUwZUSQi2qg==', 1, 27321, '{"mode":"selected","connections":[{"connectionId":"fixture-conn-scram","databases":["shop"]}]}', '{"workspace":"allow","appDelete":"ask","database":"ask","toolOverrides":{"activity_clear":"allow"}}', 'full', '["clone-data"]', '["profile_delete"]', 1, 1791374800, '[]');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('v1-baseline', 1, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', NULL);
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m01-connections-identity', 2, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"profiles":7}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m01-favorites-set-null', 3, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"favorites":2,"markdown":1,"danglingConnectionIds":0}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m02-favorites-former-name', 4, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"favorites":2}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m04-mongodb-catalog-listings', 5, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"databases":1,"collections":1,"indexes":1}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m04-sidebar-nodes', 6, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"orphans":0,"duplicates":0,"added":6}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m04-tree-child-ids', 7, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"mapped":0,"unreadable":0}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m07-mcp-activity-identity', 8, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"activityRows":1}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m07-mcp-tools-to-review', 9, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"rows":1,"blockedV1":1,"marked":0,"overrides":1}');
INSERT INTO "migration_ledger" ("stage_id", "ordinal", "app_version", "applied_at", "detected_format", "backup_file", "details") VALUES ('m07-tabs-drop-page-size', 10, '2.0.0-rc.1', 1792054800000, 'v1:v1.14.0', 'monghoul.db', '{"tabs":9,"droppedValues":0}');
INSERT INTO "mongodb_catalog_listings" ("connection_id", "listing", "database", "collection", "state", "listed_at") VALUES ('fixture-conn-scram', 'databases', '', '', 'complete', 1792054800000);
INSERT INTO "mongodb_catalog_listings" ("connection_id", "listing", "database", "collection", "state", "listed_at") VALUES ('fixture-conn-scram', 'collections', 'shop', '', 'complete', 1792054800000);
INSERT INTO "mongodb_catalog_listings" ("connection_id", "listing", "database", "collection", "state", "listed_at") VALUES ('fixture-conn-scram', 'indexes', 'shop', 'orders', 'stale', 1791374800000);
INSERT INTO "mongodb_catalog_listings" ("connection_id", "listing", "database", "collection", "state", "listed_at") VALUES ('fixture-conn-scram', 'collections', 'analytics', '', 'complete', 1792054800000);
INSERT INTO "mongodb_catalog_listings" ("connection_id", "listing", "database", "collection", "state", "listed_at") VALUES ('fixture-conn-scram', 'indexes', 'analytics', 'events', 'complete', 1792054800000);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('cS7nMRzbDXeuB9mlRuG0T', 'query', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', 'db.orders.find({ status: ''paid'' })', NULL, 12, 'success', NULL, NULL, NULL, 1767323045);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('ixoDY8dzgFYpqELc4HT3u', 'query', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', 'db.orders.find({ status: "paid" })', '[{"_id":{"__type":"[Max depth reached]","value":"[Max depth reached]"},"status":"paid"},{"_id":{"__type":"[Max depth reached]","value":"[Max depth reached]"},"status":"paid"}]', 9, 'success', NULL, '{"documentCount":2}', 'user', 1792055100);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('680LFlt2UCaHdXxtZVBae', 'create', 'fixture-conn-scram', 'Fixture SCRAM', 'analytics', 'events', 'db.getCollection("events").createIndex({"ts":-1})', NULL, 14, 'success', NULL, '{"result":{"name":"ts_-1"}}', 'user', 1792055160);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('g682yQkiG65q5G1O6_TlR', 'export', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', NULL, NULL, 30, 'success', NULL, '{"documentCount":2,"filePath":"/home/fixture/exports/orders.json","format":"json"}', 'user', 1792055220);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('bYAbCcZFQOwOdeakP5CLC', 'export', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', NULL, NULL, 3, 'error', 'EACCES: permission denied, open ''/home/fixture/exports/locked/orders.csv''', NULL, 'user', 1792055250);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('K17gbdRttm-mPq0izrf8r', 'query', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', 'db.orders.countDocuments({})', '2', 4, 'success', NULL, '{"documentCount":1}', 'mcp', 1792055280);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('uc48kro69lmhhpykIT_FZ', 'import', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', NULL, NULL, NULL, 7, 'cancelled', NULL, '{"dirPath":"/home/fixture/dumps/shop","format":"json"}', 'user', 1792055340);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('0e026cc0-74ac-4136-972a-db7d4dd09e4b', 'Panel 1', 'fixture-v2-tab-run', 1791374799, 1792055040);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('fixture-panel-side', NULL, 'fixture-tab-json', 1791374800, 1791374800);
INSERT INTO "pinned_collections" ("id", "connection_id", "db_name", "collection_name", "sort_order", "created_at") VALUES ('fixture-pin-orders', 'fixture-conn-scram', 'shop', 'orders', 0, 1791374800);
INSERT INTO "pinned_collections" ("id", "connection_id", "db_name", "collection_name", "sort_order", "created_at") VALUES ('20000000-0000-4000-8000-00000000000d', 'fixture-conn-scram', 'analytics', 'events', 1, 1792054860);
INSERT INTO "schema_curation" ("id", "connection_id", "db_name", "collection_name", "curation", "updated_at") VALUES ('["fixture-conn-scram","shop","orders"]', 'fixture-conn-scram', 'shop', 'orders', '{"rules":{"enabled":true,"maxValues":20,"maxRatio":0.2,"includeNumbers":false,"includeArrayItems":true},"fields":[{"path":["status"],"mode":"always","edits":[{"value":"refunded","kind":"add","at":"2026-01-02T03:04:05.000Z"}]},{"path":["total"],"mode":"never"}]}', 1791374800058);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('8255043a-14f0-4d12-a538-263e01351086', 'favorites', 'folder', NULL, 0, 'Reports', 0, NULL, 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('91270a51-9472-4f22-b4e5-7901108cc2b8', 'favorites', 'folder', '8255043a-14f0-4d12-a538-263e01351086', 0, 'Archive', 0, NULL, 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('76dee3a2-60bc-42fe-bff9-5889710c990c', 'favorites', 'favorite_query', '8255043a-14f0-4d12-a538-263e01351086', 1, NULL, 0, 'fixture-fav-orders', 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('03462fb0-26df-4e5a-888c-b546f8741bd3', 'favorites', 'favorite_query', '8255043a-14f0-4d12-a538-263e01351086', 2, NULL, 0, 'fixture-fav-notes', 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('92400da2-b865-4cfe-9c2f-64af89d0cc67', 'connections', 'folder', NULL, 0, 'Servers', 0, NULL, 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('dcf4111e-3735-4ef6-8824-07b713d0bf34', 'connections', 'connection', '92400da2-b865-4cfe-9c2f-64af89d0cc67', 0, NULL, 0, 'fixture-conn-scram', 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('c575bd31-48ea-4157-bcc5-ed9f59ef6dcd', 'pinned', 'pinned_collection', NULL, 0, NULL, 0, 'fixture-pin-orders', 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('20000000-0000-4000-8000-000000000001', 'connections', 'connection', NULL, 1, NULL, 0, 'fixture-conn-aws', 1792054800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('20000000-0000-4000-8000-000000000002', 'connections', 'connection', NULL, 2, NULL, 0, 'fixture-conn-x509', 1792054800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('20000000-0000-4000-8000-000000000003', 'connections', 'connection', NULL, 3, NULL, 0, 'fixture-conn-kerberos', 1792054800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('20000000-0000-4000-8000-000000000005', 'connections', 'connection', NULL, 5, NULL, 0, 'fixture-conn-atlas', 1792054800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('20000000-0000-4000-8000-000000000006', 'connections', 'connection', NULL, 6, NULL, 0, 'fixture-conn-atlas-sa', 1792054800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('20000000-0000-4000-8000-00000000000e', 'pinned', 'pinned_collection', NULL, 1, NULL, 0, '20000000-0000-4000-8000-00000000000d', 1792054860);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('20000000-0000-4000-8000-000000000010', 'favorites', 'favorite_query', NULL, 1, NULL, 0, '20000000-0000-4000-8000-00000000000f', 1792054920);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-recent', 'Recent orders', 'Orders from the last day', 'db.orders.find({ createdAt: { $gt: new Date(Date.now() - 86400000) } })', 0, 0, 1791374800, 1791374800);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-default', 'Default query', 'The code a new query tab starts with', 'db.getCollection(''orders'').find({}).limit(50)', 1, 1, 1791374800, 1791374800);
INSERT INTO "tab_results" ("tab_id", "result", "updated_at") VALUES ('fixture-tab-paid', '{"value":[{"_id":{"$oid":"65f000000000000000000001"},"status":"paid","total":120},{"_id":{"$oid":"65f000000000000000000002"},"status":"paid","total":340}],"executedAt":"2026-01-02T03:04:05.000Z","executionTimeMs":9,"collectionName":"orders"}', 1791374800);
INSERT INTO "tab_results" ("tab_id", "result", "updated_at") VALUES ('fixture-v2-tab-run', '{"value":[{"_id":{"__type":"ObjectId","value":"65f000000000000000000001"},"status":"paid"},{"_id":{"__type":"ObjectId","value":"65f000000000000000000002"},"status":"paid"}],"executedAt":"2026-10-15T09:04:05.000Z","executionTimeMs":9,"collectionName":"orders","hasMore":false,"resultLimit":100,"operationId":"fixture-op-tab-run","runTarget":{"connectionId":"fixture-conn-scram","database":"shop","configRevision":1},"executing":false,"version":1}', 1792055045);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-orders', 'query', 'shop.orders', 0, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' }).limit(20)"}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-paid', 'query', 'Paid orders', 0, '0e026cc0-74ac-4136-972a-db7d4dd09e4b', 'fixture-fav-orders', '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' })"}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-notes', 'markdown', 'Shop notes', 1, '0e026cc0-74ac-4136-972a-db7d4dd09e4b', 'fixture-fav-notes', '{"content":"# Shop notes\n\nRefunds go through the support queue."}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-json', 'json-viewer', 'order.json', 0, 'fixture-panel-side', NULL, '{"content":"{ \"sku\": \"A-100\", \"qty\": 2 }","language":"json"}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-monitor', 'cluster-monitor', 'Fixture SCRAM monitor', 1, 'fixture-panel-side', NULL, '{"connectionId":"fixture-conn-scram","pollIntervalMs":5000}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-users', 'user-management', 'Fixture SCRAM users', 2, 'fixture-panel-side', NULL, '{"connectionId":"fixture-conn-scram"}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-map', 'database-map', 'shop map', 2, '0e026cc0-74ac-4136-972a-db7d4dd09e4b', NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","selectedCollection":"orders"}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-closed', 'query', 'Customer count', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.customers.countDocuments()"}', 1791374800, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-tab-detached', 'query', 'Pending orders', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''pending'' })"}', NULL, 1791374800, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "created_at", "updated_at") VALUES ('fixture-v2-tab-run', 'query', 'Paid orders (2.0)', 3, '0e026cc0-74ac-4136-972a-db7d4dd09e4b', NULL, '{"version":1,"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: \"paid\" })","mcpResultLimit":100,"origin":"mcp"}', NULL, 1792055040, 1792055040, 1792055040);
INSERT INTO "themes" ("id", "name", "config", "is_built_in", "created_at", "updated_at") VALUES ('fixture-theme-dusk', 'Fixture Dusk', '{"id":"fixture-theme-dusk","name":"Fixture Dusk","isBuiltIn":false,"colors":{"primary":"#4f8cff","background":"#14181f","foreground":"#e6e9ef"}}', 0, 1791374800, 1791374800);
INSERT INTO "ui_state" ("id", "sidebar_width", "sidebar_visible", "expanded_tree_items", "collapsed_sections", "main_window_bounds", "active_theme_id", "log_retention_limit", "log_response_mode", "log_response_max_size_kb", "telemetry_enabled", "installed_at", "launch_count", "last_version", "session_started_at", "session_ended_at", "session_version", "tips_enabled", "auto_update_enabled", "dismissed_tips", "device_id", "secret_key_id", "secrets_migrated_at", "date_display_format", "keybinding_overrides", "updated_at", "default_result_view", "auto_schema_analysis", "schema_sample_size", "feature_visibility") VALUES (1, 321, 1, '["connection:fixture-conn-scram","db:fixture-conn-scram\u001eshop"]', '{"favorites":false,"pinned":false,"connections":false}', NULL, 'fixture-theme-dusk', 500, 'stripped', 10, 1, NULL, 0, NULL, NULL, NULL, NULL, 1, 1, NULL, 'test-device-0000-1111-2222', NULL, NULL, 'iso', '{"tab.close":["mod+KeyQ"],"sidebar.focusSearch":null}', 1791374800, NULL, 1, 50, '{"footer.hotkeys":false,"sidebar.pinned":false}');
INSERT INTO "workspace" ("id", "layout", "active_panel_id", "created_at", "updated_at") VALUES (1, '{"type":"split","direction":"horizontal","children":[{"type":"panel","panelId":"0e026cc0-74ac-4136-972a-db7d4dd09e4b"},{"type":"panel","panelId":"fixture-panel-side"}],"sizes":[60,40]}', '0e026cc0-74ac-4136-972a-db7d4dd09e4b', 1791374799, 1792055040);
