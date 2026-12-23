/**
 * The map of a ClickHouse database. Pure.
 *
 * ClickHouse has no foreign keys, so the map has no declared lines: its lines are Likely lines
 * from the column names, which a Scan checks. A node is a table, a view or a materialized view,
 * keyed by its name, because a map holds one database. A column's name names a table by MongoDB's
 * rules (`nameMatching.ts`: `user_id` names `users`), and the line ends at that table's first
 * primary-key column, or at the primary-key column the name's key word names. ClickHouse has no
 * unique key, so no line is a declared one, and with no value checked an exact or own-table name
 * between columns of one family is Likely; a Scan adds the values.
 */
import type {
  DatabaseMapCollection,
  DatabaseMapFinding,
  DatabaseMapRelationship,
  NameMatch,
  RelationshipEvidence,
  ScanGap
} from '@shared/databaseMap/databaseMap';
import { scoreRelationship } from '@shared/databaseMap/databaseMapScoring';
import {
  quoteClickhouseIdentifier,
  unquoteClickhouseIdentifier
} from '@shared/providers/clickhouse/clickhouseQuote';
import { nameCandidates } from '../nameMatching';
import type { SqlMapParts } from './sqlMapProvider';

export interface ClickhouseMapTable {
  name: string;
  kind: 'table' | 'view' | 'materialized-view';
  /** The primary key's leading columns, in order (`primaryKeyColumns`). */
  primaryKey: string[];
  /** A MergeTree table whose sorting key is empty (`ORDER BY tuple()`). */
  unsortedMergeTree?: boolean;
}

interface ClickhouseSkipIndex {
  table: string;
  name: string;
  /** The index's expression as the server writes it. */
  expr: string;
}

export interface ClickhouseMapColumn {
  table: string;
  name: string;
  /** The server's type text: `Nullable(UInt64)`, `LowCardinality(String)`. */
  type: string;
  inPrimaryKey: boolean;
}

export interface ClickhouseMapCatalog {
  tables: ClickhouseMapTable[];
  columns: ClickhouseMapColumn[];
  /** Null when the login may not read `system.data_skipping_indices`. */
  skipIndexes: ClickhouseSkipIndex[] | null;
  capped: ('tables' | 'columns' | 'skipIndexes')[];
}

const CAP_TEXT: Record<ClickhouseMapCatalog['capped'][number], string> = {
  tables: 'The map shows the first 2,000 tables.',
  columns: 'The map read the first 50,000 columns, so some tables show no columns.',
  skipIndexes:
    'The map read the first 2,000 skip indexes, so it did not check the others against the keys.'
};

/** A type with `Nullable(...)` and `LowCardinality(...)` taken off. */
function innerType(type: string): string {
  let inner = type.trim();
  for (;;) {
    const match = /^(?:Nullable|LowCardinality)\((.*)\)$/s.exec(inner);
    if (!match) return inner;
    inner = (match[1] as string).trim();
  }
}

/**
 * The family of a type whose values can be a key, or null: integers of every width compare with
 * each other, String and FixedString as text, UUID, dates and times each their own. A float, a
 * decimal, an enum, an array, a map, a tuple and JSON are no key.
 */
export function clickhouseTypeFamily(type: string): string | null {
  const name = /^[A-Za-z0-9_]+/.exec(innerType(type))?.[0] ?? '';
  if (/^U?Int(8|16|32|64|128|256)$/.test(name)) return 'integer';
  if (name === 'String' || name === 'FixedString') return 'text';
  if (name === 'UUID') return 'uuid';
  if (name === 'Date' || name === 'Date32') return 'date';
  if (name === 'DateTime' || name === 'DateTime64') return 'datetime';
  if (name === 'IPv4' || name === 'IPv6') return name;
  return null;
}

/** Two columns compare with `=` when they have one key family; else a check compares text. */
export function clickhouseComparesNatively(source: string, target: string): boolean {
  const family = clickhouseTypeFamily(source);
  return family !== null && family === clickhouseTypeFamily(target);
}

/** The map of one database's catalog; `database` is each node's schema. */
export function buildClickhouseMap(catalog: ClickhouseMapCatalog, database: string): SqlMapParts {
  const columnsOf = groupColumns(catalog);
  const collections: DatabaseMapCollection[] = catalog.tables.map((table) => ({
    name: table.name,
    // ClickHouse's level above an object is its database.
    relation: { schema: database, name: table.name },
    kind: table.kind,
    status: 'done',
    fields: (columnsOf.get(table.name) ?? []).map((column) => ({
      path: column.name,
      depth: 0,
      type: column.type,
      optional: column.type.startsWith('Nullable(')
    }))
  }));
  const gaps: ScanGap[] = catalog.capped.map((list) => ({
    kind: 'fields',
    message: CAP_TEXT[list]
  }));
  if (catalog.skipIndexes === null) {
    gaps.push({
      kind: 'unauthorized',
      command: 'system.data_skipping_indices',
      message: 'This login cannot read the skip indexes, so the map does not check them.'
    });
  }
  return { collections, relationships: [], findings: findingsOf(catalog, database), gaps };
}

/** The checks: an unsorted MergeTree, a skip index on the key. */
function findingsOf(catalog: ClickhouseMapCatalog, database: string): DatabaseMapFinding[] {
  const findings: DatabaseMapFinding[] = [];
  for (const table of catalog.tables) {
    if (!table.unsortedMergeTree) continue;
    findings.push({
      id: `no-sorting-key:${table.name}`,
      kind: 'no-sorting-key',
      collection: table.name,
      hidden: false
    });
  }
  const tables = new Map(catalog.tables.map((table) => [table.name, table]));
  for (const index of catalog.skipIndexes ?? []) {
    const lead = tables.get(index.table)?.primaryKey[0];
    // The expression is the key's first column, plain or in backticks.
    const column = unquoteClickhouseIdentifier(index.expr);
    if (lead === undefined || column === null || column !== lead) continue;
    findings.push({
      id: `skip-index-on-key:${index.table}:${index.name}`,
      kind: 'skip-index-on-key',
      collection: index.table,
      hidden: false,
      index: index.name,
      column,
      sql: `ALTER TABLE ${quoteClickhouseIdentifier(database)}.${quoteClickhouseIdentifier(index.table)} DROP INDEX ${quoteClickhouseIdentifier(index.name)};`
    });
  }
  return findings;
}

function groupColumns(catalog: ClickhouseMapCatalog): Map<string, ClickhouseMapColumn[]> {
  const out = new Map<string, ClickhouseMapColumn[]>();
  for (const column of catalog.columns) {
    out.set(column.table, [...(out.get(column.table) ?? []), column]);
  }
  return out;
}

const SOURCE_KINDS = new Set<ClickhouseMapTable['kind']>(['table', 'materialized-view']);

/** The id of an inferred line, as PostgreSQL's (`likelyId`). */
const likelyId = (source: string, column: string, target: string, targetColumn: string) =>
  `likely:${source}:${column}:${target}:${targetColumn}`;

/**
 * The inferred lines of a catalog, each with its evidence, score and tier, `verdict: null` and the
 * origin `scan`. A line with no tier, or between columns of no key family, is left out.
 */
export function clickhouseLikelyLines(
  catalog: ClickhouseMapCatalog,
  readAt: string
): DatabaseMapRelationship[] {
  const columnsOf = groupColumns(catalog);
  const tables = new Map(catalog.tables.map((table) => [table.name, table]));
  const names = [...tables.keys()];
  const out: DatabaseMapRelationship[] = [];
  for (const table of catalog.tables) {
    if (!SOURCE_KINDS.has(table.kind)) continue;
    for (const column of columnsOf.get(table.name) ?? []) {
      if (clickhouseTypeFamily(column.type) === null) continue;
      for (const candidate of nameCandidates(table.name, column.name, names)) {
        const target = tables.get(candidate.collection);
        if (!target) continue;
        const line = lineTo(table, column, target, columnsOf, candidate, readAt);
        if (line) out.push(line);
      }
    }
  }
  return out;
}

function lineTo(
  source: ClickhouseMapTable,
  column: ClickhouseMapColumn,
  target: ClickhouseMapTable,
  columnsOf: Map<string, ClickhouseMapColumn[]>,
  candidate: { match: NameMatch; targetPath: string },
  readAt: string
): DatabaseMapRelationship | null {
  // An id suffix ends at the first key column; a key word at the key column of that name.
  const endName =
    candidate.targetPath === '_id'
      ? target.primaryKey[0]
      : target.primaryKey.find((name) => name === candidate.targetPath);
  const end = (columnsOf.get(target.name) ?? []).find((c) => c.name === endName);
  if (!end || (target.name === source.name && end.name === column.name)) return null;
  const family = clickhouseTypeFamily(end.type);
  if (family === null) return null;
  const evidence: RelationshipEvidence = {
    valuesUnknown: 'not-checked',
    rivals: [],
    rivalsChecked: 0,
    nameMatch: candidate.match,
    sourceTypes: { [column.type]: 1 },
    targetType: end.type,
    queryUses: 0,
    querySources: [],
    dbRef: false,
    sourceIndexed: column.inPrimaryKey,
    // A key leads the sort order but holds a value more than once, so no line is Verified
    // and a column named `_id` is a plain column: only a person's Confirm makes a link.
    targetUnique: false,
    noUniqueKey: true,
    presence: { documents: 0, sampled: 0 }
  };
  const { score, tier } = scoreRelationship({
    evidence,
    targetPath: end.name,
    valueType: column.type,
    declaredTypesMatch: clickhouseTypeFamily(column.type) === family
  });
  if (!tier) return null;
  return {
    id: likelyId(source.name, column.name, target.name, end.name),
    source: { collection: source.name, path: column.name, columns: [column.name] },
    target: { collection: target.name, path: end.name, columns: [end.name] },
    tier,
    score,
    evidence,
    verdict: null,
    origin: 'scan',
    updatedAt: readAt
  };
}
