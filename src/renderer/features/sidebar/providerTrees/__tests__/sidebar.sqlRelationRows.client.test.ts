import {
  RELATION_COLUMN_CAP,
  relationChildRows
} from '@renderer/features/sidebar/providerTrees/sidebar.sqlRelationRows';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import type {
  PostgresqlColumn,
  PostgresqlRelationDescription
} from '@shared/providers/postgresql/postgresqlDescription';
import { describe, expect, it } from 'vitest';

/**
 * The rows under an open PostgreSQL relation: one row per column with its type and marks, a cap
 * with a line, then the `indexes` row; a line while it loads or fails.
 */

const column = (name: string, patch: Partial<PostgresqlColumn> = {}): PostgresqlColumn =>
  ({
    name,
    position: 1,
    type: 'integer',
    nullable: true,
    default: null,
    identity: null,
    generated: null,
    privileges: { select: true, insert: true, update: true },
    ...patch
  }) as PostgresqlColumn;

const described = (patch: Partial<PostgresqlRelationDescription> = {}) =>
  ({
    columns: [
      column('id', { type: 'bigint', nullable: false, identity: 'always' }),
      column('customer_id', { nullable: false }),
      column('secret', {
        type: 'text',
        privileges: { select: false, insert: false, update: false }
      })
    ],
    primaryKey: { name: 'pk', columns: ['id'], deferrable: false },
    foreignKeys: [{ columns: ['customer_id'] }],
    indexes: [{ name: 'pk', definition: 'CREATE UNIQUE INDEX pk ON t USING btree (id)' }],
    ...patch
  }) as unknown as PostgresqlRelationDescription;

const labelOf = (row: SidebarRow) =>
  row.label.kind === 'column' ? `${row.label.text} ${row.label.detail}` : row.label;

describe('relationChildRows', () => {
  it('draws each column with its type and marks, then the indexes row with its count', () => {
    const rows = relationChildRows('pr:t', { state: 'ready', description: described() });
    expect(rows.slice(0, 3).map(labelOf)).toEqual([
      'id bigint · PK · identity',
      'customer_id integer · FK · not null',
      'secret text · no read'
    ]);
    expect(rows[0]?.label).toMatchObject({
      spoken: 'column, bigint, primary key, identity'
    });
    const indexes = rows[3]!;
    expect(indexes).toMatchObject({
      id: 'pr:t|indexes',
      expandable: true,
      suffix: { count: 1 }
    });
    expect(indexes.children?.[0]).toMatchObject({
      label: { kind: 'index', text: 'pk' },
      title: 'CREATE UNIQUE INDEX pk ON t USING btree (id)'
    });
  });

  it('a wide table draws the cap and a line; no index draws no indexes row', () => {
    const many = Array.from({ length: RELATION_COLUMN_CAP + 5 }, (_, i) => column(`c${i}`));
    const rows = relationChildRows('pr:t', {
      state: 'ready',
      description: described({ columns: many, indexes: [], primaryKey: null, foreignKeys: [] })
    });
    expect(rows).toHaveLength(RELATION_COLUMN_CAP + 1);
    expect(rows.at(-1)?.label).toMatchObject({
      kind: 'status',
      line: {
        text: `${RELATION_COLUMN_CAP} of ${RELATION_COLUMN_CAP + 5} columns. Open Details for all.`
      }
    });
  });

  it('a ClickHouse object: its key marks and how a value comes, then its skip indexes', () => {
    const ch = {
      providerId: 'clickhouse',
      columns: [
        {
          name: 'day',
          type: 'Date',
          keys: ['partition', 'sorting', 'primary'],
          defaultKind: '',
          comment: ''
        },
        { name: 'total', type: 'UInt64', keys: [], defaultKind: 'MATERIALIZED', comment: 'sum' }
      ],
      skipIndexes: {
        state: 'available',
        rows: [{ name: 'by_total', type: 'minmax', expression: 'total', granularity: '4' }]
      }
    };
    const rows = relationChildRows('pr:e', { state: 'ready', description: ch as never });
    expect(rows.slice(0, 2).map(labelOf)).toEqual([
      'day Date · partition key · sorting key · PK',
      'total UInt64 · materialized'
    ]);
    expect(rows[2]).toMatchObject({
      label: { kind: 'text', text: 'skip indexes' },
      suffix: { count: 1 },
      children: [{ title: 'minmax(total) GRANULARITY 4' }]
    });
    // A section the user may not read says why under its row.
    const refused = relationChildRows('pr:e', {
      state: 'ready',
      description: { ...ch, skipIndexes: { state: 'unavailable', reason: 'No grant' } } as never
    });
    expect(refused[2]?.children?.[0]?.label).toMatchObject({
      kind: 'status',
      line: { text: 'No grant' }
    });
  });

  it("a SQLite table's columns, then its indexes and its triggers, which the root does not list", () => {
    const table = {
      providerId: 'sqlite',
      locator: { version: 1, providerId: 'sqlite', kind: 'table', name: 'orders' },
      kind: 'table',
      observedAt: 1,
      sql: 'CREATE TABLE orders (id INTEGER PRIMARY KEY, day TEXT)',
      table: 'orders',
      columns: [
        {
          cid: 0,
          name: 'id',
          type: 'INTEGER',
          notNull: false,
          defaultValue: null,
          primaryKeyPosition: 1,
          storage: 'normal'
        },
        {
          cid: 1,
          name: 'day',
          type: 'TEXT',
          notNull: false,
          defaultValue: null,
          primaryKeyPosition: 0,
          storage: 'normal'
        }
      ],
      tableFacts: {
        tableType: 'table',
        withoutRowid: false,
        strict: false,
        primaryKey: ['id'],
        indexes: [
          {
            name: 'orders_by_day',
            origin: 'c',
            unique: false,
            partial: false,
            columns: [{ name: 'day', descending: false }]
          }
        ],
        foreignKeys: [],
        triggers: ['orders_audit']
      }
    };
    const rows = relationChildRows('pr:o', { state: 'ready', description: table as never });
    expect(rows.map((row) => row.label)).toMatchObject([
      { kind: 'column', text: 'id' },
      { kind: 'column', text: 'day' },
      { kind: 'text', text: 'indexes' },
      { kind: 'text', text: 'triggers' }
    ]);
    expect(rows[3]).toMatchObject({
      id: 'pr:o|triggers',
      suffix: { count: 1 },
      children: [
        { id: 'pr:o|triggers|orders_audit', label: { kind: 'index', text: 'orders_audit' } }
      ]
    });
  });

  it('a line while it loads, and the reason when it cannot be read', () => {
    expect(relationChildRows('pr:t', undefined)[0]?.label).toMatchObject({
      kind: 'status',
      line: { kind: 'note', text: 'Loading columns…' }
    });
    expect(
      relationChildRows('pr:t', { state: 'problem', text: 'No access' })[0]?.label
    ).toMatchObject({
      kind: 'status',
      line: { kind: 'error', text: 'No access' }
    });
  });
});
