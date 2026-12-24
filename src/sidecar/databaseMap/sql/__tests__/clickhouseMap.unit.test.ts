import { describe, expect, it } from 'bun:test';
import { unquoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import {
  buildClickhouseMap,
  type ClickhouseMapCatalog,
  clickhouseComparesNatively,
  clickhouseLikelyLines,
  clickhouseTypeFamily
} from '@sidecar/databaseMap/sql/clickhouseMap';
import { clickhouseUnknownOf } from '@sidecar/databaseMap/sql/clickhouseMapProvider';
import { RowReadDeniedError } from '@sidecar/databaseMap/sql/postgresqlMapRow';
import { measuredLine, type ScanLine } from '@sidecar/databaseMap/sql/postgresqlScan';
import { UnboundedReadError } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogSql';
import { primaryKeyColumns } from '@sidecar/providers/clickhouse/catalog/clickhouseMapCatalog';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';

/**
 * The map of a ClickHouse database: nodes keyed by name in one database, no declared line, Likely
 * lines from the names that end at a primary-key column of one key family, and no line a primary
 * key's, because ClickHouse has no unique key.
 */

const column = (table: string, name: string, type: string, inPrimaryKey = false) => ({
  table,
  name,
  type,
  inPrimaryKey
});

const CATALOG: ClickhouseMapCatalog = {
  tables: [
    { name: 'events', kind: 'table', primaryKey: ['kind', 'user_id'] },
    { name: 'users', kind: 'table', primaryKey: ['id'] },
    { name: 'countries', kind: 'table', primaryKey: ['code'] },
    { name: 'prices', kind: 'table', primaryKey: ['id'] },
    { name: 'big_buyers', kind: 'view', primaryKey: [] },
    { name: 'daily_mv', kind: 'materialized-view', primaryKey: [] }
  ],
  columns: [
    column('events', 'kind', 'LowCardinality(String)', true),
    column('events', 'user_id', 'UInt64', true),
    column('events', 'country_code', 'Nullable(String)'),
    column('events', 'price_id', 'Float64'),
    column('users', 'id', 'UInt64', true),
    column('users', 'parent_id', 'Nullable(UInt32)'),
    column('countries', 'code', 'FixedString(2)', true),
    column('prices', 'id', 'Decimal(18, 2)', true),
    column('big_buyers', 'user_id', 'UInt64'),
    column('daily_mv', 'user_id', 'UInt64')
  ],
  skipIndexes: [],
  capped: []
};

describe('the key families', () => {
  it('integers of every width, text, UUID, dates and times; no float, decimal, enum or array', () => {
    expect(clickhouseTypeFamily('Nullable(UInt64)')).toBe('integer');
    expect(clickhouseTypeFamily('Int8')).toBe('integer');
    expect(clickhouseTypeFamily('LowCardinality(Nullable(String))')).toBe('text');
    expect(clickhouseTypeFamily('FixedString(2)')).toBe('text');
    expect(clickhouseTypeFamily('UUID')).toBe('uuid');
    expect(clickhouseTypeFamily("DateTime64(3, 'UTC')")).toBe('datetime');
    for (const type of ['Float64', 'Decimal(18, 2)', "Enum8('a' = 1)", 'Array(UInt64)', 'JSON']) {
      expect(clickhouseTypeFamily(type)).toBeNull();
    }
    expect(clickhouseComparesNatively('UInt32', 'Nullable(Int64)')).toBe(true);
    expect(clickhouseComparesNatively('String', 'UInt64')).toBe(false);
    expect(clickhouseComparesNatively('Float64', 'Float64')).toBe(false);
  });
});

describe("a ClickHouse database's map", () => {
  it('a node for each table, view and materialized view, in the one database, with no declared line', () => {
    const parts = buildClickhouseMap(CATALOG, 'shop');
    expect(parts.collections.map((node) => [node.name, node.kind])).toEqual([
      ['events', 'table'],
      ['users', 'table'],
      ['countries', 'table'],
      ['prices', 'table'],
      ['big_buyers', 'view'],
      ['daily_mv', 'materialized-view']
    ]);
    expect(parts.collections[1]).toMatchObject({
      relation: { schema: 'shop', name: 'users' },
      fields: [
        { path: 'id', type: 'UInt64', optional: false },
        { path: 'parent_id', type: 'Nullable(UInt32)', optional: true }
      ]
    });
    expect(parts.relationships).toEqual([]);
    expect(buildClickhouseMap({ ...CATALOG, capped: ['tables'] }, 'shop').gaps).toEqual([
      { kind: 'fields', message: 'The map shows the first 2,000 tables.' }
    ]);
    // A cut list of skip indexes is a gap too.
    expect(
      buildClickhouseMap({ ...CATALOG, capped: ['columns', 'skipIndexes'] }, 'shop').gaps
    ).toEqual([
      {
        kind: 'fields',
        message: 'The map read the first 50,000 columns, so some tables show no columns.'
      },
      {
        kind: 'fields',
        message:
          'The map read the first 2,000 skip indexes, so it did not check the others against the keys.'
      }
    ]);
  });

  it('Likely lines end at a key column of one family; never at a float key or from a view', () => {
    const lines = clickhouseLikelyLines(CATALOG, '2026-10-24T00:00:00.000Z');
    const at = (source: string) =>
      lines.find((line) => `${line.source.collection}.${line.source.path}` === source);
    expect(at('events.user_id')).toMatchObject({
      target: { collection: 'users', path: 'id' },
      tier: 'likely',
      origin: 'scan',
      verdict: null,
      evidence: { valuesUnknown: 'not-checked', targetUnique: false, sourceIndexed: true }
    });
    // A materialized view is a source; a view is not.
    expect(at('daily_mv.user_id')).toMatchObject({ target: { collection: 'users' } });
    expect(at('big_buyers.user_id')).toBeUndefined();
    // Own table: `parent_id` names its own table's key.
    expect(at('users.parent_id')).toMatchObject({ target: { collection: 'users', path: 'id' } });
    // A float source and a decimal key are no key family.
    expect(at('events.price_id')).toBeUndefined();
    // No line is a primary key's: the score never takes the target as `_id`.
    for (const line of lines) {
      expect(line.tier).not.toBe('verified');
      expect(line.evidence?.noUniqueKey).toBe(true);
    }
  });

  it('a key column named _id is a plain column: no check makes its line Verified', () => {
    const catalog: ClickhouseMapCatalog = {
      tables: [
        { name: 'docs', kind: 'table', primaryKey: ['_id'] },
        { name: 'notes', kind: 'table', primaryKey: ['n'] }
      ],
      columns: [
        column('docs', '_id', 'UInt64', true),
        column('notes', 'n', 'UInt64', true),
        column('notes', 'doc_id', 'UInt64')
      ],
      skipIndexes: [],
      capped: []
    };
    const [line] = clickhouseLikelyLines(catalog, '2026-10-24T00:00:00.000Z');
    expect(line).toMatchObject({
      target: { collection: 'docs', path: '_id' },
      tier: 'likely',
      evidence: { noUniqueKey: true }
    });
    if (!line) throw new Error('no line');
    const item = (patch: Partial<ScanLine>): ScanLine => ({
      line,
      check: {
        source: { schema: 'shop', name: 'notes' },
        column: 'doc_id',
        target: { schema: 'shop', name: 'docs' },
        targetColumn: '_id',
        sameFamily: true
      },
      sourceType: 'UInt64',
      primary: false,
      ...patch
    });
    const all = { counts: { sampled: 1000, present: 1000, tested: 30, matched: 30 } };
    const at = '2026-10-24T00:00:00.000Z';
    // Every value found: Likely, with the mark, for a Scan and for Add Relationship.
    const scanned = measuredLine(item({ noUniqueKey: true }), all, at);
    expect(scanned.tier).toBe('likely');
    expect(scanned.evidence?.noUniqueKey).toBe(true);
    expect(measuredLine(item({ noUniqueKey: true, fresh: true }), all, at).tier).toBe('likely');
    // A stored line that kept its evidence gets the mark and stays Likely at most.
    const stored = { ...line, tier: 'verified' as const };
    const kept = measuredLine(
      { ...item({ noUniqueKey: true }), line: stored },
      { unknown: 'timeout' },
      at
    );
    expect(kept.tier).toBe('likely');
    expect(kept.evidence?.noUniqueKey).toBe(true);
    // A PostgreSQL column named _id that is no primary key is a plain column too.
    const unmarked = { ...line, evidence: line.evidence ? { ...line.evidence } : null };
    delete unmarked.evidence?.noUniqueKey;
    expect(measuredLine(item({ line: unmarked }), all, at).tier).toBe('likely');
    // A primary key is the identity, and its line can be Verified.
    expect(measuredLine(item({ line: unmarked, primary: true }), all, at).tier).toBe('verified');
  });
});

describe("a ClickHouse database's findings", () => {
  it('an unsorted MergeTree table, and a skip index on the key column; a refused read is a gap', () => {
    const catalog: ClickhouseMapCatalog = {
      ...CATALOG,
      tables: [
        ...CATALOG.tables,
        { name: 'raw', kind: 'table', primaryKey: [], unsortedMergeTree: true }
      ],
      skipIndexes: [
        { table: 'users', name: 'by_id', expr: '`id`' },
        { table: 'users', name: 'by_parent', expr: 'parent_id' },
        { table: 'events', name: 'by_user', expr: 'user_id' },
        // An expression on the key column is not the column.
        { table: 'users', name: 'by_hash', expr: 'cityHash64(`id`)' }
      ]
    };
    expect(buildClickhouseMap(catalog, 'shop').findings).toEqual([
      { id: 'no-sorting-key:raw', kind: 'no-sorting-key', collection: 'raw', hidden: false },
      {
        id: 'skip-index-on-key:users:by_id',
        kind: 'skip-index-on-key',
        collection: 'users',
        hidden: false,
        index: 'by_id',
        column: 'id',
        sql: 'ALTER TABLE `shop`.`users` DROP INDEX `by_id`;'
      }
    ]);
    expect(buildClickhouseMap({ ...CATALOG, skipIndexes: null }, 'shop').gaps).toEqual([
      {
        kind: 'unauthorized',
        command: 'system.data_skipping_indices',
        message: 'This login cannot read the skip indexes, so the map does not check them.'
      }
    ]);
  });
});

describe('the primary key text', () => {
  it('reads the leading columns in order, backticks off, and stops at an expression', () => {
    expect(primaryKeyColumns('kind, user_id')).toEqual(['kind', 'user_id']);
    expect(primaryKeyColumns('`key col`')).toEqual(['key col']);
    expect(primaryKeyColumns('toStartOfDay(ts), id')).toEqual([]);
    expect(primaryKeyColumns('id, cityHash64(a, b), c')).toEqual(['id']);
    expect(primaryKeyColumns('')).toEqual([]);
  });

  it('keeps an escaped or doubled backtick, a comma and a bracket inside a name', () => {
    expect(primaryKeyColumns('`a\\`b`, id')).toEqual(['a`b', 'id']);
    expect(primaryKeyColumns('`a``b`, id')).toEqual(['a`b', 'id']);
    expect(primaryKeyColumns('`x, (y`, id')).toEqual(['x, (y', 'id']);
    expect(primaryKeyColumns('`back\\\\`, `new\\nline`')).toEqual(['back\\', 'new\nline']);
    expect(unquoteClickhouseIdentifier('`a\\`b`')).toBe('a`b');
    expect(unquoteClickhouseIdentifier('user_id')).toBe('user_id');
    for (const text of ['cityHash64(id)', '`a`b`', '`a\\`', '`', 'a b']) {
      expect(unquoteClickhouseIdentifier(text)).toBeNull();
    }
  });

  it('matches a skip index on a key column whose name has an escaped backtick', () => {
    const catalog: ClickhouseMapCatalog = {
      tables: [{ name: 't', kind: 'table', primaryKey: primaryKeyColumns('`a\\`b`, id') }],
      columns: [column('t', 'a`b', 'UInt64', true)],
      skipIndexes: [{ table: 't', name: 'i', expr: '`a\\`b`' }],
      capped: []
    };
    expect(buildClickhouseMap(catalog, 'shop').findings).toMatchObject([
      { id: 'skip-index-on-key:t:i', column: 'a`b' }
    ]);
  });
});

describe("a ClickHouse check's unknown outcome", () => {
  it('the time limit is a timeout; a refused read is unauthorized', () => {
    const error = (code: number) =>
      new ClickhouseServerError({ code, codeName: null, message: 'x', position: null });
    expect(clickhouseUnknownOf(error(159))).toBe('timeout');
    // The row limit of a check, and a check that cannot be bounded and does not run.
    expect(clickhouseUnknownOf(error(158))).toBe('timeout');
    expect(clickhouseUnknownOf(new UnboundedReadError())).toBe('not-checked');
    expect(clickhouseUnknownOf(error(497))).toBe('unauthorized');
    expect(clickhouseUnknownOf(new RowReadDeniedError())).toBe('unauthorized');
    expect(clickhouseUnknownOf(error(62))).toBe('error');
    expect(clickhouseUnknownOf(new Error('lost'))).toBe('error');
  });
});
