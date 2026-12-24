/**
 * A SQLite profile's catalog for the sidebar scenes: the `Inventory` file with
 * two tables (one STRICT), a view, an index and a trigger. `providerCatalog.sqliteListChildren`
 * answers as the sidecar's cache answers it: the whole file in one complete page.
 *
 * The row IDs are built as the sidecar builds them (`pr:` and the hash of the profile and the
 * locator key).
 */
import type {
  SqliteCatalogItem,
  SqliteCatalogPage,
  SqliteItemMetadata,
  SqliteObjectDescription,
  SqlitePin
} from '../../src/shared/providers/sqlite/sqliteCatalog';
import type { SqliteObjectKind } from '../../src/shared/providers/sqlite/sqliteLocator';
import { sqliteResourceRowId } from '../../src/shared/providers/sqlite/sqliteNavigation';
import type { SqliteProfileView } from '../../src/shared/providers/sqlite/sqliteProfile';

export const SHOP_SQLITE_ID = 'conn-shop-sqlite';

/** The profile summary, as `providerProfiles.list` answers it. */
export const SHOP_SQLITE_SUMMARY = {
  id: SHOP_SQLITE_ID,
  providerId: 'sqlite',
  name: 'Inventory',
  color: '#0ea5e9',
  sortOrder: 11,
  configRevision: 1,
  availability: 'available' as const
};

/** The saved profile as `providerProfiles.get` answers it. */
export const SHOP_SQLITE: SqliteProfileView = {
  id: SHOP_SQLITE_ID,
  providerId: 'sqlite',
  availability: 'available',
  configRevision: 1,
  name: 'Inventory',
  color: '#0ea5e9',
  config: {
    version: 1,
    path: 'C:\\Users\\dana\\Documents\\shop.db',
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'none', sshPassword: 'none' },
  passwordSaved: false,
  hasPassword: false,
  credentialsRequired: false
};

function item(
  kind: SqliteObjectKind,
  name: string,
  metadata: SqliteItemMetadata
): SqliteCatalogItem {
  const locator = { version: 1 as const, providerId: 'sqlite' as const, kind, name };
  return {
    id: sqliteResourceRowId(SHOP_SQLITE_ID, locator),
    locator,
    kind,
    name,
    parentKey: 'root',
    hasChildren: false,
    metadata
  };
}

const table = (name: string, columnCount: number, strict = false) =>
  item('table', name, {
    kind: 'table',
    tableType: 'table',
    columnCount,
    withoutRowid: false,
    strict
  });

/** The file's objects, in the cache's order: the name's bytes, then the kind. */
const SHOP_SQLITE_ITEMS: SqliteCatalogItem[] = [
  table('customers', 5),
  item('index', 'customers_email', { kind: 'index', table: 'customers' }),
  item('trigger', 'orders_audit', { kind: 'trigger', table: 'orders' }),
  table('orders', 7, true),
  item('view', 'recent_orders', { kind: 'view', columnCount: 4 })
];

/** The `orders` table's row ID, for a scene that opens its menu. */
export const SHOP_SQLITE_ORDERS_ROW = sqliteResourceRowId(SHOP_SQLITE_ID, {
  version: 1,
  providerId: 'sqlite',
  kind: 'table',
  name: 'orders'
});

/** `providerCatalog.sqliteListChildren`: the whole file, complete. */
export function sqliteListingFrom(): SqliteCatalogPage {
  return {
    providerId: 'sqlite',
    items: SHOP_SQLITE_ITEMS,
    observedAt: Date.parse('2026-10-30T09:00:00.000Z'),
    complete: true,
    coverage: 'complete',
    listedAt: Date.parse('2026-10-30T09:00:00.000Z')
  };
}

const ORDERS = {
  version: 1 as const,
  providerId: 'sqlite' as const,
  kind: 'table' as const,
  name: 'orders'
};

/** The `orders` table's details: a STRICT table with a foreign key, an index and a trigger. */
export const SHOP_ORDERS_DESCRIPTION: SqliteObjectDescription = {
  providerId: 'sqlite',
  locator: ORDERS,
  kind: 'table',
  observedAt: Date.parse('2026-10-30T09:00:00.000Z'),
  sql: "CREATE TABLE orders (\n  id INTEGER PRIMARY KEY,\n  customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,\n  placed_at TEXT NOT NULL DEFAULT (datetime('now')),\n  total REAL NOT NULL,\n  status TEXT NOT NULL DEFAULT 'new',\n  note TEXT,\n  total_cents INTEGER GENERATED ALWAYS AS (CAST(total * 100 AS INTEGER)) STORED\n) STRICT",
  table: 'orders',
  columns: [
    {
      name: 'id',
      type: 'INTEGER',
      position: 0,
      notNull: false,
      defaultExpression: null,
      primaryKeyPosition: 1,
      storage: 'normal'
    },
    {
      name: 'customer_id',
      type: 'INTEGER',
      position: 1,
      notNull: true,
      defaultExpression: null,
      primaryKeyPosition: 0,
      storage: 'normal'
    },
    {
      name: 'placed_at',
      type: 'TEXT',
      position: 2,
      notNull: true,
      defaultExpression: "datetime('now')",
      primaryKeyPosition: 0,
      storage: 'normal'
    },
    {
      name: 'total',
      type: 'REAL',
      position: 3,
      notNull: true,
      defaultExpression: null,
      primaryKeyPosition: 0,
      storage: 'normal'
    },
    {
      name: 'status',
      type: 'TEXT',
      position: 4,
      notNull: true,
      defaultExpression: "'new'",
      primaryKeyPosition: 0,
      storage: 'normal'
    },
    {
      name: 'note',
      type: 'TEXT',
      position: 5,
      notNull: false,
      defaultExpression: null,
      primaryKeyPosition: 0,
      storage: 'normal'
    },
    {
      name: 'total_cents',
      type: 'INTEGER',
      position: 6,
      notNull: false,
      defaultExpression: null,
      primaryKeyPosition: 0,
      storage: 'generated-stored'
    }
  ],
  tableFacts: {
    tableType: 'table',
    withoutRowid: false,
    strict: true,
    primaryKey: ['id'],
    indexes: [
      {
        name: 'orders_by_day',
        unique: false,
        origin: 'create',
        partial: true,
        columns: [{ name: 'placed_at', descending: true, collation: 'BINARY' }]
      }
    ],
    foreignKeys: [
      {
        id: 0,
        table: 'customers',
        from: ['customer_id'],
        to: ['id'],
        onUpdate: 'NO ACTION',
        onDelete: 'CASCADE'
      }
    ],
    triggers: ['orders_audit']
  }
};

/** The `customers_email` index's details. */
export const SHOP_EMAIL_INDEX_DESCRIPTION: SqliteObjectDescription = {
  providerId: 'sqlite',
  locator: { version: 1, providerId: 'sqlite', kind: 'index', name: 'customers_email' },
  kind: 'index',
  observedAt: Date.parse('2026-10-30T09:00:00.000Z'),
  sql: 'CREATE UNIQUE INDEX customers_email ON customers (lower(email))',
  table: 'customers',
  columns: [
    {
      name: '<expression>',
      type: '',
      position: 1,
      notNull: false,
      defaultExpression: null,
      primaryKeyPosition: 0,
      storage: 'normal'
    }
  ]
};

/** A pin of the `orders` table, as `providerCatalog.listPins` answers it. */
export const SHOP_SQLITE_PIN: SqlitePin = {
  id: 'pp:inventory-orders',
  connectionId: SHOP_SQLITE_ID,
  providerId: 'sqlite',
  locator: { version: 1, providerId: 'sqlite', kind: 'table', name: 'orders' },
  displayName: 'orders',
  pinnedAt: '2026-10-30T09:00:00.000Z',
  state: 'available'
};
