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
      , auto_schema_analysis TEXT, schema_sample_size TEXT);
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
        type TEXT NOT NULL CHECK(type IN ('query', 'markdown', 'json-viewer', 'cluster-monitor', 'user-management')),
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
        tips_enabled INTEGER DEFAULT 1,
        auto_update_enabled INTEGER DEFAULT 1,
        dismissed_tips TEXT,
        device_id TEXT,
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
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('6ae57bae-7f8f-4503-8fa6-7550546e1331', '8f914d3d-3081-491c-8c88-624624a80b8a', 'orders', 'collection', '{"dataSize":1024,"storageSize":4096,"documentCount":2,"avgDocumentSize":512,"indexCount":2,"totalIndexSize":4096,"calculatedAt":"2026-10-07T12:06:39.523Z"}', '{"fields":[{"name":"_id","types":["ObjectId"],"count":2},{"name":"status","types":["string"],"count":2,"enumValues":["paid","pending"]},{"name":"total","types":["number"],"count":2},{"name":"customerId","types":["ObjectId"],"count":2}],"sampleSize":50,"analyzedAt":"2026-10-07T12:06:39.526Z"}', NULL, 1791374799, 1791374799);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('e792859a-a4f3-48da-a657-398ec5412971', '8f914d3d-3081-491c-8c88-624624a80b8a', 'customers', 'collection', NULL, NULL, '{"hasValidator":true,"level":"moderate","action":"warn"}', 1791374799, 1791374799);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size") VALUES ('fixture-conn-scram', 'Fixture SCRAM', 'mongodb://fixture-user:fixture-uri-secret@127.0.0.1:27017/?authSource=admin', '#4f8cff', NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"scram-sha-256","authSource":"admin","username":"fixture-user","password":"$ENC$BIynKA8i8Pu0GZD2$tZvEphskEDymEMQ60ZTdVw==$7QA2djDKwap/McnapxNybYEy","savePassword":true}', '{"enabled":true,"host":"bastion.example.invalid","port":22,"username":"fixture-ssh","authMethod":"password","password":"$ENC$LiF/73Q1hP/UyTBq$YPjfkWYtQqIn8BZzvq7lUQ==$xJDOa1KHeccDirI/qYKlHEIo"}', NULL, NULL, NULL, NULL, NULL, 1791374799, 1791374799, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size") VALUES ('fixture-conn-aws', 'Fixture AWS', 'mongodb://cluster.example.invalid:27017/', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"aws-iam","awsAccessKeyId":"AKIAFIXTURE0000","awsSecretAccessKey":"$ENC$iaSMCgb/Qm9O+Sos$PlYtoHQQLt/n0lEozaYIkQ==$3egr0xa+SCdPaZRZm+f23Rr9","awsSessionToken":"$ENC$rTrh3WhwBEHD1ou9$Ij1WFhZOavZJ3v9f9RvPdQ==$KsggaiAxo8p6hKcFQsC8ZvI="}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374799, 1791374799, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size") VALUES ('fixture-conn-x509', 'Fixture X.509', 'mongodb://x509.example.invalid:27017/?authMechanism=MONGODB-X509&tls=true', NULL, NULL, 2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"x509","x509CertificatePath":"/fixtures/certs/client.pem","x509CertificatePassphrase":"$ENC$SU/c0bwCEr7vnAKu$xHFUb5ZIe5Y33WC8eokkDA==$ORttgH1G375dK+TO6AUk9eGplRSpXqI="}', NULL, '{"enabled":true,"allowInvalidCertificates":false,"caCertificatePath":"/fixtures/certs/ca.pem"}', NULL, NULL, NULL, NULL, 1791374799, 1791374799, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size") VALUES ('fixture-conn-kerberos', 'Fixture Kerberos', 'mongodb://kerberos.example.invalid:27017/?authMechanism=GSSAPI&authSource=%24external', NULL, NULL, 3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"kerberos","username":"fixture-principal@EXAMPLE.INVALID","kerberosServiceName":"mongodb","kerberosCredentialCache":"/fixtures/krb5cc_fixture"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374799, 1791374799, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size") VALUES ('fixture-conn-ldap', 'Fixture LDAP', 'mongodb://ldap.example.invalid:27017/?authMechanism=PLAIN&authSource=%24external', NULL, NULL, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"ldap","username":"fixture-ldap-user","password":"$ENC$zXMARJjfRxN2E2bO$Gye0S7UZF5yW9ag6IUjBTQ==$quwxU2M9jAFFtghYxnlOakEyPDqj","savePassword":true,"ldapUsername":"fixture-ldap-user@example.invalid"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374799, 1791374799, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size") VALUES ('fixture-conn-atlas', 'Fixture Atlas', 'mongodb+srv://cluster0.example.invalid/', NULL, NULL, 5, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"scram-sha-256","username":"fixture-atlas-user","password":"$ENC$rMDDteKpGWoQTSaq$VWveeSqa1yU9TPzRgSsn+A==$vEK1s0ufW00kSoIWbX/idBNo6PeXQYoy5g==","savePassword":true}', NULL, NULL, NULL, NULL, '{"authType":"api-key","projectId":"fixture0000000000000000a1","publicKey":"fixtureatlaspub","privateKey":"$ENC$5jM8vWX3Xplciq60$xM+Y0GyAoDn4MU7LVQFbqg==$MW6CGzBpystFlusVPq8ZCziMXETv7l60Ew==","clusterName":"Cluster0"}', NULL, 1791374799, 1791374799, NULL, NULL);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "result_cap", "auto_explain", "auto_run_on_open", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "atlas_config", "server_version", "created_at", "updated_at", "auto_schema_analysis", "schema_sample_size") VALUES ('fixture-conn-atlas-sa', 'Fixture Atlas service account', 'mongodb+srv://cluster1.example.invalid/', NULL, NULL, 6, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"none"}', NULL, NULL, NULL, NULL, '{"authType":"service-account","projectId":"fixture0000000000000000a2","clientId":"mdb_sa_id_fixture0001","clientSecret":"$ENC$LXKf8RfrjogJSZ5F$VnR4aXfXowzHKKW8qEGZHg==$1LQ3IiY4gDrJ/fv2WGFnX1bRJ98v5iUmbdoQ","secretExpiresAt":"2027-01-02T00:00:00.000Z","clusterName":"Cluster1"}', NULL, 1791374799, 1791374799, NULL, NULL);
INSERT INTO "databases" ("id", "connection_id", "name", "stats", "created_at", "updated_at") VALUES ('8f914d3d-3081-491c-8c88-624624a80b8a', 'fixture-conn-scram', 'shop', '{"dataSize":2048,"storageSize":8192,"indexSize":4096,"calculatedAt":"2026-10-07T12:06:39.520Z"}', 1791374799, 1791374799);
INSERT INTO "detached_windows" ("id", "tab_id", "bounds", "created_at", "updated_at") VALUES ('6dbf873d-f85d-4ab9-af61-4949359107ac', 'fixture-tab-detached', '{"x":140,"y":90,"width":960,"height":640}', 1791374799, 1791374799);
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "db_name", "code", "description", "last_used_at", "sort_order", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "page_size", "created_at", "updated_at", "tree_config") VALUES ('fixture-fav-orders', 'query', 'Big orders', 'fixture-conn-scram', 'shop', 'db.orders.find({ total: { $gt: 100 } })', NULL, NULL, 0, 'table', '"[\"status\"]"', 'secondaryPreferred', '"{\"chartType\":\"bar\",\"xAxisField\":\"status\",\"aggregation\":\"count\"}"', '"{\"sortColumn\":\"total\",\"sortDirection\":\"desc\"}"', 50, 1791374799, 1791374799, '"{\"keyColWidth\":180}"');
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "db_name", "code", "description", "last_used_at", "sort_order", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "page_size", "created_at", "updated_at", "tree_config") VALUES ('fixture-fav-notes', 'markdown', 'Shop notes', NULL, NULL, '# Shop notes

Refunds go through the support queue.', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, 1791374799, 1791374799, NULL);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('d7dbc7e5-4455-41fa-9412-8fe9691567ad', '6ae57bae-7f8f-4503-8fa6-7550546e1331', '_id_', '{"_id":1}', '{}', '{"size":2048}', 1791374799, 1791374799);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('9238de5b-3d9a-4a22-bbd8-a75c9508034e', '6ae57bae-7f8f-4503-8fa6-7550546e1331', 'status_1_total_-1', '{"status":1,"total":-1}', '{}', '{"size":2048,"accessOps":3,"accessSince":"2026-01-02T03:04:05.000Z"}', 1791374799, 1791374799);
INSERT INTO "kv" ("key", "value") VALUES ('lastSeenVersion', '1.11.0');
INSERT INTO "license" ("id", "tier", "license_key", "subscription_id", "account_id", "customer_email", "plan_type", "activated_at", "expires_at", "signature", "downgrade_reason", "updated_at") VALUES (1, 'pro', 'FIXTURE-LICENSE-KEY-0001', '4242', '1717', 'fixture-buyer@example.invalid', 'lifetime', 1767323045000, NULL, '2b63eb06ff19054a4a7240540d022c6801050f25444d76f500cd6fe34d80d323', NULL, 1791374799606);
INSERT INTO "mcp_activity" ("id", "type", "tool_name", "session_id", "client_name", "client_version", "risk_class", "connection_id", "connection_name", "db_name", "args_summary", "args_full", "outcome", "error", "approval_decision", "approval_decided_at", "approval_latency_ms", "duration_ms", "operation_log_id", "tab_id", "created_at") VALUES ('E_WatV_u972gl7a3tqSs8', 'tool_call', 'execute_query', 'fixture-session-0001', 'Fixture Client', '1.0.0', 'destructive', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', '{"code":"db.orders.find({ status: ''paid'' })"}', NULL, 'success', NULL, 'approved', 1767323045900, 900, 12, NULL, 'fixture-tab-paid', 1767323045000);
INSERT INTO "mcp_settings" ("id", "enabled", "token", "review_mode_enabled", "port", "scope", "tool_policy", "activity_args_mode", "blocked_categories", "blocked_tools", "skip_query_tabs", "updated_at") VALUES (1, 1, 'fixture-mcp-token-0001', 1, 27321, '{"mode":"selected","connections":[{"connectionId":"fixture-conn-scram","databases":["shop"]}]}', '{"workspace":"allow","appDelete":"ask","database":"ask","toolOverrides":{"clear_operation_logs":"allow"}}', 'full', '["clone-data"]', '["delete_connection"]', 1, 1791374799);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "origin", "created_at") VALUES ('IIid6YU6g7vzI_PoW4WEF', 'query', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', 'db.orders.find({ status: ''paid'' })', NULL, 12, 'success', NULL, NULL, NULL, 1767323045);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('c5619d8b-507f-49c6-b6e6-8ae4549c1b7a', 'Panel 1', 'fixture-tab-paid', 1791374799, 1791374799);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('fixture-panel-side', NULL, 'fixture-tab-json', 1791374799, 1791374799);
INSERT INTO "pinned_collections" ("id", "connection_id", "db_name", "collection_name", "sort_order", "created_at") VALUES ('fixture-pin-orders', 'fixture-conn-scram', 'shop', 'orders', 0, 1791374799);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('1c7a3796-5f5a-48fd-86c8-5d8f088d0388', 'favorites', 'folder', NULL, 0, 'Reports', 0, NULL, 1791374799);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('84ac9851-15fc-47ad-9724-3eff3d04cce9', 'favorites', 'folder', '1c7a3796-5f5a-48fd-86c8-5d8f088d0388', 0, 'Archive', 0, NULL, 1791374799);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('be173db3-0b5b-4098-8d91-078bdaab0e48', 'favorites', 'favorite_query', '1c7a3796-5f5a-48fd-86c8-5d8f088d0388', 1, NULL, 0, 'fixture-fav-orders', 1791374799);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('53b7ec4a-c43f-40d4-870d-442b9b487b7d', 'favorites', 'favorite_query', '1c7a3796-5f5a-48fd-86c8-5d8f088d0388', 2, NULL, 0, 'fixture-fav-notes', 1791374799);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('1291aaa3-f714-48bc-9bb4-11322f2899f4', 'connections', 'folder', NULL, 0, 'Servers', 0, NULL, 1791374799);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('5170cf04-2b19-487d-acba-b53435f317fa', 'connections', 'connection', '1291aaa3-f714-48bc-9bb4-11322f2899f4', 0, NULL, 0, 'fixture-conn-scram', 1791374799);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('5d11134a-ac92-4c25-8d4b-781717794f4c', 'pinned', 'pinned_collection', NULL, 0, NULL, 0, 'fixture-pin-orders', 1791374799);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-recent', 'Recent orders', 'Orders from the last day', 'db.orders.find({ createdAt: { $gt: new Date(Date.now() - 86400000) } })', 0, 0, 1791374799, 1791374799);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-default', 'Default query', 'The code a new query tab starts with', 'db.getCollection(''orders'').find({}).limit(50)', 1, 1, 1791374799, 1791374799);
INSERT INTO "tab_results" ("tab_id", "result", "updated_at") VALUES ('fixture-tab-paid', '{"value":[{"_id":{"$oid":"65f000000000000000000001"},"status":"paid","total":120},{"_id":{"$oid":"65f000000000000000000002"},"status":"paid","total":340}],"executedAt":"2026-01-02T03:04:05.000Z","executionTimeMs":9,"collectionName":"orders"}', 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-orders', 'query', 'shop.orders', 0, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' }).limit(20)"}', NULL, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-paid', 'query', 'Paid orders', 0, 'c5619d8b-507f-49c6-b6e6-8ae4549c1b7a', 'fixture-fav-orders', '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' })"}', NULL, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-notes', 'markdown', 'Shop notes', 1, 'c5619d8b-507f-49c6-b6e6-8ae4549c1b7a', 'fixture-fav-notes', '{"content":"# Shop notes\n\nRefunds go through the support queue."}', NULL, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-json', 'json-viewer', 'order.json', 0, 'fixture-panel-side', NULL, '{"content":"{ \"sku\": \"A-100\", \"qty\": 2 }","language":"json"}', NULL, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-monitor', 'cluster-monitor', 'Fixture SCRAM monitor', 1, 'fixture-panel-side', NULL, '{"connectionId":"fixture-conn-scram","pollIntervalMs":5000}', NULL, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-users', 'user-management', 'Fixture SCRAM users', 2, 'fixture-panel-side', NULL, '{"connectionId":"fixture-conn-scram"}', NULL, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-closed', 'query', 'Customer count', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.customers.countDocuments()"}', 1791374799, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "last_active_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-detached', 'query', 'Pending orders', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''pending'' })"}', NULL, 1791374799, NULL, 1791374799, 1791374799);
INSERT INTO "themes" ("id", "name", "config", "is_built_in", "created_at", "updated_at") VALUES ('fixture-theme-dusk', 'Fixture Dusk', '{"id":"fixture-theme-dusk","name":"Fixture Dusk","isBuiltIn":false,"colors":{"primary":"#4f8cff","background":"#14181f","foreground":"#e6e9ef"}}', 0, 1791374799, 1791374799);
INSERT INTO "ui_state" ("id", "sidebar_width", "sidebar_visible", "expanded_tree_items", "collapsed_sections", "main_window_bounds", "active_theme_id", "log_retention_limit", "log_response_mode", "log_response_max_size_kb", "telemetry_enabled", "tips_enabled", "auto_update_enabled", "dismissed_tips", "device_id", "date_display_format", "keybinding_overrides", "updated_at", "default_result_view", "auto_schema_analysis", "schema_sample_size", "feature_visibility") VALUES (1, 321, 1, '["connection:fixture-conn-scram","db:fixture-conn-scram\u001eshop"]', '{"favorites":false,"pinned":false,"connections":false}', NULL, 'fixture-theme-dusk', 500, 'stripped', 10, 1, 1, 1, NULL, 'test-device-0000-1111-2222', 'iso', '{"tab.close":["mod+KeyQ"],"sidebar.focusSearch":null}', 1791374799, NULL, 1, 50, '{"footer.hotkeys":false,"sidebar.pinned":false}');
INSERT INTO "workspace" ("id", "layout", "active_panel_id", "created_at", "updated_at") VALUES (1, '{"type":"split","direction":"horizontal","children":[{"type":"panel","panelId":"c5619d8b-507f-49c6-b6e6-8ae4549c1b7a"},{"type":"panel","panelId":"fixture-panel-side"}],"sizes":[60,40]}', 'c5619d8b-507f-49c6-b6e6-8ae4549c1b7a', 1791374799, 1791374799);
