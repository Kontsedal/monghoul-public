import { describe, expect, it } from 'bun:test';
import { designStatement } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  ColumnDesign,
  CreateIndexDesign,
  CreateTableDesign,
  DesignResult,
  TableDesign
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { classifyStatement } from '@sidecar/providers/postgresql/statements/postgresqlClassify';
import { parsePostgresStatements } from '@sidecar/providers/postgresql/statements/postgresqlParser';

/**
 * PostgreSQL's table-dialog statements: the golden text of each action, each engine rule with a
 * passing and a failing case, and a parse of every built statement by the parser and classifier the
 * sidecar plans with.
 */

const target = { providerId: 'postgresql' as const, database: 'shop', schema: 'public' };
const table = { ...target, table: 'orders' };

function column(over: Partial<ColumnDesign> = {}): ColumnDesign {
  return {
    name: 'note',
    type: 'text',
    nullable: true,
    defaultExpression: '',
    primaryKey: false,
    unique: false,
    references: null,
    identity: 'none',
    ...over
  };
}

function createTable(over: Partial<CreateTableDesign> = {}): CreateTableDesign {
  return {
    action: 'create-table',
    target,
    name: 'orders',
    columns: [
      column({ name: 'id', type: 'bigint', primaryKey: true, identity: 'always', nullable: false })
    ],
    ifNotExists: false,
    ...over
  };
}

function index(over: Partial<CreateIndexDesign> = {}): CreateIndexDesign {
  return {
    action: 'create-index',
    target: table,
    name: '',
    keys: [{ kind: 'column', value: 'status', direction: 'asc', nulls: null }],
    unique: false,
    where: '',
    method: 'btree',
    include: [],
    concurrently: false,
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

/** The built statement parses as one statement, and the classifier allows it as `command`. */
async function plans(design: TableDesign): Promise<string> {
  const result = designStatement(design);
  const sql = text(result);
  const outcome = await parsePostgresStatements(sql);
  if (!outcome.ok) throw new Error(`parse error: ${outcome.message}\n${sql}`);
  expect(outcome.statements.length).toBe(1);
  const classification = classifyStatement(outcome.statements[0]!);
  expect(classification.allowed).toBe(true);
  if (result.ok) expect(classification.command).toBe(result.command);
  return sql;
}

describe('PostgreSQL Create Table', () => {
  it('writes one column a line, the single key on its column', async () => {
    const sql = await plans(
      createTable({
        columns: [
          column({
            name: 'id',
            type: 'bigint',
            primaryKey: true,
            identity: 'always',
            nullable: false
          }),
          column({ name: 'status', type: 'text', nullable: false, defaultExpression: "'new'" }),
          column({ name: 'email', type: 'citext', unique: true }),
          column({
            name: 'customer_id',
            type: 'bigint',
            references: { schema: '', table: 'customers', column: 'id' }
          })
        ]
      })
    );
    expect(sql).toBe(
      [
        'CREATE TABLE "public"."orders" (',
        '  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,',
        `  "status" text NOT NULL DEFAULT 'new',`,
        '  "email" citext UNIQUE,',
        '  "customer_id" bigint REFERENCES "public"."customers" ("id")',
        ')'
      ].join('\n')
    );
  });

  it('writes a key of two columns as a table constraint, in row order', async () => {
    const sql = await plans(
      createTable({
        columns: [
          column({ name: 'order_id', type: 'bigint', primaryKey: true }),
          column({ name: 'line', type: 'integer', primaryKey: true })
        ]
      })
    );
    expect(sql).toContain('  PRIMARY KEY ("order_id", "line")\n)');
    expect(sql).not.toContain('"line" integer PRIMARY KEY');
  });

  it('quotes a name with a quote, a space, a dot and a reserved word', async () => {
    const sql = await plans(
      createTable({
        name: 'my "odd".table',
        columns: [column({ name: 'select' }), column({ name: 'naïve 🐟' })]
      })
    );
    expect(sql).toContain('"public"."my ""odd"".table"');
    expect(sql).toContain('"select" text');
    expect(sql).toContain('"naïve 🐟" text');
  });

  it('writes IF NOT EXISTS only when asked', () => {
    expect(text(designStatement(createTable({ ifNotExists: true })))).toStartWith(
      'CREATE TABLE IF NOT EXISTS "public"."orders"'
    );
  });

  it('names every problem, not the first one', () => {
    const result = designStatement(
      createTable({
        name: '',
        columns: [
          column({ name: 'a', type: '' }),
          column({ name: 'a', defaultExpression: '0 -- x' })
        ]
      })
    );
    expect(paths(result)).toEqual([
      'name',
      'columns.0.type',
      'columns.1.defaultExpression',
      'columns.0.name',
      'columns.1.name'
    ]);
  });

  it('refuses an identity with a default, and on a type that is not an integer', () => {
    expect(
      paths(
        designStatement(
          createTable({
            columns: [column({ identity: 'always', type: 'bigint', defaultExpression: '1' })]
          })
        )
      )
    ).toEqual(['columns.0.defaultExpression']);
    expect(
      paths(
        designStatement(
          createTable({ columns: [column({ identity: 'by-default', type: 'text' })] })
        )
      )
    ).toEqual(['columns.0.identity']);
    expect(
      text(
        designStatement(
          createTable({ columns: [column({ identity: 'by-default', type: 'INT8' })] })
        )
      )
    ).toContain('GENERATED BY DEFAULT AS IDENTITY');
  });

  it('takes a serial type, but not with an identity or a default', async () => {
    await plans(
      createTable({ columns: [column({ name: 'id', type: 'bigserial', primaryKey: true })] })
    );
    expect(
      paths(
        designStatement(
          createTable({ columns: [column({ type: 'serial', defaultExpression: '1' })] })
        )
      )
    ).toEqual(['columns.0.type']);
  });

  it('asks for a schema, and refuses a comma that starts another ALTER action', () => {
    expect(paths(designStatement(createTable({ target: { ...target, schema: ' ' } })))).toEqual([
      'target'
    ]);
    expect(
      paths(
        designStatement({
          action: 'add-column',
          target: table,
          column: column({ defaultExpression: '0, DROP COLUMN legacy' })
        })
      )
    ).toEqual(['column.defaultExpression']);
    expect(
      text(designStatement(createTable({ columns: [column({ type: 'numeric(12, 2)' })] })))
    ).toContain('numeric(12, 2)');
  });

  it('refuses a system schema and an empty column list', () => {
    expect(
      paths(designStatement(createTable({ target: { ...target, schema: 'pg_catalog' } })))
    ).toEqual(['target']);
    expect(paths(designStatement(createTable({ columns: [] })))).toEqual(['columns']);
  });

  it('refuses a name over 63 bytes', () => {
    expect(paths(designStatement(createTable({ name: 'é'.repeat(32) })))).toEqual(['name']);
  });

  it('takes a reference to another schema, and asks for its table and column', async () => {
    const sql = await plans(
      createTable({
        columns: [
          column({
            name: 'c',
            type: 'bigint',
            references: { schema: 'crm', table: 'people', column: 'id' }
          })
        ]
      })
    );
    expect(sql).toContain('REFERENCES "crm"."people" ("id")');
    expect(
      paths(
        designStatement(
          createTable({ columns: [column({ references: { schema: '', table: '', column: '' } })] })
        )
      )
    ).toEqual(['columns.0.references.table', 'columns.0.references.column']);
  });
});

describe('PostgreSQL Add Column', () => {
  it('writes one ALTER TABLE', async () => {
    const sql = await plans({
      action: 'add-column',
      target: table,
      column: column({ name: 'shipped_at', type: 'timestamptz', defaultExpression: 'now()' })
    });
    expect(sql).toBe(
      'ALTER TABLE "public"."orders"\n  ADD COLUMN "shipped_at" timestamptz DEFAULT now()'
    );
  });

  it('refuses a primary key', () => {
    expect(
      paths(
        designStatement({
          action: 'add-column',
          target: table,
          column: column({ primaryKey: true })
        })
      )
    ).toEqual(['column.primaryKey']);
  });
});

describe('PostgreSQL Create Index', () => {
  it('writes the server-named B-tree index with no USING', async () => {
    expect(await plans(index())).toBe('CREATE INDEX ON "public"."orders" ("status")');
  });

  it('writes every option in the server order', async () => {
    const sql = await plans(
      index({
        name: 'orders_open_idx',
        unique: true,
        concurrently: true,
        keys: [
          { kind: 'column', value: 'customer_id', direction: 'asc', nulls: null },
          { kind: 'expression', value: 'lower(email)', direction: 'desc', nulls: 'last' }
        ],
        include: ['total'],
        where: "status = 'open'"
      })
    );
    expect(sql).toBe(
      [
        'CREATE UNIQUE INDEX CONCURRENTLY "orders_open_idx" ON "public"."orders" ("customer_id", (lower(email)) DESC NULLS LAST)',
        '  INCLUDE ("total")',
        "  WHERE (status = 'open')"
      ].join('\n')
    );
  });

  it('writes USING for another method', async () => {
    expect(
      await plans(
        index({
          method: 'gin',
          keys: [{ kind: 'column', value: 'tags', direction: 'asc', nulls: null }]
        })
      )
    ).toBe('CREATE INDEX ON "public"."orders" USING gin ("tags")');
  });

  it('holds the method rules', () => {
    expect(paths(designStatement(index({ method: 'gin', unique: true })))).toEqual(['unique']);
    expect(
      paths(
        designStatement(
          index({
            method: 'hash',
            keys: [
              { kind: 'column', value: 'a', direction: 'asc', nulls: null },
              { kind: 'column', value: 'b', direction: 'asc', nulls: null }
            ]
          })
        )
      )
    ).toEqual(['keys']);
    expect(paths(designStatement(index({ method: 'brin', include: ['x'] })))).toEqual(['include']);
    expect(
      paths(
        designStatement(
          index({
            method: 'gist',
            keys: [{ kind: 'column', value: 'a', direction: 'desc', nulls: null }]
          })
        )
      )
    ).toEqual(['keys.0.direction']);
  });

  it('refuses an empty key, no keys and a broken condition', () => {
    expect(paths(designStatement(index({ keys: [] })))).toEqual(['keys']);
    expect(
      paths(
        designStatement(
          index({ keys: [{ kind: 'expression', value: ' ', direction: 'asc', nulls: null }] })
        )
      )
    ).toEqual(['keys.0.value']);
    expect(paths(designStatement(index({ where: "status = 'open" })))).toEqual(['where']);
  });
});

describe('PostgreSQL maintenance', () => {
  it('writes ANALYZE, VACUUM and VACUUM (ANALYZE), never FULL', async () => {
    expect(await plans({ action: 'analyze', target: table })).toBe('ANALYZE "public"."orders"');
    expect(await plans({ action: 'vacuum', target: table })).toBe('VACUUM "public"."orders"');
    expect(await plans({ action: 'vacuum', target: table, analyze: true })).toBe(
      'VACUUM (ANALYZE) "public"."orders"'
    );
  });

  it('refuses Optimize and Materialize', () => {
    expect(paths(designStatement({ action: 'optimize', target: table }))).toEqual(['action']);
    expect(
      paths(designStatement({ action: 'materialize-index', target: table, name: 'i' }))
    ).toEqual(['action']);
  });
});
