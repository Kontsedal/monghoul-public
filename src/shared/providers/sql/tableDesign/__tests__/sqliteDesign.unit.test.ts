import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { isPlainSqliteDefault } from '@shared/providers/sql/tableDesign/sqliteDesign';
import { designStatement } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  ColumnDesign,
  CreateIndexDesign,
  CreateTableDesign,
  DesignResult
} from '@shared/providers/sql/tableDesign/tableDesign.types';

/**
 * SQLite's table-dialog statements. Each statement the builder accepts runs on an in-memory
 * database, so SQLite itself confirms the grammar and the rules.
 */

const table = { providerId: 'sqlite' as const, table: 'orders' };

function column(over: Partial<ColumnDesign> = {}): ColumnDesign {
  return {
    name: 'note',
    type: 'TEXT',
    nullable: true,
    defaultExpression: '',
    primaryKey: false,
    unique: false,
    references: null,
    autoincrement: false,
    ...over
  };
}

function createTable(over: Partial<CreateTableDesign> = {}): CreateTableDesign {
  return {
    action: 'create-table',
    target: { providerId: 'sqlite' },
    name: 'orders',
    columns: [column({ name: 'id', type: 'INTEGER', primaryKey: true })],
    ifNotExists: false,
    ...over
  };
}

function index(over: Partial<CreateIndexDesign> = {}): CreateIndexDesign {
  return {
    action: 'create-index',
    target: table,
    name: 'orders_status_idx',
    keys: [{ kind: 'column', value: 'status', direction: 'asc', nulls: null }],
    unique: false,
    where: '',
    ...over
  };
}

function text(result: DesignResult): string {
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.text;
}

function paths(result: DesignResult): string[] {
  if (result.ok) throw new Error(`expected problems, got ${result.text}`);
  return result.problems.map((problem) => problem.path);
}

/** A database with an `orders` table, for the statements that change one. */
function withOrders(): Database {
  const db = new Database(':memory:');
  db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, total REAL)');
  return db;
}

describe('SQLite Create Table', () => {
  it('writes the rowid key, defaults in brackets where SQLite needs them, and runs', () => {
    const sql = text(
      designStatement(
        createTable({
          columns: [
            column({ name: 'id', type: 'INTEGER', primaryKey: true, autoincrement: true }),
            column({ name: 'status', nullable: false, defaultExpression: "'new'" }),
            column({ name: 'created', type: 'TEXT', defaultExpression: "datetime('now')" }),
            column({ name: 'at', defaultExpression: 'CURRENT_TIMESTAMP' }),
            column({ name: 'score', type: 'REAL', defaultExpression: '-1.5' }),
            column({
              name: 'customer_id',
              type: 'INTEGER',
              references: { schema: '', table: 'customers', column: 'id' }
            })
          ]
        })
      )
    );
    expect(sql).toBe(
      [
        'CREATE TABLE main."orders" (',
        '  "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,',
        `  "status" TEXT NOT NULL DEFAULT 'new',`,
        `  "created" TEXT DEFAULT (datetime('now')),`,
        '  "at" TEXT DEFAULT CURRENT_TIMESTAMP,',
        '  "score" REAL DEFAULT -1.5,',
        '  "customer_id" INTEGER REFERENCES "customers" ("id")',
        ')'
      ].join('\n')
    );
    const db = new Database(':memory:');
    db.run(sql);
    db.run('INSERT INTO orders DEFAULT VALUES');
    const row = db.query('SELECT id, status, score FROM orders').get() as Record<string, unknown>;
    expect(row).toEqual({ id: 1, status: 'new', score: -1.5 });
  });

  it('writes STRICT and WITHOUT ROWID after the bracket, and runs', () => {
    const sql = text(
      designStatement(
        createTable({
          strict: true,
          withoutRowid: true,
          columns: [
            column({ name: 'k', type: 'TEXT', primaryKey: true }),
            column({ name: 'v', type: 'ANY' })
          ]
        })
      )
    );
    expect(sql).toEndWith(') STRICT, WITHOUT ROWID');
    new Database(':memory:').run(sql);
  });

  it('takes a column with no type outside STRICT', () => {
    const sql = text(designStatement(createTable({ columns: [column({ name: 'x', type: '' })] })));
    expect(sql).toContain('  "x"\n');
    new Database(':memory:').run(sql);
  });

  it('holds the STRICT, AUTOINCREMENT and WITHOUT ROWID rules', () => {
    expect(
      paths(
        designStatement(createTable({ strict: true, columns: [column({ type: 'VARCHAR(10)' })] }))
      )
    ).toEqual(['columns.0.type']);
    expect(
      paths(
        designStatement(
          createTable({
            columns: [column({ name: 'id', type: 'INT', primaryKey: true, autoincrement: true })]
          })
        )
      )
    ).toEqual(['columns.0.autoincrement']);
    expect(
      paths(
        designStatement(
          createTable({
            withoutRowid: true,
            columns: [
              column({ name: 'id', type: 'INTEGER', primaryKey: true, autoincrement: true })
            ]
          })
        )
      )
    ).toEqual(['columns.0.autoincrement']);
    expect(
      paths(designStatement(createTable({ withoutRowid: true, columns: [column()] })))
    ).toEqual(['withoutRowid']);
  });

  it('compares column names with no case, and refuses sqlite_ names', () => {
    expect(
      paths(
        designStatement(createTable({ columns: [column({ name: 'A' }), column({ name: 'a' })] }))
      )
    ).toEqual(['columns.0.name', 'columns.1.name']);
    expect(paths(designStatement(createTable({ name: 'SQLITE_x' })))).toEqual(['name']);
  });

  it('quotes odd names and runs', () => {
    const sql = text(
      designStatement(createTable({ name: 'a "b" c', columns: [column({ name: 'select' })] }))
    );
    expect(sql).toContain('main."a ""b"" c"');
    new Database(':memory:').run(sql);
  });
});

describe('SQLite Add Column', () => {
  it('adds a column with a constant default and runs', () => {
    const sql = text(
      designStatement({
        action: 'add-column',
        target: table,
        column: column({ name: 'flag', type: 'INTEGER', nullable: false, defaultExpression: '0' })
      })
    );
    expect(sql).toBe('ALTER TABLE main."orders"\n  ADD COLUMN "flag" INTEGER NOT NULL DEFAULT 0');
    withOrders().run(sql);
  });

  it('holds SQLite ADD COLUMN rules', () => {
    const add = (over: Partial<ColumnDesign>) =>
      paths(designStatement({ action: 'add-column', target: table, column: column(over) }));
    expect(add({ primaryKey: true })).toEqual(['column.primaryKey']);
    expect(add({ unique: true })).toEqual(['column.unique']);
    expect(add({ nullable: false })).toEqual(['column.defaultExpression']);
    expect(add({ nullable: false, defaultExpression: 'NULL' })).toEqual([
      'column.defaultExpression'
    ]);
    expect(add({ defaultExpression: 'CURRENT_TIMESTAMP' })).toEqual(['column.defaultExpression']);
    expect(add({ defaultExpression: "datetime('now')" })).toEqual(['column.defaultExpression']);
  });

  it('checks a STRICT table’s column type with the text Create Table shows', () => {
    const add = (type: string, strict?: boolean) =>
      designStatement({
        action: 'add-column',
        target: table,
        column: column({ type }),
        ...(strict === undefined ? {} : { strict })
      });
    const create = designStatement(
      createTable({ strict: true, columns: [column({ type: 'VARCHAR(10)' })] })
    );
    const added = add('VARCHAR(10)', true);
    if (create.ok || added.ok) throw new Error('expected problems');
    expect(added.problems).toEqual([
      { path: 'column.type', message: create.problems[0]?.message as string }
    ]);
    expect(add('VARCHAR(10)').ok).toBe(true);
    expect(add('VARCHAR(10)', false).ok).toBe(true);
    for (const type of ['int', 'TEXT', 'any', 'Blob']) expect(add(type, true).ok).toBe(true);
  });

  it('takes a blob literal and a literal in brackets, as SQLite does on a table with rows', () => {
    const db = withOrders();
    db.run("INSERT INTO orders (status) VALUES ('open')");
    const add = (defaultExpression: string, name: string) =>
      designStatement({
        action: 'add-column',
        target: table,
        column: column({ name, nullable: false, defaultExpression })
      });
    const taken = ["X'00'", "x'ABCD'", '(5)', '((5))', '(-5)', "('a')", '(TRUE)'];
    taken.forEach((defaultExpression, i) => {
      db.run(text(add(defaultExpression, `c${i}`)));
    });
    expect(text(add('(5)', 'x'))).toBe(
      'ALTER TABLE main."orders"\n  ADD COLUMN "x" TEXT NOT NULL DEFAULT (5)'
    );
  });

  it('refuses what SQLite refuses on a table with rows, with the same message', () => {
    const db = withOrders();
    db.run("INSERT INTO orders (status) VALUES ('open')");
    const refused = [
      '(1+1)',
      '(random())',
      '(CURRENT_TIMESTAMP)',
      "(datetime('now'))",
      "X'0'",
      "X '00'",
      '(1) + (2)',
      '()'
    ];
    refused.forEach((defaultExpression, i) => {
      const result = designStatement({
        action: 'add-column',
        target: table,
        column: column({ name: `r${i}`, defaultExpression })
      });
      if (result.ok) throw new Error(`took ${defaultExpression}`);
      expect(result.problems).toEqual([
        {
          path: 'column.defaultExpression',
          message: "Add Column takes a constant default only, such as 0 or 'new'."
        }
      ]);
    });
    expect(() => db.run('ALTER TABLE orders ADD COLUMN z TEXT DEFAULT (1+1)')).toThrow(
      'non-constant'
    );
  });
});

describe('SQLite Create Index', () => {
  it('puts the schema on the index name, and runs', () => {
    const sql = text(
      designStatement(
        index({
          unique: true,
          keys: [
            { kind: 'column', value: 'status', direction: 'asc', nulls: null },
            { kind: 'expression', value: 'total * 2', direction: 'desc', nulls: null }
          ],
          where: "status <> 'gone'"
        })
      )
    );
    expect(sql).toBe(
      `CREATE UNIQUE INDEX main."orders_status_idx" ON "orders" ("status", (total * 2) DESC)\n  WHERE (status <> 'gone')`
    );
    withOrders().run(sql);
  });

  it('needs a name', () => {
    expect(paths(designStatement(index({ name: '' })))).toEqual(['name']);
  });
});

describe('SQLite maintenance', () => {
  it('writes ANALYZE and runs it', () => {
    const sql = text(designStatement({ action: 'analyze', target: table }));
    expect(sql).toBe('ANALYZE main."orders"');
    withOrders().run(sql);
  });

  it('refuses Vacuum and Optimize', () => {
    expect(paths(designStatement({ action: 'vacuum', target: table }))).toEqual(['action']);
    expect(paths(designStatement({ action: 'optimize', target: table }))).toEqual(['action']);
  });
});

describe('isPlainSqliteDefault', () => {
  it('takes literals and CURRENT_ words, not expressions', () => {
    for (const plain of [
      "'x'",
      '0',
      '-3',
      '+2.5',
      'NULL',
      'true',
      'current_date',
      "X'00'",
      "x'ab'"
    ]) {
      expect({ plain, ok: isPlainSqliteDefault(plain) }).toEqual({ plain, ok: true });
    }
    for (const expression of ["datetime('now')", '1 + 1', 'x', '(1)', "X'0'", "X '00'"]) {
      expect({ expression, ok: isPlainSqliteDefault(expression) }).toEqual({
        expression,
        ok: false
      });
    }
  });
});
