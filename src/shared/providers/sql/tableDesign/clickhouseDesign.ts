/**
 * ClickHouse's statements of the table dialogs: CREATE TABLE with its engine and keys, ALTER TABLE
 * ... ADD COLUMN, a skip index (ALTER TABLE ... ADD INDEX), MATERIALIZE INDEX and OPTIMIZE TABLE.
 * The text is the final layout. Pure.
 *
 * The classifier refuses ON CLUSTER and CREATE TEMPORARY, so the builder writes neither. A column
 * has no primary key, unique or foreign key in ClickHouse: the table's ORDER BY is its key.
 */

import { clickhouseLiteral } from '../../clickhouse/clickhouseMapKey';
import { quoteClickhouseIdentifier } from '../../clickhouse/clickhouseQuote';
import { isClickhouseSystemDatabase } from '../../clickhouse/clickhouseTreeAction';
import {
  checkFragment,
  checkName,
  DESIGN_MAX_COLUMNS,
  DESIGN_MAX_KEYS,
  duplicateNames,
  hasTopLevelComma
} from './fragments';
import type {
  AddColumnDesign,
  ColumnDesign,
  CreateIndexDesign,
  CreateTableDesign,
  DesignResult,
  FieldProblem,
  MaintenanceDesign,
  MaterializeIndexDesign,
  TableDesign
} from './tableDesign.types';

/** The engines the Engine field suggests. Any other engine name is taken as typed. */
export const CLICKHOUSE_ENGINES = [
  'MergeTree',
  'ReplacingMergeTree',
  'SummingMergeTree',
  'AggregatingMergeTree',
  'CollapsingMergeTree',
  'VersionedCollapsingMergeTree',
  'Log',
  'Memory'
] as const;

/** The skip index types the Type field offers, with their default parameters. */
export const CLICKHOUSE_SKIP_TYPES: ReadonlyArray<{ type: string; parameters: string }> = [
  { type: 'minmax', parameters: '' },
  { type: 'set', parameters: '100' },
  { type: 'bloom_filter', parameters: '0.025' },
  { type: 'ngrambf_v1', parameters: '3, 256, 2, 0' },
  { type: 'tokenbf_v1', parameters: '256, 2, 0' }
];

/**
 * The engines with a sorting key, partitions, a primary key and TTL: the MergeTree family, with
 * its Replicated and Shared forms. Every other engine (Log, Memory, Null, Buffer, Distributed,
 * Kafka, ...) takes none, and the server refuses an ORDER BY on it.
 */
const KEYED_ENGINES = /MergeTree$/;
/** The engines that need parameters: the sign column, and the version column. */
const PARAMETER_ENGINES: Record<string, string> = {
  CollapsingMergeTree: 'CollapsingMergeTree needs its sign column, such as sign.',
  VersionedCollapsingMergeTree:
    'VersionedCollapsingMergeTree needs its sign and version columns, such as sign, version.'
};
/** The types that cannot be Nullable. */
const NOT_NULLABLE = /^(Array|Map|Tuple|Nested|AggregateFunction|SimpleAggregateFunction)\(/;
const ENGINE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const SKIP_TYPE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
/** The largest granularity of a skip index the dialog takes. */
export const SKIP_GRANULARITY_MAX = 8192;

type Ch = { providerId: 'clickhouse'; database: string };

/**
 * A column's name as a sorting key: as written when it is a plain name, else quoted. A plain name
 * that ClickHouse reads as a literal (`null`, `true`, `false`, `inf`, `nan`) is quoted too, or the
 * table would sort by a constant.
 */
export function clickhouseKeyName(name: string): string {
  const plain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^(null|true|false|inf|nan)$/i.test(name);
  return plain ? name : quoteClickhouseIdentifier(name);
}

/** Whether an engine has no sorting key: any engine outside the MergeTree family. */
export function isKeylessEngine(engine: string): boolean {
  return !KEYED_ENGINES.test(engine.trim());
}

/** Whether a typed column type is Nullable already, as `Nullable(` or `LowCardinality(Nullable(`. */
export function isNullableType(type: string): boolean {
  return /^(LowCardinality\()?Nullable\(/.test(type.trim());
}

/** The column's type with the Null box applied: `Nullable(T)`, inside a LowCardinality. */
export function clickhouseColumnType(type: string, nullable: boolean): string {
  const trimmed = type.trim();
  if (!nullable || isNullableType(trimmed)) return trimmed;
  const low = /^LowCardinality\((.*)\)$/.exec(trimmed);
  if (low !== null) return `LowCardinality(Nullable(${low[1]}))`;
  return `Nullable(${trimmed})`;
}

function qualified(database: string, table: string): string {
  return `${quoteClickhouseIdentifier(database)}.${quoteClickhouseIdentifier(table)}`;
}

function checkDatabase(problems: FieldProblem[], database: string): void {
  if (isClickhouseSystemDatabase(database)) {
    problems.push({
      path: 'target',
      message: `The system database ${database} cannot be changed here.`
    });
  }
}

function literal(problems: FieldProblem[], path: string, text: string): string {
  const quoted = clickhouseLiteral(text);
  if (quoted === null) {
    problems.push({ path, message: 'A comment cannot hold a NUL character.' });
    return "''";
  }
  return quoted;
}

function columnProblems(problems: FieldProblem[], column: ColumnDesign, path: string): void {
  checkName(problems, `${path}.name`, column.name, 'clickhouse');
  const type = column.type.trim();
  if (type === '')
    problems.push({ path: `${path}.type`, message: 'Enter a type.', required: true });
  else checkFragment(problems, `${path}.type`, type, 'clickhouse', { single: true });
  if (column.nullable && NOT_NULLABLE.test(type)) {
    problems.push({ path: `${path}.nullable`, message: 'This type cannot be Nullable.' });
  }
  checkFragment(problems, `${path}.defaultExpression`, column.defaultExpression, 'clickhouse', {
    single: true
  });
  const kind = column.defaultKind ?? 'DEFAULT';
  if (kind !== 'DEFAULT' && column.defaultExpression.trim() === '') {
    problems.push({
      path: `${path}.defaultExpression`,
      message: `A ${kind} column needs an expression.`,
      required: true
    });
  }
  checkFragment(problems, `${path}.codec`, column.codec, 'clickhouse', { single: true });
  if (kind === 'ALIAS' && (column.codec ?? '').trim() !== '') {
    problems.push({ path: `${path}.codec`, message: 'An ALIAS column has no codec.' });
  }
  if (column.primaryKey) {
    problems.push({
      path: `${path}.primaryKey`,
      message: 'A ClickHouse column has no primary key. Use Order by.'
    });
  }
  if (column.unique) {
    problems.push({ path: `${path}.unique`, message: 'ClickHouse has no unique columns.' });
  }
  if (column.references !== null) {
    problems.push({ path: `${path}.references`, message: 'ClickHouse has no foreign keys.' });
  }
}

function columnText(problems: FieldProblem[], column: ColumnDesign, path: string): string {
  const parts = [
    quoteClickhouseIdentifier(column.name),
    clickhouseColumnType(column.type, column.nullable)
  ];
  if (column.defaultExpression.trim() !== '') {
    parts.push(`${column.defaultKind ?? 'DEFAULT'} ${column.defaultExpression.trim()}`);
  }
  // COMMENT before CODEC: ClickHouse 26.3 refuses a COMMENT after the codec, and 26.8 takes both.
  if ((column.comment ?? '') !== '') {
    parts.push(`COMMENT ${literal(problems, `${path}.comment`, column.comment ?? '')}`);
  }
  if ((column.codec ?? '').trim() !== '') parts.push(`CODEC(${(column.codec ?? '').trim()})`);
  return parts.join(' ');
}

function createTable(design: CreateTableDesign, target: Ch): DesignResult {
  const problems: FieldProblem[] = [];
  checkDatabase(problems, target.database);
  checkName(problems, 'name', design.name, 'clickhouse');
  if (design.columns.length === 0)
    problems.push({ path: 'columns', message: 'Add a column.', required: true });
  if (design.columns.length > DESIGN_MAX_COLUMNS) {
    problems.push({
      path: 'columns',
      message: `A table can have at most ${DESIGN_MAX_COLUMNS} columns here.`
    });
  }
  design.columns.forEach((column, index) => {
    columnProblems(problems, column, `columns.${index}`);
  });
  duplicateNames(
    problems,
    design.columns.map((column) => column.name),
    (index) => `columns.${index}.name`,
    'clickhouse',
    'column'
  );
  const engine = (design.engine ?? 'MergeTree').trim();
  if (!ENGINE_NAME.test(engine)) {
    problems.push({ path: 'engine', message: 'Enter an engine name, such as MergeTree.' });
  }
  const parameters = (design.engineParameters ?? '').trim();
  const needs = PARAMETER_ENGINES[engine];
  if (needs !== undefined && parameters === '') {
    problems.push({ path: 'engineParameters', message: needs, required: true });
  }
  checkFragment(problems, 'engineParameters', parameters, 'clickhouse');
  const keyless = isKeylessEngine(engine);
  const clauses = ['orderBy', 'partitionBy', 'primaryKey', 'ttl', 'settings'] as const;
  for (const clause of clauses) {
    if (!keyless || clause === 'settings')
      checkFragment(problems, clause, design[clause], 'clickhouse');
  }
  const lines = design.columns.map((column, index) =>
    columnText(problems, column, `columns.${index}`)
  );
  const tableComment =
    (design.comment ?? '') !== '' ? literal(problems, 'comment', design.comment ?? '') : null;
  if (problems.length > 0) return { ok: false, problems };
  const text = [
    `CREATE TABLE ${design.ifNotExists ? 'IF NOT EXISTS ' : ''}${qualified(target.database, design.name)}`,
    '(',
    lines.map((line) => `  ${line}`).join(',\n'),
    ')',
    `ENGINE = ${engine}${parameters !== '' ? `(${parameters})` : ''}`
  ];
  const value = (clause: (typeof clauses)[number]) => (design[clause] ?? '').trim();
  // A key of two or more expressions, such as `id, ts`, takes brackets: `ORDER BY id, ts` does not
  // parse, and `system.tables.sorting_key` holds the text with no brackets.
  const key = (clause: 'orderBy' | 'partitionBy' | 'primaryKey') =>
    hasTopLevelComma(value(clause), 'clickhouse') ? `(${value(clause)})` : value(clause);
  if (!keyless) {
    // A MergeTree table needs a sorting key: an empty one is `tuple()`, which sorts nothing.
    text.push(`ORDER BY ${value('orderBy') !== '' ? key('orderBy') : 'tuple()'}`);
    if (value('partitionBy') !== '') text.push(`PARTITION BY ${key('partitionBy')}`);
    if (value('primaryKey') !== '') text.push(`PRIMARY KEY ${key('primaryKey')}`);
    if (value('ttl') !== '') text.push(`TTL ${value('ttl')}`);
  }
  if (value('settings') !== '') text.push(`SETTINGS ${value('settings')}`);
  if (tableComment !== null) text.push(`COMMENT ${tableComment}`);
  return { ok: true, text: text.join('\n'), command: 'CREATE TABLE' };
}

function addColumn(design: AddColumnDesign, target: Ch): DesignResult {
  const problems: FieldProblem[] = [];
  checkDatabase(problems, target.database);
  columnProblems(problems, design.column, 'column');
  const position = design.position ?? { kind: 'last' };
  if (position.kind === 'after' && position.column === '') {
    problems.push({ path: 'position', message: 'Choose the column to add it after.' });
  }
  const column = columnText(problems, design.column, 'column');
  if (problems.length > 0) return { ok: false, problems };
  const where =
    position.kind === 'first'
      ? ' FIRST'
      : position.kind === 'after'
        ? ` AFTER ${quoteClickhouseIdentifier(position.column)}`
        : '';
  return {
    ok: true,
    text: `ALTER TABLE ${qualified(target.database, design.target.table)}\n  ADD COLUMN ${column}${where}`,
    command: 'ALTER TABLE'
  };
}

function createIndex(design: CreateIndexDesign, target: Ch): DesignResult {
  const problems: FieldProblem[] = [];
  checkDatabase(problems, target.database);
  checkName(problems, 'name', design.name, 'clickhouse');
  if (design.keys.length === 0)
    problems.push({ path: 'keys', message: 'Add an expression.', required: true });
  if (design.keys.length > DESIGN_MAX_KEYS) {
    problems.push({
      path: 'keys',
      message: `An index can have at most ${DESIGN_MAX_KEYS} keys here.`
    });
  }
  design.keys.forEach((key, index) => {
    const path = `keys.${index}.value`;
    if (key.value.trim() === '')
      problems.push({ path, message: 'Enter a column or an expression.', required: true });
    else if (key.kind === 'expression') checkFragment(problems, path, key.value, 'clickhouse');
  });
  if (design.unique) problems.push({ path: 'unique', message: 'A skip index is never unique.' });
  if (design.where.trim() !== '') {
    problems.push({ path: 'where', message: 'A skip index has no condition.' });
  }
  const type = (design.skipType ?? 'minmax').trim();
  if (!SKIP_TYPE_NAME.test(type)) problems.push({ path: 'skipType', message: 'Choose a type.' });
  const parameters = (design.skipTypeParameters ?? '').trim();
  checkFragment(problems, 'skipTypeParameters', parameters, 'clickhouse');
  const granularity = design.granularity ?? 1;
  if (!Number.isInteger(granularity) || granularity < 1 || granularity > SKIP_GRANULARITY_MAX) {
    problems.push({
      path: 'granularity',
      message: `Enter a whole number from 1 to ${SKIP_GRANULARITY_MAX}.`
    });
  }
  if (problems.length > 0) return { ok: false, problems };
  const keys = design.keys.map((key) =>
    key.kind === 'column' ? quoteClickhouseIdentifier(key.value) : key.value.trim()
  );
  const expression =
    keys.length === 1 && design.keys[0]?.kind === 'column' ? keys[0] : `(${keys.join(', ')})`;
  return {
    ok: true,
    text: `ALTER TABLE ${qualified(target.database, design.target.table)}\n  ADD INDEX ${quoteClickhouseIdentifier(design.name)} ${expression} TYPE ${type}${parameters !== '' ? `(${parameters})` : ''} GRANULARITY ${granularity}`,
    command: 'ALTER TABLE'
  };
}

function materializeIndex(design: MaterializeIndexDesign, target: Ch): DesignResult {
  const problems: FieldProblem[] = [];
  checkDatabase(problems, target.database);
  checkName(problems, 'name', design.name, 'clickhouse');
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    text: `ALTER TABLE ${qualified(target.database, design.target.table)}\n  MATERIALIZE INDEX ${quoteClickhouseIdentifier(design.name)}`,
    command: 'ALTER TABLE MATERIALIZE INDEX'
  };
}

function maintenance(design: MaintenanceDesign, target: Ch): DesignResult {
  const problems: FieldProblem[] = [];
  checkDatabase(problems, target.database);
  if (design.action !== 'optimize') {
    const verb = design.action === 'vacuum' ? 'Vacuum' : 'Analyze';
    problems.push({ path: 'action', message: `${verb} is not a ClickHouse table action.` });
  }
  if (problems.length > 0) return { ok: false, problems };
  const words = [
    `OPTIMIZE TABLE ${qualified(target.database, design.target.table)}`,
    ...(design.final ? ['FINAL'] : []),
    ...(design.deduplicate ? ['DEDUPLICATE'] : [])
  ];
  return { ok: true, text: words.join(' '), command: 'OPTIMIZE TABLE' };
}

/** The ClickHouse statement of a design, or its problems. */
export function clickhouseDesignStatement(design: TableDesign): DesignResult {
  const target = design.target.providerId === 'clickhouse' ? design.target : null;
  if (target === null) {
    return {
      ok: false,
      problems: [{ path: 'target', message: 'This design is not ClickHouse’s.' }]
    };
  }
  switch (design.action) {
    case 'create-table':
      return createTable(design, target);
    case 'add-column':
      return addColumn(design, target);
    case 'create-index':
      return createIndex(design, target);
    case 'materialize-index':
      return materializeIndex(design, target);
    default:
      return maintenance(design, target);
  }
}
