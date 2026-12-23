import { describe, expect, it } from 'bun:test';
import {
  clickhouseColumnType,
  isKeylessEngine
} from '@shared/providers/sql/tableDesign/clickhouseDesign';
import { designStatement } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  ColumnDesign,
  CreateIndexDesign,
  CreateTableDesign,
  DesignResult,
  TableDesign
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { classifyClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseClassify';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';

/**
 * ClickHouse's table-dialog statements: the golden text of each action, the engine rules, and the
 * classifier's command and reasons for every built statement.
 */

const target = { providerId: 'clickhouse' as const, database: 'shop' };
const table = { ...target, table: 'events' };

function column(over: Partial<ColumnDesign> = {}): ColumnDesign {
  return {
    name: 'note',
    type: 'String',
    nullable: false,
    defaultExpression: '',
    primaryKey: false,
    unique: false,
    references: null,
    defaultKind: 'DEFAULT',
    codec: '',
    comment: '',
    ...over
  };
}

function createTable(over: Partial<CreateTableDesign> = {}): CreateTableDesign {
  return {
    action: 'create-table',
    target,
    name: 'events',
    columns: [column({ name: 'id', type: 'UInt64' })],
    ifNotExists: false,
    engine: 'MergeTree',
    engineParameters: '',
    orderBy: 'id',
    partitionBy: '',
    primaryKey: '',
    ttl: '',
    settings: '',
    comment: '',
    ...over
  };
}

function index(over: Partial<CreateIndexDesign> = {}): CreateIndexDesign {
  return {
    action: 'create-index',
    target: table,
    name: 'events_kind_idx',
    keys: [{ kind: 'column', value: 'kind', direction: 'asc', nulls: null }],
    unique: false,
    where: '',
    skipType: 'set',
    skipTypeParameters: '100',
    granularity: 1,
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

/** The built statement is one statement the classifier allows as the builder's command. */
function plans(design: TableDesign): { sql: string; reasons: string[] } {
  const result = designStatement(design);
  const sql = text(result);
  const lexed = lexClickhouse(sql);
  if (!lexed.ok) throw new Error(`lex error\n${sql}`);
  const classification = classifyClickhouse(lexed.tokens);
  expect({ sql, allowed: classification.allowed }).toEqual({ sql, allowed: true });
  if (result.ok) expect(classification.command).toBe(result.command);
  return { sql, reasons: classification.reviewReasons ?? [] };
}

describe('ClickHouse Create Table', () => {
  it('writes the columns, the engine and the keys in the server order', () => {
    const { sql, reasons } = plans(
      createTable({
        columns: [
          column({ name: 'id', type: 'UInt64' }),
          column({ name: 'at', type: 'DateTime', defaultExpression: 'now()' }),
          column({ name: 'kind', type: 'LowCardinality(String)', nullable: true }),
          column({
            name: 'day',
            type: 'Date',
            defaultKind: 'MATERIALIZED',
            defaultExpression: 'toDate(at)'
          }),
          column({ name: 'body', codec: 'ZSTD(3)', comment: "it's the body" })
        ],
        orderBy: '(kind, at)',
        partitionBy: 'toYYYYMM(at)',
        primaryKey: 'kind',
        ttl: 'at + INTERVAL 30 DAY',
        settings: 'index_granularity = 8192',
        comment: 'all events'
      })
    );
    expect(sql).toBe(
      [
        'CREATE TABLE `shop`.`events`',
        '(',
        '  `id` UInt64,',
        '  `at` DateTime DEFAULT now(),',
        '  `kind` LowCardinality(Nullable(String)),',
        '  `day` Date MATERIALIZED toDate(at),',
        "  `body` String COMMENT 'it\\'s the body' CODEC(ZSTD(3))",
        ')',
        'ENGINE = MergeTree',
        'ORDER BY (kind, at)',
        'PARTITION BY toYYYYMM(at)',
        'PRIMARY KEY kind',
        'TTL at + INTERVAL 30 DAY',
        'SETTINGS index_granularity = 8192',
        "COMMENT 'all events'"
      ].join('\n')
    );
    expect(reasons).toEqual([]);
  });

  it('puts a key of two expressions in brackets, as system.tables does not', () => {
    const { sql } = plans(
      createTable({ orderBy: 'id, at', partitionBy: 'toYYYYMM(at), kind', primaryKey: 'id' })
    );
    expect(sql).toContain('ORDER BY (id, at)');
    expect(sql).toContain('PARTITION BY (toYYYYMM(at), kind)');
    expect(sql).toEndWith('PRIMARY KEY id');
    expect(plans(createTable({ orderBy: '(id, at)' })).sql).toContain('ORDER BY (id, at)');
  });

  it('writes no keys for an engine outside the MergeTree family', () => {
    for (const engine of ['Null', 'Memory', 'Log', 'Buffer']) {
      expect(text(designStatement(createTable({ engine, orderBy: 'id' })))).not.toContain(
        'ORDER BY'
      );
    }
    expect(isKeylessEngine('ReplicatedReplacingMergeTree')).toBe(false);
    expect(isKeylessEngine('SharedMergeTree')).toBe(false);
  });

  it('refuses a top-level comma in a column type, default or codec', () => {
    expect(
      paths(designStatement(createTable({ columns: [column({ defaultExpression: '0, x' })] })))
    ).toEqual(['columns.0.defaultExpression']);
    expect(plans(createTable({ columns: [column({ type: 'Map(String, UInt8)' })] })).sql).toContain(
      'Map(String, UInt8)'
    );
  });

  it('writes ORDER BY tuple() for an empty sorting key', () => {
    expect(plans(createTable({ orderBy: '' })).sql).toContain('ORDER BY tuple()');
  });

  it('writes no keys for a Log or Memory engine, even when they are set', () => {
    const { sql } = plans(createTable({ engine: 'Memory', orderBy: 'id', ttl: 'x' }));
    expect(sql).toEndWith('ENGINE = Memory');
    expect(isKeylessEngine('Log')).toBe(true);
    expect(isKeylessEngine('MergeTree')).toBe(false);
  });

  it('writes engine parameters, and asks for them where the engine needs them', () => {
    expect(
      plans(createTable({ engine: 'ReplacingMergeTree', engineParameters: 'id' })).sql
    ).toContain('ENGINE = ReplacingMergeTree(id)');
    expect(paths(designStatement(createTable({ engine: 'CollapsingMergeTree' })))).toEqual([
      'engineParameters'
    ]);
    expect(paths(designStatement(createTable({ engine: 'Merge Tree' })))).toEqual(['engine']);
  });

  it('wraps Nullable once, and refuses it on a type that cannot be Nullable', () => {
    expect(clickhouseColumnType('String', true)).toBe('Nullable(String)');
    expect(clickhouseColumnType('Nullable(String)', true)).toBe('Nullable(String)');
    expect(clickhouseColumnType('LowCardinality(Nullable(String))', true)).toBe(
      'LowCardinality(Nullable(String))'
    );
    expect(clickhouseColumnType('String', false)).toBe('String');
    expect(
      paths(
        designStatement(
          createTable({ columns: [column({ type: 'Array(String)', nullable: true })] })
        )
      )
    ).toEqual(['columns.0.nullable']);
  });

  it('holds the column rules: no key, no unique, no reference, ALIAS without a codec', () => {
    expect(
      paths(
        designStatement(
          createTable({
            columns: [
              column({
                primaryKey: true,
                unique: true,
                references: { schema: '', table: 't', column: 'c' }
              })
            ]
          })
        )
      )
    ).toEqual(['columns.0.primaryKey', 'columns.0.unique', 'columns.0.references']);
    expect(
      paths(
        designStatement(
          createTable({
            columns: [column({ defaultKind: 'ALIAS', defaultExpression: '', codec: 'LZ4' })]
          })
        )
      )
    ).toEqual(['columns.0.defaultExpression', 'columns.0.codec']);
  });

  it('refuses a system database and a fragment that ends the statement', () => {
    expect(
      paths(designStatement(createTable({ target: { ...target, database: 'system' } })))
    ).toEqual(['target']);
    expect(paths(designStatement(createTable({ orderBy: 'id; DROP TABLE x' })))).toEqual([
      'orderBy'
    ]);
    expect(paths(designStatement(createTable({ settings: '# x' })))).toEqual(['settings']);
  });

  it('quotes odd names with backticks', () => {
    expect(
      plans(createTable({ name: 'a`b c', columns: [column({ name: 'select' })] })).sql
    ).toContain('CREATE TABLE `shop`.`a\\`b c`');
  });
});

describe('ClickHouse Add Column', () => {
  it('writes FIRST and AFTER', () => {
    const add = (
      position: { kind: 'first' } | { kind: 'after'; column: string } | { kind: 'last' }
    ) =>
      plans({ action: 'add-column', target: table, column: column({ name: 'x' }), position }).sql;
    expect(add({ kind: 'last' })).toBe('ALTER TABLE `shop`.`events`\n  ADD COLUMN `x` String');
    expect(add({ kind: 'first' })).toEndWith('ADD COLUMN `x` String FIRST');
    expect(add({ kind: 'after', column: 'id' })).toEndWith('ADD COLUMN `x` String AFTER `id`');
    expect(
      paths(
        designStatement({
          action: 'add-column',
          target: table,
          column: column(),
          position: { kind: 'after', column: '' }
        })
      )
    ).toEqual(['position']);
  });
});

describe('ClickHouse skip index', () => {
  it('writes ADD INDEX, which the classifier takes as a plain DDL', () => {
    const { sql, reasons } = plans(index());
    expect(sql).toBe(
      'ALTER TABLE `shop`.`events`\n  ADD INDEX `events_kind_idx` `kind` TYPE set(100) GRANULARITY 1'
    );
    expect(reasons).toEqual([]);
  });

  it('writes two keys as a tuple, and an expression as written', () => {
    expect(
      plans(
        index({
          skipType: 'minmax',
          skipTypeParameters: '',
          granularity: 4,
          keys: [
            { kind: 'column', value: 'a', direction: 'asc', nulls: null },
            { kind: 'expression', value: 'lower(b)', direction: 'asc', nulls: null }
          ]
        })
      ).sql
    ).toEndWith('ADD INDEX `events_kind_idx` (`a`, lower(b)) TYPE minmax GRANULARITY 4');
  });

  it('holds the skip index rules', () => {
    expect(paths(designStatement(index({ name: '' })))).toEqual(['name']);
    expect(paths(designStatement(index({ unique: true, where: 'x = 1' })))).toEqual([
      'unique',
      'where'
    ]);
    expect(paths(designStatement(index({ granularity: 0 })))).toEqual(['granularity']);
    expect(paths(designStatement(index({ granularity: 1.5 })))).toEqual(['granularity']);
    expect(paths(designStatement(index({ skipType: 'set(1)' })))).toEqual(['skipType']);
  });

  it('writes MATERIALIZE INDEX as a mutation that asks first', () => {
    const { sql, reasons } = plans({
      action: 'materialize-index',
      target: table,
      name: 'events_kind_idx'
    });
    expect(sql).toBe('ALTER TABLE `shop`.`events`\n  MATERIALIZE INDEX `events_kind_idx`');
    expect(reasons).toEqual(['mutation']);
  });
});

describe('ClickHouse Optimize Table', () => {
  it('writes FINAL and DEDUPLICATE, and DEDUPLICATE asks first', () => {
    expect(plans({ action: 'optimize', target: table }).sql).toBe('OPTIMIZE TABLE `shop`.`events`');
    expect(plans({ action: 'optimize', target: table, final: true }).reasons).toEqual([]);
    const both = plans({ action: 'optimize', target: table, final: true, deduplicate: true });
    expect(both.sql).toBe('OPTIMIZE TABLE `shop`.`events` FINAL DEDUPLICATE');
    expect(both.reasons).toEqual(['deduplicate']);
  });

  it('refuses Analyze and Vacuum', () => {
    expect(paths(designStatement({ action: 'analyze', target: table }))).toEqual(['action']);
    expect(paths(designStatement({ action: 'vacuum', target: table }))).toEqual(['action']);
  });
});
