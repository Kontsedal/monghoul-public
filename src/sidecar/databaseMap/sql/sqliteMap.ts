/**
 * The map of a SQLite file. Pure. A node is a table or view of `main`, keyed by name. A declared
 * foreign key is a Verified line; Likely lines come from column names (`nameMatching.ts`) and end
 * at a one-column primary key or unique index, so a Scan can verify them. Columns compare by
 * affinity (`sqliteComparesNatively`), not declared text, and names match with ASCII case folded.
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
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import { nameCandidates } from '../nameMatching';
import { likelyId } from './postgresqlLikely';
import type { SqlMapParts } from './sqlMapProvider';

export interface SqliteMapColumn {
  name: string;
  /** The declared type as written; '' for none. */
  type: string;
  notNull: boolean;
  /** The column's place in the primary key, from 1; 0 for none. */
  pk: number;
}

export interface SqliteMapTable {
  name: string;
  kind: 'table' | 'view';
  strict: boolean;
  columns: SqliteMapColumn[];
}

export interface SqliteMapForeignKey {
  table: string;
  /** SQLite's number of the key in its table. */
  id: number;
  /** The parent table, as the key writes it. */
  parent: string;
  from: string[];
  /** The parent's columns; null where the key names the parent's primary key. */
  to: (string | null)[];
}

export interface SqliteMapIndex {
  table: string;
  name: string;
  unique: boolean;
  partial: boolean;
  /** The key columns in order; null for an expression. */
  columns: (string | null)[];
}

export interface SqliteMapCatalog {
  tables: SqliteMapTable[];
  foreignKeys: SqliteMapForeignKey[];
  indexes: SqliteMapIndex[];
  /** The virtual tables, which are no nodes. */
  virtualTables: number;
  /** The views whose columns SQLite could not read (a view over a dropped table). */
  unreadViews: string[];
  /** The read stopped at its row cap. */
  capped: boolean;
}

/** The type a field shows for a column with no declared type, or STRICT's ANY: no affinity. */
export const NO_TYPE = '(none)';

export type SqliteAffinity = 'integer' | 'text' | 'blob' | 'real' | 'numeric';

/**
 * A declared type's affinity by SQLite's five rules, the first that matches: INT, then CHAR, CLOB
 * or TEXT, then BLOB or no type, then REAL, FLOA or DOUB, else NUMERIC.
 */
export function sqliteAffinityOf(declared: string): SqliteAffinity {
  const type = declared.toUpperCase();
  if (type.includes('INT')) return 'integer';
  if (type.includes('CHAR') || type.includes('CLOB') || type.includes('TEXT')) return 'text';
  if (type === '' || type === NO_TYPE.toUpperCase() || type.includes('BLOB')) return 'blob';
  if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) return 'real';
  return 'numeric';
}

const NUMBER_AFFINITIES = new Set<SqliteAffinity>(['integer', 'real', 'numeric']);

/**
 * Two columns compare with `=` when their affinities are one family: numbers, text, or none. A
 * mixed pair compares as text, because SQLite's `=` converts a text to a number only beside a
 * number, and a text compare gives the same counts for any classes.
 */
export function sqliteComparesNatively(source: string, target: string): boolean {
  const a = sqliteAffinityOf(source);
  const b = sqliteAffinityOf(target);
  if (NUMBER_AFFINITIES.has(a) && NUMBER_AFFINITIES.has(b)) return true;
  return a === b && (a === 'text' || a === 'blob');
}

/** A name with ASCII case folded, as SQLite compares names. */
const folded = (name: string) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** The type a field shows: the declared type, or `(none)` for no affinity. */
function fieldType(table: SqliteMapTable, column: SqliteMapColumn): string {
  const type = column.type.trim();
  if (type === '' || (table.strict && type.toUpperCase() === 'ANY')) return NO_TYPE;
  return type;
}

/** The primary key's columns in order. */
const primaryKeyOf = (table: SqliteMapTable) =>
  table.columns
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name);

/** The one-column primary key of each table, which a Scan's score reads. */
export function sqlitePrimaryKeys(catalog: SqliteMapCatalog): Record<string, string> {
  const out: Record<string, string> = {};
  for (const table of catalog.tables) {
    const key = primaryKeyOf(table);
    if (key.length === 1) out[table.name] = key[0] as string;
  }
  return out;
}

/** The names of a catalog, folded: a table by its name, a column by its table and name. */
function namesOf(catalog: SqliteMapCatalog) {
  const tables = new Map(catalog.tables.map((table) => [folded(table.name), table]));
  const columnOf = (table: SqliteMapTable, name: string) =>
    table.columns.find((column) => folded(column.name) === folded(name));
  return { tables, columnOf };
}

/** Whether a plain index of the table, or its primary key, leads with the columns in any order. */
function indexLeads(catalog: SqliteMapCatalog, table: SqliteMapTable, columns: string[]): boolean {
  const leads = (keys: (string | null)[]) =>
    keys.length >= columns.length &&
    columns.every((column) =>
      keys.slice(0, columns.length).some((key) => key !== null && folded(key) === folded(column))
    );
  if (leads(primaryKeyOf(table))) return true;
  return catalog.indexes.some(
    (index) =>
      folded(index.table) === folded(table.name) &&
      !index.partial &&
      !index.columns.includes(null) &&
      leads(index.columns)
  );
}

/** The map of a catalog read at `readAt` (ISO). */
export function buildSqliteMap(catalog: SqliteMapCatalog, readAt: string): SqlMapParts {
  const { tables, columnOf } = namesOf(catalog);
  const collections: DatabaseMapCollection[] = catalog.tables.map((table) => ({
    name: table.name,
    relation: { schema: 'main', name: table.name },
    kind: table.kind,
    status: 'done',
    fields: table.columns.map((column) => ({
      path: column.name,
      depth: 0,
      type: fieldType(table, column),
      optional: !column.notNull && column.pk === 0
    }))
  }));
  const gaps: ScanGap[] = [];
  if (catalog.capped) {
    gaps.push({
      kind: 'fields',
      message:
        'The map read the first 100,000 catalog rows, so some columns or indexes are missing.'
    });
  }
  if (catalog.virtualTables > 0) {
    gaps.push({
      kind: 'fields',
      message: `${catalog.virtualTables.toLocaleString('en-US')} virtual ${catalog.virtualTables === 1 ? 'table is' : 'tables are'} not on the map.`
    });
  }
  for (const view of catalog.unreadViews) {
    gaps.push({
      collection: view,
      kind: 'error',
      message: `SQLite could not read the columns of view ${view}.`
    });
  }
  const relationships: DatabaseMapRelationship[] = [];
  const findings: DatabaseMapFinding[] = [];
  const ids = new Set<string>();
  for (const key of catalog.foreignKeys) {
    const source = tables.get(folded(key.table));
    const target = tables.get(folded(key.parent));
    if (!source) continue;
    if (!target) {
      gaps.push({
        collection: source.name,
        kind: 'error',
        message: `A foreign key of ${source.name} names ${key.parent}, which the file does not have.`
      });
      continue;
    }
    const from = key.from.map((name) => columnOf(source, name)?.name ?? name);
    // A key that names no column ends at the parent's primary key.
    const to = key.to.includes(null)
      ? primaryKeyOf(target)
      : key.to.map((name) => columnOf(target, name as string)?.name ?? (name as string));
    // SQLite takes a key to a view or to a column the parent lacks, and fails only at a write
    // ("foreign key mismatch"): no line, a gap.
    const unmatched =
      target.kind === 'view' ||
      (!key.to.includes(null) && key.to.some((name) => !columnOf(target, name as string)));
    if (unmatched) {
      gaps.push({
        collection: source.name,
        kind: 'error',
        message: `A foreign key of ${source.name} names ${target.name}${target.kind === 'view' ? ', a view' : ' columns it does not have'}, so SQLite refuses a write that checks it.`
      });
      continue;
    }
    if (from.length === 0 || to.length !== from.length) {
      gaps.push({
        collection: source.name,
        kind: 'error',
        message: `A foreign key of ${source.name} names ${target.name}, whose primary key does not match it.`
      });
      continue;
    }
    // A key has no name in SQLite: its columns and its parent name it.
    const name = `${from.join(', ')} → ${target.name}`;
    let id = `catalog:${source.name}:${name}`;
    if (ids.has(id)) id = `${id} #${key.id}`;
    ids.add(id);
    relationships.push({
      id,
      source: { collection: source.name, path: from[0] as string, columns: from },
      target: { collection: target.name, path: to[0] as string, columns: to },
      tier: 'verified',
      score: 100,
      evidence: null,
      verdict: null,
      origin: 'catalog',
      updatedAt: readAt
    });
    if (!indexLeads(catalog, source, from)) {
      // A name no index of the file has.
      const taken = new Set(catalog.indexes.map((index) => folded(index.name)));
      const base = `idx_${source.name}_${from.join('_')}`;
      let indexName = base;
      for (let n = 2; taken.has(folded(indexName)); n++) indexName = `${base}_${n}`;
      findings.push({
        id: `foreign-key-no-index:${source.name}:${name}`,
        kind: 'foreign-key-no-index',
        collection: source.name,
        path: from[0] as string,
        hidden: false,
        relationshipId: id,
        target: target.name,
        columns: from,
        sql: `CREATE INDEX main.${quoteSqliteName(indexName)} ON ${quoteSqliteName(source.name)} (${from
          .map(quoteSqliteName)
          .join(', ')});`
      });
    }
  }
  return { collections, relationships, findings, gaps };
}

/** The end a line can take in a table: its one-column primary key, or a unique column. */
interface KeyEnd {
  column: SqliteMapColumn;
  primary: boolean;
}

function keyEndsOf(catalog: SqliteMapCatalog, table: SqliteMapTable): KeyEnd[] {
  const ends: KeyEnd[] = [];
  const key = primaryKeyOf(table);
  const { columnOf } = namesOf(catalog);
  if (key.length === 1) {
    const column = columnOf(table, key[0] as string);
    if (column) ends.push({ column, primary: true });
  }
  for (const index of catalog.indexes) {
    if (folded(index.table) !== folded(table.name) || !index.unique || index.partial) continue;
    if (index.columns.length !== 1 || index.columns[0] === null) continue;
    const column = columnOf(table, index.columns[0] as string);
    if (column && !ends.some((end) => end.column === column)) ends.push({ column, primary: false });
  }
  return ends;
}

/**
 * The inferred lines of a catalog, each with its evidence, score and tier, `verdict: null` and the
 * origin `scan`. A view is no source and no end; a column a declared key holds makes no line.
 */
export function sqliteLikelyLines(
  catalog: SqliteMapCatalog,
  readAt: string
): DatabaseMapRelationship[] {
  const { tables } = namesOf(catalog);
  const declared = new Set(
    catalog.foreignKeys.flatMap((key) =>
      key.from.map((column) => `${folded(key.table)}\u0000${folded(column)}`)
    )
  );
  const names = catalog.tables.filter((table) => table.kind === 'table').map((t) => t.name);
  const out: DatabaseMapRelationship[] = [];
  for (const table of catalog.tables) {
    if (table.kind !== 'table') continue;
    for (const column of table.columns) {
      if (declared.has(`${folded(table.name)}\u0000${folded(column.name)}`)) continue;
      for (const candidate of nameCandidates(table.name, column.name, names)) {
        const target = tables.get(folded(candidate.collection));
        if (target?.kind !== 'table') continue;
        const line = lineTo(catalog, table, column, target, candidate, readAt);
        if (line) out.push(line);
      }
    }
  }
  return out;
}

function lineTo(
  catalog: SqliteMapCatalog,
  source: SqliteMapTable,
  column: SqliteMapColumn,
  target: SqliteMapTable,
  candidate: { match: NameMatch; targetPath: string },
  readAt: string
): DatabaseMapRelationship | null {
  const ends = keyEndsOf(catalog, target);
  // An id suffix ends at the primary key; a key word at the unique column of that name.
  const end =
    candidate.targetPath === '_id'
      ? ends.find((e) => e.primary)
      : ends.find((e) => folded(e.column.name) === folded(candidate.targetPath));
  if (!end || (target === source && end.column === column)) return null;
  const sourceType = fieldType(source, column);
  const targetType = fieldType(target, end.column);
  const evidence: RelationshipEvidence = {
    valuesUnknown: 'not-checked',
    rivals: [],
    rivalsChecked: 0,
    nameMatch: candidate.match,
    sourceTypes: { [sourceType]: 1 },
    targetType,
    queryUses: 0,
    querySources: [],
    dbRef: false,
    sourceIndexed: indexLeads(catalog, source, [column.name]),
    targetUnique: true,
    presence: { documents: 0, sampled: 0 }
  };
  const { score, tier } = scoreRelationship({
    evidence,
    // A primary key is what MongoDB's `_id` is to a reference.
    targetPath: end.primary ? '_id' : end.column.name,
    valueType: sourceType,
    declaredTypesMatch: sqliteAffinityOf(sourceType) === sqliteAffinityOf(targetType)
  });
  if (!tier) return null;
  return {
    id: likelyId(source.name, column.name, target.name, end.column.name),
    source: { collection: source.name, path: column.name, columns: [column.name] },
    target: { collection: target.name, path: end.column.name, columns: [end.column.name] },
    tier,
    score,
    evidence,
    verdict: null,
    origin: 'scan',
    updatedAt: readAt
  };
}
