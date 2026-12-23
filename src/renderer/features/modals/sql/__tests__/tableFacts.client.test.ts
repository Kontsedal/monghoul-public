import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { registerRootQueries } from '@renderer/data/queries/rootQueries';
import {
  declaresAutoincrement,
  engineParametersOf,
  plainEngineOf,
  readTableFacts,
  splitNullable
} from '@renderer/features/modals/sql/tableFacts';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { describe, expect, it } from 'vitest';

/**
 * A table's facts from its tree description, which the table dialogs and Copy as read. A wrong
 * fact writes wrong SQL: a copy that shares the source's sequence, a generated column the copy
 * cannot insert into, a replicated engine whose copy fails with "replica already exists".
 */

function reader(answer: unknown) {
  const trpc = createFakeTrpc();
  trpc.answers.set('providerCatalog.describe', answer);
  trpc.answers.set('providerCatalog.sqliteDescribe', answer);
  const root = createTestController(
    defineController(() => ({})),
    { deps: { trpc: trpc.client } }
  );
  registerRootQueries(trpc.client, root);
  const locatorSent = () =>
    (trpc.calls[0]?.input as { locator: Record<string, unknown> } | undefined)?.locator;
  return { deps: { trpc: trpc.client }, locatorSent };
}

const pgColumn = (name: string, type: string, patch: Record<string, unknown> = {}) => ({
  name,
  type,
  nullable: true,
  default: null,
  identity: null,
  generated: null,
  ...patch
});

const PG_TABLE = {
  providerId: 'postgresql',
  database: 'shop',
  schema: 'sales',
  table: 'orders'
} as const;

describe('PostgreSQL facts', () => {
  const description = {
    columns: [
      pgColumn('id', 'bigint', { nullable: false, default: "nextval('orders_id_seq'::regclass)" }),
      pgColumn('code', 'text', { default: "nextval('codes')::text" }),
      pgColumn('total', 'numeric', { default: 'price * qty', generated: 'stored' }),
      pgColumn('created', 'timestamptz', { default: 'now()' }),
      pgColumn('ref', 'integer', { identity: 'always' })
    ],
    primaryKey: { columns: ['id'] },
    partitioned: true
  };

  it('a sequence default on an integer becomes identity, and the copy does not share the sequence', async () => {
    const { deps } = reader(description);
    const facts = await readTableFacts(deps, 'c1', 1, PG_TABLE);
    const byName = Object.fromEntries(facts.columns.map((column) => [column.name, column]));
    expect(byName['id']).toMatchObject({
      defaultExpression: '',
      identity: 'by-default',
      primaryKey: true,
      nullable: false
    });
    // A sequence default on a text column is no identity: the copy keeps no default either.
    expect(byName['code']).toMatchObject({ defaultExpression: '', identity: 'none' });
    // A generated column becomes plain, with no default; its name is listed for the note.
    expect(byName['total']).toMatchObject({ defaultExpression: '', identity: 'none' });
    expect(facts.generated).toEqual(['total']);
    expect(byName['created']).toMatchObject({ defaultExpression: 'now()', primaryKey: false });
    expect(byName['ref']).toMatchObject({ identity: 'always' });
    expect(facts.partitioned).toBe(true);
    expect(facts.columnNames).toEqual(['id', 'code', 'total', 'created', 'ref']);
  });

  it('Copy as writes neither a generated nor an always-identity column, and keys the primary key', async () => {
    const { deps } = reader(description);
    const facts = await readTableFacts(deps, 'c1', 1, PG_TABLE);
    expect(facts.copyColumns.map(({ name, writable, key }) => [name, writable, key])).toEqual([
      ['id', true, true],
      ['code', true, false],
      ['total', false, false],
      ['created', true, false],
      ['ref', false, false]
    ]);
  });

  it('reads the relation as the kind it is asked for, and refuses what has no columns', async () => {
    const view = reader({ columns: [pgColumn('a', 'int')] });
    const facts = await readTableFacts(view.deps, 'c1', 1, PG_TABLE, 'view');
    expect(view.locatorSent()).toMatchObject({ kind: 'view', schema: 'sales', name: 'orders' });
    expect(facts.partitioned).toBe(false);
    const routine = reader({ kind: 'function', signature: '' });
    await expect(readTableFacts(routine.deps, 'c1', 1, PG_TABLE)).rejects.toThrow(
      'orders is not a table.'
    );
  });
});

const liteColumn = (name: string, patch: Record<string, unknown> = {}) => ({
  name,
  type: 'INTEGER',
  notNull: false,
  defaultExpression: null,
  primaryKeyPosition: 0,
  storage: 'normal',
  ...patch
});

describe('SQLite facts', () => {
  const TABLE = { providerId: 'sqlite', table: 'notes' } as const;

  it('one AUTOINCREMENT key keeps its autoincrement; hidden columns are left out; generated ones are not written', async () => {
    const { deps } = reader({
      sql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY autoincrement, body TEXT)',
      columns: [
        liteColumn('id', { primaryKeyPosition: 1, notNull: true }),
        liteColumn('body', { type: 'TEXT', defaultExpression: "''" }),
        liteColumn('words', { storage: 'generated-virtual' }),
        liteColumn('rank', { storage: 'hidden' })
      ],
      tableFacts: { strict: true, withoutRowid: true }
    });
    const facts = await readTableFacts(deps, 'c1', 1, TABLE);
    expect(facts.columnNames).toEqual(['id', 'body', 'words']);
    expect(
      facts.columns.map((c) => [c.name, c.autoincrement, c.nullable, c.defaultExpression])
    ).toEqual([
      ['id', true, false, ''],
      ['body', false, true, "''"],
      ['words', false, true, '']
    ]);
    expect(facts.generated).toEqual(['words']);
    expect(facts.copyColumns.map((c) => [c.name, c.writable, c.key])).toEqual([
      ['id', true, true],
      ['body', true, false],
      ['words', false, false]
    ]);
    expect(facts.options).toEqual({ strict: true, withoutRowid: true });
  });

  it('a key of two columns takes no autoincrement; a view is read as a view and has no table facts', async () => {
    const pair = reader({
      sql: 'CREATE TABLE pairs (a, b, PRIMARY KEY (a, b)) -- AUTOINCREMENT',
      columns: [
        liteColumn('a', { primaryKeyPosition: 1 }),
        liteColumn('b', { primaryKeyPosition: 2 })
      ]
    });
    const facts = await readTableFacts(pair.deps, 'c1', 1, TABLE);
    expect(facts.columns.map((c) => c.autoincrement)).toEqual([false, false]);
    expect(facts.options).toEqual({ strict: false, withoutRowid: false });

    const view = reader({ sql: null, columns: [liteColumn('a')] });
    await readTableFacts(view.deps, 'c1', 1, TABLE, 'view');
    expect(view.locatorSent()).toMatchObject({ kind: 'view', name: 'notes' });
    const other = reader({ sql: null, columns: [] });
    await readTableFacts(other.deps, 'c1', 1, TABLE, 'materialized-view');
    expect(other.locatorSent()).toMatchObject({ kind: 'table' });
  });
});

const chColumn = (name: string, type: string, patch: Record<string, unknown> = {}) => ({
  name,
  type,
  defaultKind: '',
  defaultExpression: '',
  keys: [],
  codec: '',
  comment: '',
  ...patch
});

describe('ClickHouse facts', () => {
  const TABLE = { providerId: 'clickhouse', database: 'logs', table: 'events' } as const;
  const description = {
    engine: 'ReplicatedReplacingMergeTree',
    engineFull:
      "ReplicatedReplacingMergeTree('/clickhouse/tables/{shard}/events', '{replica}', ver) ORDER BY id",
    comment: 'raw events',
    keys: { sorting: 'id, at', partition: 'toYYYYMM(at)', primary: 'id' },
    columns: [
      chColumn('id', 'UInt64', { keys: ['primary', 'sorting'] }),
      chColumn('at', 'DateTime', {
        keys: ['sorting'],
        defaultKind: 'DEFAULT',
        defaultExpression: 'now()'
      }),
      chColumn('host', 'LowCardinality(Nullable(String))', {
        codec: 'CODEC(ZSTD(3))',
        comment: 'who'
      }),
      chColumn('path', 'Nullable(String)'),
      chColumn('day', 'Date', { defaultKind: 'MATERIALIZED', defaultExpression: 'toDate(at)' }),
      chColumn('size', 'UInt32', { defaultKind: 'ALIAS', defaultExpression: 'length(path)' }),
      chColumn('tmp', 'String', { defaultKind: 'EPHEMERAL', defaultExpression: "''" })
    ]
  };

  it('a replicated table copies to the plain engine with the parameters after the path and the replica', async () => {
    const { deps } = reader(description);
    const facts = await readTableFacts(deps, 'c1', 1, TABLE);
    expect(facts.engine).toBe('ReplicatedReplacingMergeTree');
    expect(facts.options).toEqual({
      engine: 'ReplacingMergeTree',
      engineParameters: 'ver',
      orderBy: 'id, at',
      partitionBy: 'toYYYYMM(at)',
      // A primary key that differs from the sorting key is kept.
      primaryKey: 'id',
      comment: 'raw events'
    });
  });

  it('a column keeps its kind of default, its codec and its comment; Nullable moves to the Null box', async () => {
    const { deps } = reader(description);
    const facts = await readTableFacts(deps, 'c1', 1, TABLE);
    expect(
      facts.columns.map((c) => [c.name, c.type, c.nullable, c.defaultKind, c.defaultExpression])
    ).toEqual([
      ['id', 'UInt64', false, 'DEFAULT', ''],
      ['at', 'DateTime', false, 'DEFAULT', 'now()'],
      ['host', 'LowCardinality(String)', true, 'DEFAULT', ''],
      ['path', 'String', true, 'DEFAULT', ''],
      ['day', 'Date', false, 'MATERIALIZED', 'toDate(at)'],
      ['size', 'UInt32', false, 'ALIAS', 'length(path)'],
      // A kind the copy does not know is a plain column.
      ['tmp', 'String', false, 'DEFAULT', '']
    ]);
    expect(facts.columns[2]).toMatchObject({ codec: 'ZSTD(3)', comment: 'who' });
  });

  it('Copy as writes no MATERIALIZED or ALIAS column, and a sorting column is a key', async () => {
    const { deps } = reader(description);
    const facts = await readTableFacts(deps, 'c1', 1, TABLE);
    expect(facts.copyColumns.filter((c) => !c.writable).map((c) => c.name)).toEqual([
      'day',
      'size'
    ]);
    expect(facts.copyColumns.filter((c) => c.key).map((c) => c.name)).toEqual(['id', 'at']);
  });

  it('a primary key equal to the sorting key is not repeated, and a foreign-table asks for a table', async () => {
    const { deps, locatorSent } = reader({
      ...description,
      engine: 'MergeTree',
      engineFull: 'MergeTree ORDER BY id',
      keys: { sorting: 'id', partition: '', primary: 'id' }
    });
    const facts = await readTableFacts(deps, 'c1', 1, TABLE, 'foreign-table');
    expect(locatorSent()).toMatchObject({ kind: 'table', database: 'logs', name: 'events' });
    expect(facts.options).toMatchObject({
      engine: 'MergeTree',
      engineParameters: '',
      primaryKey: ''
    });
  });
});

describe('the engine helpers', () => {
  it.each([
    ['MergeTree', 'MergeTree', ''],
    ['MergeTree', 'MergeTree()', ''],
    ['ReplacingMergeTree', 'ReplacingMergeTree(ver, (a, b))', 'ver, (a, b)'],
    ['Log', 'TinyLog', ''],
    ['MergeTree', 'MergeTree(unclosed', '']
  ])('the parameters of %s in %s are %o', (engine, full, parameters) => {
    expect(engineParametersOf(engine, full)).toBe(parameters);
  });

  it.each([
    ['String', { type: 'String', nullable: false }],
    ['Nullable(Decimal(10, 2))', { type: 'Decimal(10, 2)', nullable: true }],
    ['LowCardinality(Nullable(String))', { type: 'LowCardinality(String)', nullable: true }],
    ['LowCardinality(String)', { type: 'LowCardinality(String)', nullable: false }]
  ])('%s splits into %o', (type, split) => {
    expect(splitNullable(type)).toEqual(split);
  });

  it.each([
    ['MergeTree', 'x', { engine: 'MergeTree', engineParameters: 'x' }],
    ['ReplicatedMergeTree', "'/path', '{replica}'", { engine: 'MergeTree', engineParameters: '' }],
    [
      'ReplicatedVersionedCollapsingMergeTree',
      "'/a,b', '{replica}', sign, f(x, y)",
      { engine: 'VersionedCollapsingMergeTree', engineParameters: 'sign, f(x, y)' }
    ]
  ])('%s(%s) copies as %o', (engine, parameters, plain) => {
    expect(plainEngineOf(engine, parameters)).toEqual(plain);
  });
});

describe('declaresAutoincrement', () => {
  it.each([
    ['CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT)', true],
    ['create table t (id integer primary key desc on conflict abort autoincrement, b)', true],
    ['CREATE TABLE t (id INTEGER PRIMARY KEY) -- AUTOINCREMENT later', false],
    ['CREATE TABLE t (id INTEGER PRIMARY KEY /* PRIMARY KEY AUTOINCREMENT */, b)', false],
    ['CREATE TABLE "autoincrement" (id INTEGER PRIMARY KEY)', false],
    [
      "CREATE TABLE t (id INTEGER PRIMARY KEY, note TEXT DEFAULT 'PRIMARY KEY AUTOINCREMENT')",
      false
    ],
    ['CREATE TABLE t (id INTEGER PRIMARY KEY, [primary key autoincrement] TEXT)', false]
  ])('%s is read as %s', (sql, expected) => {
    expect(declaresAutoincrement(sql)).toBe(expected);
  });
});
