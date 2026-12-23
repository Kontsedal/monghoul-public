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
    , auto_schema_analysis TEXT, schema_sample_size TEXT, store_result_docs TEXT);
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
CREATE TABLE favorite_queries (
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
      updated_at INTEGER NOT NULL, tree_config TEXT,
      FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE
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
    );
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
CREATE TABLE tabs (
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
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('3494781d-2af5-4dc3-a2b7-607ca35ae736', 'e97b2a23-015c-4d37-8ef4-0c47b3d3d74e', 'orders', 'collection', '{"dataSize":1024,"storageSize":4096,"documentCount":2,"avgDocumentSize":512,"indexCount":2,"totalIndexSize":4096,"calculatedAt":"2026-10-07T12:06:40.420Z"}', '{"fields":[{"name":"_id","types":["ObjectId"],"count":2},{"name":"status","types":["String"],"count":2,"enumValues":["paid","pending"],"values":[{"value":"paid","type":"String","count":1},{"value":"pending","type":"String","count":1}]},{"name":"total","types":["Int32"],"count":2},{"name":"customerId","types":["ObjectId"],"count":2}],"sampleSize":50,"analyzedAt":"2026-01-02T03:04:05.000Z","version":2,"documentCount":2,"origin":"modal"}', NULL, 1791374800, 1791374800);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('716ff9af-de3a-4d63-8550-43488c741aff', 'e97b2a23-015c-4d37-8ef4-0c47b3d3d74e', 'customers', 'collection', NULL, NULL, '{"hasValidator":true,"level":"moderate","action":"warn"}', 1791374800, 1791374800);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs") VALUES ('fixture-conn-scram', 'Fixture SCRAM', 'mongodb://fixture-user@127.0.0.1:27017/?authSource=admin', '#4f8cff', NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"scram-sha-256","authSource":"admin","username":"fixture-user","password":"$ENC$v2.cLKDkMr9N13Si4nm$y7ahiZWgvQ0DEmFYPMZ4vw==$/W94Sz9MTmrjnoW5fg6DKtjB","savePassword":true}', '{"enabled":true,"host":"bastion.example.invalid","port":22,"username":"fixture-ssh","authMethod":"password","password":"$ENC$v2.Q0wrc6thjcwFWWQR$ItCs3IKGi1XQ3PPouf4PZA==$/9TaJigB2IkSMYR7at6kQcCZ"}', NULL, NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs") VALUES ('fixture-conn-aws', 'Fixture AWS', 'mongodb://cluster.example.invalid:27017/', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"aws-iam","awsAccessKeyId":"AKIAFIXTURE0000","awsSecretAccessKey":"$ENC$v2.xtgjtYfEgGv7QtY2$O9lfQygu1NUAeUcLfZtGqQ==$SSiJIrmprNSDaKtBqnHUBkpj","awsSessionToken":"$ENC$v2.ixs4tS1Mx/jki4Ht$sWAZPPHbW2fm/a4YUo+h9w==$5F0e+WCcoZ0lXgkgeb3BrP4="}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs") VALUES ('fixture-conn-x509', 'Fixture X.509', 'mongodb://x509.example.invalid:27017/?authMechanism=MONGODB-X509&tls=true', NULL, NULL, 2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"x509","x509CertificatePath":"/fixtures/certs/client.pem","x509CertificatePassphrase":"$ENC$v2.R6oUZr1FgiAjjWtG$T3/Gg6mQbkAkqyBnM1R+bw==$DOrwD6iVMl1wzdF5q4Wy3gH/QCW02i0="}', NULL, '{"enabled":true,"allowInvalidCertificates":false,"caCertificatePath":"/fixtures/certs/ca.pem"}', NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs") VALUES ('fixture-conn-kerberos', 'Fixture Kerberos', 'mongodb://kerberos.example.invalid:27017/?authMechanism=GSSAPI&authSource=%24external', NULL, NULL, 3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"kerberos","username":"fixture-principal@EXAMPLE.INVALID","kerberosServiceName":"mongodb","kerberosCredentialCache":"/fixtures/krb5cc_fixture"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs") VALUES ('fixture-conn-ldap', 'Fixture LDAP', 'mongodb://ldap.example.invalid:27017/?authMechanism=PLAIN&authSource=%24external', NULL, NULL, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"ldap","username":"fixture-ldap-user","password":"$ENC$v2.i8WN08efQkUNltPr$4cFpnBITDzCkp2Lki7V8Lw==$jzTDdmSaJlXPnQ9J5w5dakd7Wn/n","savePassword":true,"ldapUsername":"fixture-ldap-user@example.invalid"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs") VALUES ('fixture-conn-atlas', 'Fixture Atlas', 'mongodb+srv://cluster0.example.invalid/', NULL, NULL, 5, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"scram-sha-256","username":"fixture-atlas-user","password":"$ENC$v2.jEEGIq/oxg6CFA/1$nrWOWmsGYyscBLuwgmS3ag==$wtE35eD4RdJ2eAXAoNA+rF+iSvgXou3Fww==","savePassword":true}', NULL, NULL, NULL, NULL, '{"authType":"api-key","projectId":"fixture0000000000000000a1","publicKey":"fixtureatlaspub","privateKey":"$ENC$v2.xAd6wguyvOk9KOZx$Do1gGl7BIqhk/TRcyzxQ5Q==$nBO0pG8/Mtnfca33alf5F91tPxHFhjN5/A==","clusterName":"Cluster0"}', NULL, 1791374800, 1791374800, NULL, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size", "store_result_docs") VALUES ('fixture-conn-atlas-sa', 'Fixture Atlas service account', 'mongodb+srv://cluster1.example.invalid/', NULL, NULL, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"none"}', NULL, NULL, NULL, NULL, '{"authType":"service-account","projectId":"fixture0000000000000000a2","clientId":"mdb_sa_id_fixture0001","clientSecret":"$ENC$v2.ZViv7KqmeHIoDcE3$2vAbijqF2OZy4VslOmVy6Q==$V4rcIpQ8QqT64rkHk6lji592Tk9SJVznzUvd","secretExpiresAt":"2027-01-02T00:00:00.000Z","clusterName":"Cluster1"}', NULL, 1791374800, 1791374800, NULL, NULL, NULL);
INSERT INTO "database_map_relationships" ("id", "connection_id", "db_name", "source_collection", "source_path", "target_collection", "target_path", "tier", "score", "evidence", "verdict", "verdict_origin", "verdict_at", "origin", "note", "mcp_client", "created_at", "updated_at") VALUES ('fixture-map-orders-customer', 'fixture-conn-scram', 'shop', 'orders', 'customerId', 'customers', '_id', 'likely', 72, NULL, 'confirmed', 'user', 1767323045000, 'user', 'Every order names its customer.', NULL, 1767323045000, 1767323045000);
INSERT INTO "database_map_scans" ("id", "connection_id", "db_name", "status", "options", "checkpoint", "collections", "summary", "snapshot", "started_at", "finished_at", "updated_at") VALUES ('fixture-map-scan-shop', 'fixture-conn-scram', 'shop', 'finished', '{"sampleSize":100,"deadlineSeconds":60,"verify":true}', '{"done":["customers","orders"]}', '{"customers":{"kind":"collection","documents":1,"read":true,"sampled":1,"status":"done"},"orders":{"kind":"collection","documents":2,"read":true,"sampled":2,"status":"done"}}', '{"progress":{"collectionsDone":2,"collectionsTotal":2},"budget":{"valuesChecked":2,"valuesBudget":2000,"commands":6},"found":{"verified":0,"likely":1},"gaps":[],"elapsedMs":840}', NULL, 1767323045000, 1767323045840, 1767323045840);
INSERT INTO "databases" ("id", "connection_id", "name", "stats", "created_at", "updated_at") VALUES ('e97b2a23-015c-4d37-8ef4-0c47b3d3d74e', 'fixture-conn-scram', 'shop', '{"dataSize":2048,"storageSize":8192,"indexSize":4096,"calculatedAt":"2026-10-07T12:06:40.417Z"}', 1791374800, 1791374800);
INSERT INTO "detached_windows" ("id", "tab_id", "bounds", "created_at", "updated_at") VALUES ('774c0ead-00d7-4adc-94f9-871c621d7306', 'fixture-tab-detached', '{"x":140,"y":90,"width":960,"height":640}', 1791374800, 1791374800);
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "db_name", "code", "description", "last_used_at", "sort_order", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "page_size", "created_at", "updated_at", "tree_config") VALUES ('fixture-fav-orders', 'query', 'Big orders', 'fixture-conn-scram', 'shop', 'db.orders.find({ total: { $gt: 100 } })', NULL, NULL, 0, 'table', '"[\"status\"]"', 'secondaryPreferred', '"{\"chartType\":\"bar\",\"xAxisField\":\"status\",\"aggregation\":\"count\"}"', '"{\"sortColumn\":\"total\",\"sortDirection\":\"desc\"}"', 50, 1791374800, 1791374800, '"{\"keyColWidth\":180}"');
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "db_name", "code", "description", "last_used_at", "sort_order", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "page_size", "created_at", "updated_at", "tree_config") VALUES ('fixture-fav-notes', 'markdown', 'Shop notes', NULL, NULL, '# Shop notes

Refunds go through the support queue.', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, 1791374800, 1791374800, NULL);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('421178bc-5a8f-47c0-9939-d63cc9047a9c', '3494781d-2af5-4dc3-a2b7-607ca35ae736', '_id_', '{"_id":1}', '{}', '{"size":2048}', 1791374800, 1791374800);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('295de2bc-5bf6-464a-8090-c5e1890d456e', '3494781d-2af5-4dc3-a2b7-607ca35ae736', 'status_1_total_-1', '{"status":1,"total":-1}', '{}', '{"size":2048,"accessOps":3,"accessSince":"2026-01-02T03:04:05.000Z"}', 1791374800, 1791374800);
INSERT INTO "kv" ("key", "value") VALUES ('lastSeenVersion', '1.14.1');
INSERT INTO "kv" ("key", "value") VALUES ('databaseMap.hiddenFindings:fixture-conn-scram:shop', '["no-index:orders:customerId"]');
INSERT INTO "license" ("id", "tier", "license_key", "subscription_id", "account_id", "customer_email", "plan_type", "activated_at", "expires_at", "signature", "downgrade_reason", "unverified_since", "updated_at") VALUES (1, 'pro', '$ENC$v2.8gO3KmVI41JsDLYh$k1E1OTUWDGTMqmW7SvZ4GQ==$YGw08YBBrJtKrCBeSursIi4PcUPQwD4c', '4242', '1717', '$ENC$v2.l/NtgkNbH4C7cpem$IHUoUqMYzCkc4FaT9o+rzA==$NxmMogpH+ijHNI/62wGRA+pHWJEbowccbtVOQ2c=', 'lifetime', 1767323045000, NULL, '160b5104f45c9e6787e31fbbd1e207a3cb082044efe5b65bed1f54ca61ad951e', NULL, NULL, 1791374800530);
INSERT INTO "mcp_activity" ("id", "type", "tool_name", "session_id", "client_name", "client_version", "risk_class", "connection_id", "connection_name", "db_name", "args_summary", "args_full", "outcome", "error", "approval_decision", "approval_decided_at", "approval_latency_ms", "duration_ms", "operation_log_id", "tab_id", "created_at") VALUES ('JpT06KD_zoxv5FribzPvE', 'tool_call', 'execute_query', 'fixture-session-0001', 'Fixture Client', '1.0.0', 'destructive', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', '{"code":"db.orders.find({ status: ''paid'' })"}', NULL, 'success', NULL, 'approved', 1767323045900, 900, 12, NULL, 'fixture-tab-paid', 1767323045000);
INSERT INTO "mcp_settings" ("id", "enabled", "token", "review_mode_enabled", "port", "scope", "tool_policy", "activity_args_mode", "blocked_categories", "blocked_tools", "skip_query_tabs", "updated_at") VALUES (1, 1, '$ENC$v2.W315ZZONFkhF+ZCi$4G20Xl9sIr7gSh1dj8j97A==$iwDEj4i4bMs8Du4sdooOHJioxcOcmQ==', 1, 27321, '{"mode":"selected","connections":[{"connectionId":"fixture-conn-scram","databases":["shop"]}]}', '{"workspace":"allow","appDelete":"ask","database":"ask","toolOverrides":{"clear_operation_logs":"allow"}}', 'full', '["clone-data"]', '["delete_connection"]', 1, 1791374800);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('bNOJnptN44vPNhRMjIvc2', 'query', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', 'db.orders.find({ status: ''paid'' })', NULL, 12, 'success', NULL, NULL, NULL, 1767323045);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('2135b58f-7d6e-4d26-b23d-d5399dbeee1f', 'Panel 1', 'fixture-tab-paid', 1791374800, 1791374800);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('fixture-panel-side', NULL, 'fixture-tab-json', 1791374800, 1791374800);
INSERT INTO "pinned_collections" ("id", "connection_id", "db_name", "collection_name", "sort_order", "created_at") VALUES ('fixture-pin-orders', 'fixture-conn-scram', 'shop', 'orders', 0, 1791374800);
INSERT INTO "schema_curation" ("id", "connection_id", "db_name", "collection_name", "curation", "updated_at") VALUES ('["fixture-conn-scram","shop","orders"]', 'fixture-conn-scram', 'shop', 'orders', '{"rules":{"enabled":true,"maxValues":20,"maxRatio":0.2,"includeNumbers":false,"includeArrayItems":true},"fields":[{"path":["status"],"mode":"always","edits":[{"value":"refunded","kind":"add","at":"2026-01-02T03:04:05.000Z"}]},{"path":["total"],"mode":"never"}]}', 1791374800424);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('95df4ea1-af4d-43a1-8688-cf60e6cf39d4', 'favorites', 'folder', NULL, 0, 'Reports', 0, NULL, 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('bd42ba25-bde9-4436-b2ed-16599dca18c8', 'favorites', 'folder', '95df4ea1-af4d-43a1-8688-cf60e6cf39d4', 0, 'Archive', 0, NULL, 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('ff35e23e-054a-42c3-955b-0ac8f093e038', 'favorites', 'favorite_query', '95df4ea1-af4d-43a1-8688-cf60e6cf39d4', 1, NULL, 0, 'fixture-fav-orders', 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('fb18d434-fedc-492a-8df1-1619cc911b75', 'favorites', 'favorite_query', '95df4ea1-af4d-43a1-8688-cf60e6cf39d4', 2, NULL, 0, 'fixture-fav-notes', 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('0113dcbc-d218-45c9-9260-0dae85ed606c', 'connections', 'folder', NULL, 0, 'Servers', 0, NULL, 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('89529353-03d0-4738-a2b7-0aea01970f61', 'connections', 'connection', '0113dcbc-d218-45c9-9260-0dae85ed606c', 0, NULL, 0, 'fixture-conn-scram', 1791374800);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('fff8e71a-a096-4031-b260-e4202f83059c', 'pinned', 'pinned_collection', NULL, 0, NULL, 0, 'fixture-pin-orders', 1791374800);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-recent', 'Recent orders', 'Orders from the last day', 'db.orders.find({ createdAt: { $gt: new Date(Date.now() - 86400000) } })', 0, 0, 1791374800, 1791374800);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-default', 'Default query', 'The code a new query tab starts with', 'db.getCollection(''orders'').find({}).limit(50)', 1, 1, 1791374800, 1791374800);
INSERT INTO "tab_results" ("tab_id", "result", "updated_at") VALUES ('fixture-tab-paid', '{"value":[{"_id":{"$oid":"65f000000000000000000001"},"status":"paid","total":120},{"_id":{"$oid":"65f000000000000000000002"},"status":"paid","total":340}],"executedAt":"2026-01-02T03:04:05.000Z","executionTimeMs":9,"collectionName":"orders"}', 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-orders', 'query', 'shop.orders', 0, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' }).limit(20)"}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-paid', 'query', 'Paid orders', 0, '2135b58f-7d6e-4d26-b23d-d5399dbeee1f', 'fixture-fav-orders', '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' })"}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-notes', 'markdown', 'Shop notes', 1, '2135b58f-7d6e-4d26-b23d-d5399dbeee1f', 'fixture-fav-notes', '{"content":"# Shop notes\n\nRefunds go through the support queue."}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-json', 'json-viewer', 'order.json', 0, 'fixture-panel-side', NULL, '{"content":"{ \"sku\": \"A-100\", \"qty\": 2 }","language":"json"}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-monitor', 'cluster-monitor', 'Fixture SCRAM monitor', 1, 'fixture-panel-side', NULL, '{"connectionId":"fixture-conn-scram","pollIntervalMs":5000}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-users', 'user-management', 'Fixture SCRAM users', 2, 'fixture-panel-side', NULL, '{"connectionId":"fixture-conn-scram"}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-map', 'database-map', 'shop map', 2, '2135b58f-7d6e-4d26-b23d-d5399dbeee1f', NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","selectedCollection":"orders"}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-closed', 'query', 'Customer count', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.customers.countDocuments()"}', 1791374800, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-detached', 'query', 'Pending orders', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''pending'' })"}', NULL, 1791374800, NULL, 1791374800, 1791374800);
INSERT INTO "themes" ("id", "name", "config", "is_built_in", "created_at", "updated_at") VALUES ('fixture-theme-dusk', 'Fixture Dusk', '{"id":"fixture-theme-dusk","name":"Fixture Dusk","isBuiltIn":false,"colors":{"primary":"#4f8cff","background":"#14181f","foreground":"#e6e9ef"}}', 0, 1791374800, 1791374800);
INSERT INTO "ui_state" ("id", "sidebar_width", "sidebar_visible", "expanded_tree_items", "collapsed_sections", "main_window_bounds", "active_theme_id", "log_retention_limit", "log_response_mode", "log_response_max_size_kb", "telemetry_enabled", "installed_at", "launch_count", "last_version", "session_started_at", "session_ended_at", "session_version", "tips_enabled", "auto_update_enabled", "dismissed_tips", "device_id", "secret_key_id", "secrets_migrated_at", "date_display_format", "keybinding_overrides", "updated_at", "default_result_view", "auto_schema_analysis", "schema_sample_size", "feature_visibility") VALUES (1, 321, 1, '["connection:fixture-conn-scram","db:fixture-conn-scram\u001eshop"]', '{"favorites":false,"pinned":false,"connections":false}', NULL, 'fixture-theme-dusk', 500, 'stripped', 10, 1, NULL, 0, NULL, NULL, NULL, NULL, 1, 1, NULL, 'test-device-0000-1111-2222', '72cd6e8422c407fb6d098690f1130b7d', 1791374800538, 'iso', '{"tab.close":["mod+KeyQ"],"sidebar.focusSearch":null}', 1791374800, NULL, 1, 50, '{"footer.hotkeys":false,"sidebar.pinned":false}');
INSERT INTO "workspace" ("id", "layout", "active_panel_id", "created_at", "updated_at") VALUES (1, '{"type":"split","direction":"horizontal","children":[{"type":"panel","panelId":"2135b58f-7d6e-4d26-b23d-d5399dbeee1f"},{"type":"panel","panelId":"fixture-panel-side"}],"sizes":[60,40]}', '2135b58f-7d6e-4d26-b23d-d5399dbeee1f', 1791374800, 1791374800);
