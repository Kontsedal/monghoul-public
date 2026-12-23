/**
 * The SQLite details sections in the one column shape every engine draws: Name, Type, Null,
 * Default, Attributes; a primary key in Attributes; a table's CREATE text on the Definition tab, an
 * index's in its own sections.
 */
import {
  hasSqliteTabs,
  SqliteDefinition,
  SqliteDetailsHeader,
  SqliteDetailsSections
} from '@renderer/features/modals/catalog/sqliteDetailsModal/sections';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const TABLE = {
  providerId: 'sqlite',
  locator: { kind: 'table', name: 'orders' },
  kind: 'table',
  observedAt: 1,
  sql: 'CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL NOT NULL, note TEXT)',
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
      name: 'total',
      type: 'REAL',
      position: 1,
      notNull: true,
      defaultExpression: '0',
      primaryKeyPosition: 0,
      storage: 'normal'
    },
    {
      name: 'note',
      type: 'TEXT',
      position: 2,
      notNull: false,
      defaultExpression: null,
      primaryKeyPosition: 0,
      storage: 'generated-stored'
    }
  ],
  tableFacts: {
    tableType: 'table',
    withoutRowid: false,
    strict: false,
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    triggers: []
  }
} as unknown as SqliteObjectDescription;

describe('the SQLite details sections', () => {
  it('draws the columns in the one shape, with the key and the storage in Attributes', () => {
    render(<SqliteDetailsSections described={TABLE} />);
    const columns = screen.getByTestId('sqlite-details-columns');
    expect(columns).toHaveTextContent('NameTypeNullDefaultAttributes');
    expect(columns).toHaveTextContent('primary key');
    expect(columns).toHaveTextContent('generated, stored');
    // NOT NULL says no; a primary key that is not NOT NULL says nothing; another column yes.
    const rows = columns.querySelectorAll('tbody tr');
    expect(rows[0]?.children[2]).toHaveTextContent(/^$/);
    expect(rows[1]?.children[2]).toHaveTextContent('no');
    expect(rows[2]?.children[2]).toHaveTextContent('yes');
    // A table's CREATE text is the Definition tab's, not a section here.
    expect(screen.queryByTestId('sqlite-details-definition')).toBeNull();
  });

  it('a table or a view has the tabs; an index keeps its definition in its sections', () => {
    expect(hasSqliteTabs(TABLE)).toBe(true);
    render(<SqliteDefinition described={TABLE} />);
    expect(screen.getByTestId('sqlite-details-definition')).toHaveTextContent(
      'CREATE TABLE orders'
    );
    const index = { ...TABLE, kind: 'index', tableFacts: undefined } as SqliteObjectDescription;
    expect(hasSqliteTabs(index)).toBe(false);
  });
});

describe('the header, the facts and the lists', () => {
  it("a table's header shows its facts as badges; an index's header counts its key columns", () => {
    const facts = {
      ...(TABLE.tableFacts as object),
      tableType: 'virtual',
      withoutRowid: true,
      strict: true
    };
    const { unmount } = render(
      <SqliteDetailsHeader
        name="orders"
        kind="table"
        kindLabel="Table"
        described={{ ...TABLE, tableFacts: facts } as SqliteObjectDescription}
      />
    );
    expect(screen.getByTestId('sqlite-details-header')).toHaveTextContent(
      /virtual.*WITHOUT ROWID.*STRICT/
    );
    unmount();
    render(
      <SqliteDetailsHeader
        name="by_total"
        kind="index"
        kindLabel="Index"
        described={{ ...TABLE, kind: 'index', tableFacts: undefined } as SqliteObjectDescription}
      />
    );
    expect(screen.getByTestId('sqlite-details-header')).toHaveTextContent('3 key columns');
  });

  it('a header while the description loads shows the name alone', () => {
    render(<SqliteDetailsHeader name="orders" kind="table" kindLabel="Table" described={null} />);
    expect(screen.getByTestId('sqlite-details-header')).toHaveTextContent('orders');
    expect(screen.getByTestId('sqlite-details-header')).not.toHaveTextContent('STRICT');
  });

  it("a table's indexes, foreign keys and triggers, with an expression key and a column the reference does not name", () => {
    const described = {
      ...TABLE,
      columns: TABLE.columns.map((column) => ({
        ...column,
        primaryKeyPosition:
          column.name === 'note'
            ? 0
            : column.primaryKeyPosition || (column.name === 'total' ? 2 : 0)
      })),
      tableFacts: {
        ...(TABLE.tableFacts as object),
        indexes: [
          {
            name: 'by_total',
            unique: true,
            origin: 'create',
            partial: true,
            columns: [
              { name: 'total', descending: true, collation: 'BINARY' },
              { name: null, descending: false, collation: 'BINARY' }
            ]
          },
          {
            name: 'sqlite_autoindex_orders_1',
            unique: true,
            origin: 'unique',
            partial: false,
            columns: []
          }
        ],
        foreignKeys: [
          {
            id: 0,
            table: 'customers',
            from: ['customer_id'],
            to: [null],
            onUpdate: 'NO ACTION',
            onDelete: 'CASCADE'
          },
          {
            id: 1,
            table: 'items',
            from: ['a', 'b'],
            to: ['x', null],
            onUpdate: 'SET NULL',
            onDelete: 'RESTRICT'
          }
        ],
        triggers: ['orders_audit', 'orders_touch']
      }
    } as unknown as SqliteObjectDescription;
    render(<SqliteDetailsSections described={described} />);
    expect(screen.getByTestId('sqlite-details-indexes')).toHaveTextContent(
      /by_total \(partial\)total DESC, \(expression\)yesCREATE INDEX/
    );
    expect(screen.getByTestId('sqlite-details-indexes')).toHaveTextContent('UNIQUE constraint');
    expect(screen.getByTestId('sqlite-details-foreign-keys')).toHaveTextContent(
      /customer_idcustomersNO ACTIONCASCADE/
    );
    expect(screen.getByTestId('sqlite-details-foreign-keys')).toHaveTextContent('items (x, ?)');
    expect(screen.getByTestId('sqlite-details-triggers')).toHaveTextContent(
      'orders_audit, orders_touch'
    );
    // A key of two columns names each column's part.
    expect(screen.getByTestId('sqlite-details-columns')).toHaveTextContent('primary key, part 2');
  });

  it("an index and a trigger show their table, an index its key, and a constraint's index why it has no CREATE text", () => {
    const index = {
      ...TABLE,
      kind: 'index',
      table: 'orders',
      sql: null,
      tableFacts: undefined,
      columns: [{ ...TABLE.columns[1], name: 'total' }]
    } as unknown as SqliteObjectDescription;
    const { unmount } = render(<SqliteDetailsSections described={index} />);
    expect(screen.getByTestId('sqlite-details-facts')).toHaveTextContent('TableordersKeytotal');
    expect(screen.getByTestId('sqlite-details-definition')).toHaveTextContent(
      'SQLite made this index for a constraint'
    );
    expect(screen.queryByTestId('sqlite-details-columns')).toBeNull();
    unmount();
    const trigger = {
      ...index,
      kind: 'trigger',
      sql: 'CREATE TRIGGER t AFTER INSERT ON orders BEGIN SELECT 1; END'
    } as SqliteObjectDescription;
    render(<SqliteDetailsSections described={trigger} />);
    expect(screen.getByTestId('sqlite-details-facts')).toHaveTextContent('Trigger');
    expect(screen.getByTestId('sqlite-details-facts')).not.toHaveTextContent('Key');
    expect(screen.getByTestId('sqlite-details-definition')).toHaveTextContent('CREATE TRIGGER');
  });

  it("a view's column says nothing in Null", () => {
    const view = { ...TABLE, kind: 'view', tableFacts: undefined } as SqliteObjectDescription;
    render(<SqliteDetailsSections described={view} />);
    const rows = screen.getByTestId('sqlite-details-columns').querySelectorAll('tbody tr');
    // The NOT NULL column of the file says neither yes nor no.
    expect([...rows].map((row) => row.textContent)).toEqual([
      'idINTEGERprimary key',
      'totalREAL0',
      'noteTEXTgenerated, stored'
    ]);
  });
});
