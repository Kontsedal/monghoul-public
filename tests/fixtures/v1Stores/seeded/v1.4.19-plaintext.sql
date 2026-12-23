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
        execution_mode TEXT CHECK(execution_mode IN ('standard', 'fast')),
        result_cap INTEGER,
        auto_explain INTEGER,
        auth_config TEXT,
        ssh_config TEXT,
        ssl_config TEXT,
        filter_config TEXT,
        write_protection TEXT,
        server_version TEXT,
        folder_id TEXT REFERENCES sidebar_folders(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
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
        folder_id TEXT REFERENCES sidebar_folders(id) ON DELETE SET NULL,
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
CREATE TABLE mcp_settings (
        id INTEGER PRIMARY KEY DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 0,
        token TEXT NOT NULL DEFAULT '',
        review_mode_enabled INTEGER NOT NULL DEFAULT 0,
        port INTEGER NOT NULL DEFAULT 27320,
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
        folder_id TEXT REFERENCES sidebar_folders(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
        UNIQUE(connection_id, db_name, collection_name)
      );
CREATE TABLE sidebar_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        section TEXT NOT NULL CHECK(section IN ('favorites', 'pinned', 'connections')),
        parent_id TEXT REFERENCES sidebar_folders(id) ON DELETE CASCADE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_collapsed INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL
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
        type TEXT NOT NULL CHECK(type IN ('query', 'markdown', 'json-viewer', 'cluster-monitor')),
        title TEXT NOT NULL,
        "order" INTEGER NOT NULL DEFAULT 0,
        panel_id TEXT REFERENCES panels(id) ON DELETE SET NULL,
        favorite_id TEXT,
        data TEXT,
        closed_at INTEGER,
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
        updated_at INTEGER NOT NULL
      , default_result_view TEXT);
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
CREATE INDEX idx_operation_logs_connection_id ON operation_logs(connection_id);
CREATE INDEX idx_operation_logs_created_at ON operation_logs(created_at);
CREATE INDEX idx_operation_logs_operation_type ON operation_logs(operation_type);
CREATE INDEX idx_operation_logs_status ON operation_logs(status);
CREATE INDEX idx_pinned_collections_connection ON pinned_collections(connection_id);
CREATE INDEX idx_sidebar_folders_section ON sidebar_folders(section);
CREATE INDEX idx_sidebar_tree_nodes_item ON sidebar_tree_nodes(item_id);
CREATE INDEX idx_sidebar_tree_nodes_parent ON sidebar_tree_nodes(parent_id);
CREATE INDEX idx_sidebar_tree_nodes_section ON sidebar_tree_nodes(section);
CREATE INDEX idx_tabs_closed_at ON tabs(closed_at);
CREATE INDEX idx_tabs_panel ON tabs(panel_id);
CREATE INDEX idx_tabs_type ON tabs(type);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('9669a3d1-2679-40f7-bd14-ce9cfe3528b5', 'd8167463-7e64-4bea-a105-f664df9724b7', 'orders', 'collection', '{"dataSize":1024,"storageSize":4096,"documentCount":2,"avgDocumentSize":512,"indexCount":2,"totalIndexSize":4096,"calculatedAt":"2026-10-07T12:06:38.962Z"}', '{"fields":[{"name":"_id","types":["ObjectId"],"count":2},{"name":"status","types":["string"],"count":2,"enumValues":["paid","pending"]},{"name":"total","types":["number"],"count":2},{"name":"customerId","types":["ObjectId"],"count":2}],"sampleSize":50,"analyzedAt":"2026-10-07T12:06:38.965Z"}', NULL, 1791374798, 1791374798);
INSERT INTO "collections" ("id", "database_id", "name", "type", "stats", "schema", "validation", "created_at", "updated_at") VALUES ('6d79d0c2-7e03-4faf-9b65-330adb5cccb7', 'd8167463-7e64-4bea-a105-f664df9724b7', 'customers', 'collection', NULL, NULL, '{"hasValidator":true,"level":"moderate","action":"warn"}', 1791374798, 1791374798);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "execution_mode", "result_cap", "auto_explain", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "server_version", "folder_id", "created_at", "updated_at") VALUES ('fixture-conn-scram', 'Fixture SCRAM', 'mongodb://fixture-user:fixture-uri-secret@127.0.0.1:27017/?authSource=admin', '#4f8cff', NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"scram-sha-256","authSource":"admin","username":"fixture-user","password":"fixture-password-a","savePassword":true}', '{"enabled":true,"host":"bastion.example.invalid","port":22,"username":"fixture-ssh","authMethod":"password","password":"fixture-ssh-secret"}', NULL, NULL, NULL, NULL, NULL, 1791374798, 1791374798);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "execution_mode", "result_cap", "auto_explain", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "server_version", "folder_id", "created_at", "updated_at") VALUES ('fixture-conn-aws', 'Fixture AWS', 'mongodb://cluster.example.invalid:27017/', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"aws-iam","awsAccessKeyId":"AKIAFIXTURE0000","awsSecretAccessKey":"fixture-aws-secret","awsSessionToken":"fixture-aws-token"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374798, 1791374798);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "execution_mode", "result_cap", "auto_explain", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "server_version", "folder_id", "created_at", "updated_at") VALUES ('fixture-conn-x509', 'Fixture X.509', 'mongodb://x509.example.invalid:27017/?authMechanism=MONGODB-X509&tls=true', NULL, NULL, 2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"x509","x509CertificatePath":"/fixtures/certs/client.pem","x509CertificatePassphrase":"fixture-x509-passphrase"}', NULL, '{"enabled":true,"allowInvalidCertificates":false,"caCertificatePath":"/fixtures/certs/ca.pem"}', NULL, NULL, NULL, NULL, 1791374798, 1791374798);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "execution_mode", "result_cap", "auto_explain", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "server_version", "folder_id", "created_at", "updated_at") VALUES ('fixture-conn-kerberos', 'Fixture Kerberos', 'mongodb://kerberos.example.invalid:27017/?authMechanism=GSSAPI&authSource=%24external', NULL, NULL, 3, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"kerberos","username":"fixture-principal@EXAMPLE.INVALID","kerberosServiceName":"mongodb","kerberosCredentialCache":"/fixtures/krb5cc_fixture"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374798, 1791374798);
INSERT INTO "connections" ("id", "name", "uri", "color", "timeout", "sort_order", "connection_mode", "host", "port", "default_database", "connection_type", "replica_set_name", "read_preference", "execution_mode", "result_cap", "auto_explain", "auth_config", "ssh_config", "ssl_config", "filter_config", "write_protection", "server_version", "folder_id", "created_at", "updated_at") VALUES ('fixture-conn-ldap', 'Fixture LDAP', 'mongodb://ldap.example.invalid:27017/?authMechanism=PLAIN&authSource=%24external', NULL, NULL, 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"method":"ldap","username":"fixture-ldap-user","password":"fixture-ldap-password","savePassword":true,"ldapUsername":"fixture-ldap-user@example.invalid"}', NULL, NULL, NULL, NULL, NULL, NULL, 1791374798, 1791374798);
INSERT INTO "databases" ("id", "connection_id", "name", "stats", "created_at", "updated_at") VALUES ('d8167463-7e64-4bea-a105-f664df9724b7', 'fixture-conn-scram', 'shop', '{"dataSize":2048,"storageSize":8192,"indexSize":4096,"calculatedAt":"2026-10-07T12:06:38.960Z"}', 1791374798, 1791374798);
INSERT INTO "detached_windows" ("id", "tab_id", "bounds", "created_at", "updated_at") VALUES ('f635284f-a0c1-424e-9701-cf5cb577d541', 'fixture-tab-detached', '{"x":140,"y":90,"width":960,"height":640}', 1791374798, 1791374798);
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "db_name", "code", "description", "last_used_at", "sort_order", "folder_id", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "page_size", "created_at", "updated_at", "tree_config") VALUES ('fixture-fav-orders', 'query', 'Big orders', 'fixture-conn-scram', 'shop', 'db.orders.find({ total: { $gt: 100 } })', NULL, NULL, 0, NULL, 'table', '"[\"status\"]"', 'secondaryPreferred', '"{\"chartType\":\"bar\",\"xAxisField\":\"status\",\"aggregation\":\"count\"}"', '"{\"sortColumn\":\"total\",\"sortDirection\":\"desc\"}"', 50, 1791374798, 1791374798, '"{\"keyColWidth\":180}"');
INSERT INTO "favorite_queries" ("id", "type", "name", "connection_id", "db_name", "code", "description", "last_used_at", "sort_order", "folder_id", "view_type", "pinned_columns", "read_preference", "chart_config", "table_config", "page_size", "created_at", "updated_at", "tree_config") VALUES ('fixture-fav-notes', 'markdown', 'Shop notes', NULL, NULL, '# Shop notes

Refunds go through the support queue.', NULL, NULL, 1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1791374798, 1791374798, NULL);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('a13794f6-c42c-4622-9279-99358d8ac9c9', '9669a3d1-2679-40f7-bd14-ce9cfe3528b5', '_id_', '{"_id":1}', '{}', '{"size":2048}', 1791374798, 1791374798);
INSERT INTO "indexes" ("id", "collection_id", "name", "keys", "properties", "stats", "created_at", "updated_at") VALUES ('6833c70c-f456-4668-bca0-ddb40eba2cfc', '9669a3d1-2679-40f7-bd14-ce9cfe3528b5', 'status_1_total_-1', '{"status":1,"total":-1}', '{}', '{"size":2048,"accessOps":3,"accessSince":"2026-01-02T03:04:05.000Z"}', 1791374798, 1791374798);
INSERT INTO "kv" ("key", "value") VALUES ('lastSeenVersion', '1.4.19');
INSERT INTO "license" ("id", "tier", "license_key", "subscription_id", "account_id", "customer_email", "plan_type", "activated_at", "expires_at", "signature", "downgrade_reason", "updated_at") VALUES (1, 'pro', 'FIXTURE-LICENSE-KEY-0001', '4242', '1717', 'fixture-buyer@example.invalid', 'lifetime', 1767323045000, NULL, '2b63eb06ff19054a4a7240540d022c6801050f25444d76f500cd6fe34d80d323', NULL, 1791374799024);
INSERT INTO "mcp_settings" ("id", "enabled", "token", "review_mode_enabled", "port", "updated_at") VALUES (1, 1, 'fixture-mcp-token-0001', 1, 27321, 1791374799);
INSERT INTO "operation_logs" ("id", "operation_type", "connection_id", "connection_name", "db_name", "collection_name", "query_code", "query_response", "duration_ms", "status", "error", "result_metadata", "created_at") VALUES ('GP1CjM2-CQ2b2qERYcOs2', 'query', 'fixture-conn-scram', 'Fixture SCRAM', 'shop', 'orders', 'db.orders.find({ status: ''paid'' })', NULL, 12, 'success', NULL, NULL, 1767323045);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('ccdc6685-6640-4838-94f8-a1efb47ce676', 'Panel 1', 'fixture-tab-paid', 1791374798, 1791374798);
INSERT INTO "panels" ("id", "name", "active_tab_id", "created_at", "updated_at") VALUES ('fixture-panel-side', NULL, 'fixture-tab-json', 1791374798, 1791374798);
INSERT INTO "pinned_collections" ("id", "connection_id", "db_name", "collection_name", "sort_order", "folder_id", "created_at") VALUES ('fixture-pin-orders', 'fixture-conn-scram', 'shop', 'orders', 0, NULL, 1791374798);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('15148c16-b8de-481e-a376-1eb9e78c58c8', 'favorites', 'folder', NULL, 0, 'Reports', 0, NULL, 1791374798);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('e7cc6e6a-b552-4213-a416-4ec82f5472cc', 'favorites', 'folder', '15148c16-b8de-481e-a376-1eb9e78c58c8', 0, 'Archive', 0, NULL, 1791374798);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('4ff2cff5-a5e4-4a44-b824-8f6ed4b8eaea', 'favorites', 'favorite_query', '15148c16-b8de-481e-a376-1eb9e78c58c8', 1, NULL, 0, 'fixture-fav-orders', 1791374798);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('a6f71769-ab29-4be0-988f-785cc3747270', 'favorites', 'favorite_query', '15148c16-b8de-481e-a376-1eb9e78c58c8', 2, NULL, 0, 'fixture-fav-notes', 1791374798);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('b77c0d8d-4fe3-469c-ae2f-b7cae9969d61', 'connections', 'folder', NULL, 0, 'Servers', 0, NULL, 1791374798);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('cd035d72-a0cf-4a07-9c4e-35a6508283fe', 'connections', 'connection', 'b77c0d8d-4fe3-469c-ae2f-b7cae9969d61', 0, NULL, 0, 'fixture-conn-scram', 1791374798);
INSERT INTO "sidebar_tree_nodes" ("id", "section", "node_type", "parent_id", "sort_order", "name", "is_collapsed", "item_id", "created_at") VALUES ('866a6cd9-96dc-4d13-b864-b44c3dd1bf5b', 'pinned', 'pinned_collection', NULL, 0, NULL, 0, 'fixture-pin-orders', 1791374798);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-recent', 'Recent orders', 'Orders from the last day', 'db.orders.find({ createdAt: { $gt: new Date(Date.now() - 86400000) } })', 0, 0, 1791374798, 1791374798);
INSERT INTO "snippets" ("id", "name", "description", "code", "order", "is_default_query", "created_at", "updated_at") VALUES ('fixture-snippet-default', 'Default query', 'The code a new query tab starts with', 'db.getCollection(''orders'').find({}).limit(50)', 1, 1, 1791374798, 1791374798);
INSERT INTO "tab_results" ("tab_id", "result", "updated_at") VALUES ('fixture-tab-paid', '{"value":[{"_id":{"$oid":"65f000000000000000000001"},"status":"paid","total":120},{"_id":{"$oid":"65f000000000000000000002"},"status":"paid","total":340}],"executedAt":"2026-01-02T03:04:05.000Z","executionTimeMs":9,"collectionName":"orders"}', 1791374798);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-orders', 'query', 'shop.orders', 0, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' }).limit(20)"}', NULL, NULL, 1791374798, 1791374798);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-paid', 'query', 'Paid orders', 0, 'ccdc6685-6640-4838-94f8-a1efb47ce676', 'fixture-fav-orders', '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''paid'' })"}', NULL, NULL, 1791374798, 1791374798);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-notes', 'markdown', 'Shop notes', 1, 'ccdc6685-6640-4838-94f8-a1efb47ce676', 'fixture-fav-notes', '{"content":"# Shop notes\n\nRefunds go through the support queue."}', NULL, NULL, 1791374798, 1791374798);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-json', 'json-viewer', 'order.json', 0, 'fixture-panel-side', NULL, '{"content":"{ \"sku\": \"A-100\", \"qty\": 2 }","language":"json"}', NULL, NULL, 1791374798, 1791374798);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-monitor', 'cluster-monitor', 'Fixture SCRAM monitor', 1, 'fixture-panel-side', NULL, '{"connectionId":"fixture-conn-scram","pollIntervalMs":5000}', NULL, NULL, 1791374798, 1791374798);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-closed', 'query', 'Customer count', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.customers.countDocuments()"}', 1791374798, NULL, 1791374798, 1791374798);
INSERT INTO "tabs" ("id", "type", "title", "order", "panel_id", "favorite_id", "data", "closed_at", "page_size", "created_at", "updated_at") VALUES ('fixture-tab-detached', 'query', 'Pending orders', 3, NULL, NULL, '{"connectionId":"fixture-conn-scram","dbName":"shop","code":"db.orders.find({ status: ''pending'' })"}', NULL, NULL, 1791374798, 1791374798);
INSERT INTO "themes" ("id", "name", "config", "is_built_in", "created_at", "updated_at") VALUES ('fixture-theme-dusk', 'Fixture Dusk', '{"id":"fixture-theme-dusk","name":"Fixture Dusk","isBuiltIn":false,"colors":{"primary":"#4f8cff","background":"#14181f","foreground":"#e6e9ef"}}', 0, 1791374799, 1791374799);
INSERT INTO "ui_state" ("id", "sidebar_width", "sidebar_visible", "expanded_tree_items", "collapsed_sections", "main_window_bounds", "active_theme_id", "log_retention_limit", "log_response_mode", "log_response_max_size_kb", "telemetry_enabled", "tips_enabled", "auto_update_enabled", "dismissed_tips", "device_id", "updated_at", "default_result_view") VALUES (1, 321, 1, '["connection:fixture-conn-scram","db:fixture-conn-scram\u001eshop"]', '{"favorites":false,"pinned":false,"connections":false}', NULL, 'fixture-theme-dusk', 500, 'stripped', 10, 1, 1, 1, NULL, 'test-device-0000-1111-2222', 1791374799, NULL);
INSERT INTO "workspace" ("id", "layout", "active_panel_id", "created_at", "updated_at") VALUES (1, '{"type":"split","direction":"horizontal","children":[{"type":"panel","panelId":"ccdc6685-6640-4838-94f8-a1efb47ce676"},{"type":"panel","panelId":"fixture-panel-side"}],"sizes":[60,40]}', 'ccdc6685-6640-4838-94f8-a1efb47ce676', 1791374798, 1791374798);
