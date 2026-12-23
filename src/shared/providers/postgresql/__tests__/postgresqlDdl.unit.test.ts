import { describe, expect, it } from 'bun:test';
import {
  buildPostgresqlDdl,
  DDL_HEADER,
  type PostgresqlDdlColumn,
  type PostgresqlDdlFacts
} from '@shared/providers/postgresql/postgresqlDdl';

/**
 * The CREATE text of a relation from its catalog facts: one rule per case. The live round trip
 * (`catalogDdl.integration.test.ts`) proves that PostgreSQL takes the text.
 */

const column = (patch: Partial<PostgresqlDdlColumn> = {}): PostgresqlDdlColumn => ({
  name: 'id',
  type: 'bigint',
  notNull: false,
  local: true,
  identity: null,
  generated: null,
  expression: null,
  collation: null,
  comment: null,
  ...patch
});

const facts = (patch: Partial<PostgresqlDdlFacts> = {}): PostgresqlDdlFacts => ({
  kind: 'table',
  schema: 'sales',
  name: 'orders',
  persistence: 'permanent',
  partitionKey: null,
  partitionOf: null,
  inherits: [],
  options: null,
  columns: [column()],
  constraints: [],
  indexes: [],
  comment: null,
  definition: null,
  populated: null,
  foreign: null,
  ...patch
});

const statements = (text: string) => text.split('\n\n');

describe('buildPostgresqlDdl', () => {
  it('starts with the header that names what it leaves out', () => {
    const text = buildPostgresqlDdl(facts());
    expect(statements(text)[0]).toBe(DDL_HEADER);
    expect(DDL_HEADER).toContain('grants');
  });

  it('a table: each column with identity, generated, default, collation and NOT NULL, then its constraints', () => {
    const text = buildPostgresqlDdl(
      facts({
        columns: [
          column({ identity: 'always', notNull: true }),
          column({ name: 'total', type: 'numeric(12,2)', expression: '0', notNull: true }),
          column({
            name: 'net',
            type: 'numeric',
            generated: 'stored',
            expression: '(total * 0.8)'
          }),
          column({ name: 'note', type: 'text', collation: '"pg_catalog"."C"' }),
          column({ name: 'inherited', local: false })
        ],
        constraints: [
          { name: 'orders_pkey', definition: 'PRIMARY KEY (id)', validated: true },
          {
            name: 'positive',
            definition: 'CHECK ((total > (0)::numeric)) NOT VALID',
            validated: false
          }
        ]
      })
    );
    expect(statements(text)[1]).toBe(
      [
        'CREATE TABLE "sales"."orders" (',
        '  "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,',
        '  "total" numeric(12,2) DEFAULT 0 NOT NULL,',
        '  "net" numeric GENERATED ALWAYS AS ((total * 0.8)) STORED,',
        '  "note" text COLLATE "pg_catalog"."C",',
        '  CONSTRAINT "orders_pkey" PRIMARY KEY (id)',
        ');'
      ].join('\n')
    );
    // A constraint not validated comes after, as CREATE TABLE cannot take NOT VALID.
    expect(statements(text)[2]).toBe(
      'ALTER TABLE "sales"."orders" ADD CONSTRAINT "positive" CHECK ((total > (0)::numeric)) NOT VALID;'
    );
  });

  it('an unlogged, inheriting, partitioned table with options; odd names are quoted', () => {
    const text = buildPostgresqlDdl(
      facts({
        schema: 'My "Schema"',
        name: 'order',
        persistence: 'unlogged',
        inherits: ['"sales"."base"'],
        partitionKey: 'RANGE (id)',
        options: 'fillfactor=70'
      })
    );
    expect(statements(text)[1]).toBe(
      'CREATE UNLOGGED TABLE "My ""Schema"""."order" (\n  "id" bigint\n)\nINHERITS ("sales"."base")\nPARTITION BY RANGE (id)\nWITH (fillfactor=70);'
    );
  });

  it('a partition: PARTITION OF its parent with its bound, and its own constraints after', () => {
    const text = buildPostgresqlDdl(
      facts({
        name: 'orders_2026',
        partitionOf: {
          parent: 'sales.orders',
          bound: "FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')"
        },
        constraints: [{ name: 'c', definition: 'CHECK ((id > 0))', validated: true }]
      })
    );
    expect(statements(text).slice(1)).toEqual([
      'CREATE TABLE "sales"."orders_2026" PARTITION OF sales.orders\n  FOR VALUES FROM (\'2026-01-01\') TO (\'2027-01-01\');',
      'ALTER TABLE "sales"."orders_2026" ADD CONSTRAINT "c" CHECK ((id > 0));'
    ]);
  });

  it('a foreign partition names its server; an unlogged partition keeps its persistence and options', () => {
    const foreign = buildPostgresqlDdl(
      facts({
        kind: 'foreign-table',
        name: 'orders_eu',
        partitionOf: { parent: 'sales.orders', bound: "FOR VALUES IN ('eu')" },
        foreign: { server: 'eu_srv', options: "table_name 'orders'" }
      })
    );
    expect(statements(foreign)[1]).toBe(
      `CREATE FOREIGN TABLE "sales"."orders_eu" PARTITION OF sales.orders\n  FOR VALUES IN ('eu')\nSERVER "eu_srv"\nOPTIONS (table_name 'orders');`
    );
    const unlogged = buildPostgresqlDdl(
      facts({
        persistence: 'unlogged',
        options: 'fillfactor=70',
        partitionOf: { parent: 'sales.orders', bound: 'DEFAULT' }
      })
    );
    expect(statements(unlogged)[1]).toBe(
      'CREATE UNLOGGED TABLE "sales"."orders" PARTITION OF sales.orders\n  DEFAULT\nWITH (fillfactor=70);'
    );
  });

  it('a temporary view stays temporary', () => {
    const text = buildPostgresqlDdl(
      facts({ kind: 'view', persistence: 'temporary', definition: 'SELECT 1 AS a' })
    );
    expect(statements(text)[1]).toBe(
      'CREATE OR REPLACE TEMPORARY VIEW "orders" AS\nSELECT 1 AS a;'
    );
  });

  it('a temporary table names no schema: its pg_temp schema is the session own', () => {
    const text = buildPostgresqlDdl(facts({ schema: 'pg_temp_3', persistence: 'temporary' }));
    expect(statements(text)[1]).toBe('CREATE TEMPORARY TABLE "orders" (\n  "id" bigint\n);');
  });

  it('indexes, an INVALID one marked, and the comments of the table, its columns and its indexes', () => {
    const text = buildPostgresqlDdl(
      facts({
        columns: [column({ comment: "'the key'" })],
        indexes: [
          {
            name: 'by_id',
            definition: 'CREATE INDEX by_id ON sales.orders USING btree (id)',
            invalid: false,
            comment: "'fast'"
          },
          {
            name: 'broken',
            definition: 'CREATE INDEX broken ON sales.orders USING btree (id)',
            invalid: true,
            comment: null
          }
        ],
        comment: "'it''s the orders'"
      })
    );
    expect(statements(text).slice(2)).toEqual([
      'CREATE INDEX by_id ON sales.orders USING btree (id);',
      '-- An INVALID index:\nCREATE INDEX broken ON sales.orders USING btree (id);',
      `COMMENT ON TABLE "sales"."orders" IS 'it''s the orders';`,
      `COMMENT ON COLUMN "sales"."orders"."id" IS 'the key';`,
      `COMMENT ON INDEX "sales"."by_id" IS 'fast';`
    ]);
  });

  it('a view and a materialized view take their SELECT with no second semicolon', () => {
    const view = buildPostgresqlDdl(
      facts({ kind: 'view', definition: ' SELECT 1 AS a;', options: 'security_barrier=true' })
    );
    expect(statements(view)[1]).toBe(
      'CREATE OR REPLACE VIEW "sales"."orders" WITH (security_barrier=true) AS\nSELECT 1 AS a;'
    );
    const empty = buildPostgresqlDdl(
      facts({ kind: 'materialized-view', definition: 'SELECT 1 AS a;', populated: false })
    );
    expect(statements(empty)[1]).toBe(
      'CREATE MATERIALIZED VIEW "sales"."orders" AS\nSELECT 1 AS a\nWITH NO DATA;'
    );
    const full = buildPostgresqlDdl(
      facts({ kind: 'materialized-view', definition: 'SELECT 1 AS a', populated: true })
    );
    expect(statements(full)[1]).toEndWith('\nWITH DATA;');
  });

  it('a foreign table names its server and options; no columns is an empty list', () => {
    const text = buildPostgresqlDdl(
      facts({
        kind: 'foreign-table',
        columns: [],
        foreign: { server: 'files', options: "filename '/tmp/a.csv'" }
      })
    );
    expect(statements(text)[1]).toBe(
      'CREATE FOREIGN TABLE "sales"."orders" ()\nSERVER "files"\nOPTIONS (filename \'/tmp/a.csv\');'
    );
  });
});
