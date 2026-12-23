/**
 * Inspection of a store with no ledger, before anything changes it.
 *
 * It reads `sqlite_master` and the table and index pragmas of a connection that the caller opened
 * read-only, and compares them with the union of the v1 formats (`v1Formats.ts`). It compares
 * names without case, and column sets, declared types and primary-key positions, never CREATE
 * text or column order: a v1 upgrade appends its columns, so two stores of one format can differ
 * in both. It writes nothing.
 *
 * Kept, and recorded in the first stage's ledger row: unknown tables, unknown columns in a table
 * no pending stage rebuilds, unknown indexes on columns no pending stage drops, another NOT NULL
 * or default in a table no pending stage rebuilds, and foreign key violations. Every other
 * difference stops startup before the copy, so the v1 file stays as it is.
 *
 * A column that only v2 creates (the head schema has it in a v1 table, and no v1 format has)
 * also stops startup: a stage would add it again and fail after the copy and the earlier stages.
 * Such a file is a v2 store under the v1 name. A table that only v2 creates stops startup for the
 * same reason (stage 5's `mongodb_catalog_listings`, for one).
 */
import { Database } from 'bun:sqlite';
import { createTables } from './schemaSql';
import type { MigrationStage, StageDetails } from './stages/stage';
import { StoreStartupError } from './storeErrors';
import { V1_COLUMNS, V1_FORMAT_TAGS, V1_INDEXES, type V1Column } from './v1Formats';

const LAST_FORMAT = V1_FORMAT_TAGS.length - 1;
const key = (...parts: string[]) => parts.map((part) => part.toLowerCase()).join('.');
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

const knownColumns = new Map(V1_COLUMNS.map((column) => [key(column[0], column[1]), column]));
const knownTables = new Map<string, { first: number; last: number }>();
for (const [table, , , , , , first, last] of V1_COLUMNS) {
  const range = knownTables.get(key(table)) ?? { first, last };
  knownTables.set(key(table), {
    first: Math.min(range.first, first),
    last: Math.max(range.last, last)
  });
}
const knownIndexes = new Set(V1_INDEXES.map(([table, name]) => key(table, name)));

/**
 * What only v2 creates: the columns (`table.column`) of the head schema's v1 tables that no v1
 * format has, and the head tables that no v1 format has.
 */
let v2Only: { columns: Set<string>; tables: Set<string>; indexes: Set<string> } | null = null;
function v2OnlyNames(): { columns: Set<string>; tables: Set<string>; indexes: Set<string> } {
  if (v2Only) return v2Only;
  const head = new Database(':memory:');
  try {
    createTables(head);
    const columns = new Set<string>();
    for (const table of knownTables.keys()) {
      for (const column of head.query(`PRAGMA table_info(${quote(table)})`).all() as {
        name: string;
      }[]) {
        if (!knownColumns.has(key(table, column.name))) columns.add(key(table, column.name));
      }
    }
    const tables = new Set(
      (
        head
          .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
          .all() as { name: string }[]
      )
        .map((row) => key(row.name))
        .filter((table) => !knownTables.has(table))
    );
    // An index name a later stage creates: a v1 file that holds one would stop
    // at that stage's CREATE INDEX after the copy.
    const knownIndexNames = new Set(V1_INDEXES.map(([, name]) => key(name)));
    const indexes = new Set(
      (
        head
          .query("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
          .all() as { name: string }[]
      )
        .map((row) => key(row.name))
        .filter((name) => !knownIndexNames.has(name))
    );
    v2Only = { columns, tables, indexes };
    return v2Only;
  } finally {
    head.close();
  }
}

const inEveryFormat = (range: { first: number; last: number }) =>
  range.first === 0 && range.last === LAST_FORMAT;

/** The columns of each format, as `table.column`, for naming the format of a store. */
const formatColumns = V1_FORMAT_TAGS.map(
  (_, index) =>
    new Set(V1_COLUMNS.filter((c) => c[6] <= index && index <= c[7]).map((c) => key(c[0], c[1])))
);

export interface V1Inspection {
  /** `v1:<first tag of the format>` when the store's known columns equal one format, else `v1:unmatched`. */
  detectedFormat: string;
  /** What the store keeps that no v1 format has, and its foreign key violations; null when none. */
  details: StageDetails | null;
}

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function shapeConflict(message: string): StoreStartupError {
  return new StoreStartupError('STORE_SHAPE_CONFLICT', message);
}

/** True when a type, a primary-key position or another known shape fact differs. */
function sameShape(found: ColumnInfo, known: V1Column): { typeAndKey: boolean; rest: boolean } {
  return {
    typeAndKey: found.type.toUpperCase() === known[2].toUpperCase() && found.pk === known[5],
    rest: (found.notnull ? 1 : 0) === known[3] && found.dflt_value === known[4]
  };
}

/**
 * Inspects a store with no ledger. `pending` is the stage list this start will apply, because an
 * unknown column in a table a pending stage rebuilds would be lost, and an index on a column a
 * pending stage drops would make the drop fail.
 */
export function inspectV1Store(sqlite: Database, pending: readonly MigrationStage[]): V1Inspection {
  const objects = sqlite
    .query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
    .all() as { type: string; name: string; tbl_name: string; sql: string | null }[];

  const unknownObjects = objects.filter((o) => o.type === 'trigger' || o.type === 'view');
  if (unknownObjects.length > 0) {
    throw new StoreStartupError(
      'STORE_UNKNOWN_OBJECT',
      `The store holds ${unknownObjects.map((o) => `the ${o.type} ${o.name}`).join(', ')}, which ` +
        'no Monghoul release creates and an upgrade would break.'
    );
  }

  const tables = objects.filter((o) => o.type === 'table').map((o) => o.name);
  if (tables.some((name) => key(name) === 'migration_ledger')) {
    throw shapeConflict('The v1 store file holds a migration_ledger table, which only v2 writes.');
  }

  const rebuilt = new Set(pending.flatMap((stage) => stage.rebuilds(sqlite)).map((t) => key(t)));
  // The tables whose every pending rebuild carries an unknown column: such a column is
  // kept, as in a table no stage rebuilds. Another NOT NULL or default still stops.
  const losesUnknown = new Set(
    pending
      .flatMap((stage) => stage.rebuilds(sqlite).filter((table) => !stage.carries?.includes(table)))
      .map((t) => key(t))
  );
  const droppedColumns = new Set(
    pending.flatMap((stage) => stage.drops.columns).map((c) => key(c))
  );

  const present = new Set(tables.map((name) => key(name)));
  for (const [table, range] of knownTables) {
    if (inEveryFormat(range) && !present.has(table)) {
      throw shapeConflict(`The store has no ${table} table, which every v1 release creates.`);
    }
  }

  const keptTables: string[] = [];
  const keptColumns: string[] = [];
  const changedColumns: string[] = [];
  const storeColumns = new Set<string>();
  const onlyV2 = v2OnlyNames();
  for (const table of tables) {
    if (onlyV2.tables.has(key(table))) {
      throw shapeConflict(
        `The store holds the table ${table}, which only v2 creates, so the upgrade would fail ` +
          'after the earlier stages.'
      );
    }
    if (!knownTables.has(key(table))) {
      keptTables.push(table);
      continue;
    }
    const columns = sqlite.query(`PRAGMA table_info(${quote(table)})`).all() as ColumnInfo[];
    const names = new Set(columns.map((c) => key(table, c.name)));
    for (const [columnKey, column] of knownColumns) {
      if (
        columnKey.startsWith(`${key(table)}.`) &&
        inEveryFormat({ first: column[6], last: column[7] }) &&
        !names.has(columnKey)
      ) {
        throw shapeConflict(
          `The ${table} table has no ${column[1]} column, which every v1 release creates.`
        );
      }
    }
    for (const column of columns) {
      const known = knownColumns.get(key(table, column.name));
      if (!known && onlyV2.columns.has(key(table, column.name))) {
        throw shapeConflict(
          `The ${table} table holds the column ${column.name}, which only v2 creates, so the ` +
            'upgrade would fail after the earlier stages.'
        );
      }
      if (!known) {
        if (losesUnknown.has(key(table))) {
          throw shapeConflict(
            `The ${table} table holds the column ${column.name}, which no v1 release creates, and ` +
              'the upgrade rebuilds that table.'
          );
        }
        keptColumns.push(`${table}.${column.name}`);
        continue;
      }
      storeColumns.add(key(table, column.name));
      const shape = sameShape(column, known);
      if (!shape.typeAndKey) {
        throw shapeConflict(
          `The ${table}.${column.name} column has another type or key position than v1 creates.`
        );
      }
      if (!shape.rest) {
        if (rebuilt.has(key(table))) {
          throw shapeConflict(
            `The ${table}.${column.name} column has another NOT NULL or default than v1 creates, ` +
              'and the upgrade rebuilds that table.'
          );
        }
        changedColumns.push(`${table}.${column.name}`);
      }
    }
  }

  const keptIndexes: string[] = [];
  for (const index of objects.filter((o) => o.type === 'index')) {
    if (knownIndexes.has(key(index.tbl_name, index.name))) continue;
    if (onlyV2.indexes.has(key(index.name))) {
      throw shapeConflict(
        `The store holds the index ${index.name}, which only v2 creates, so the upgrade would ` +
          'fail after the earlier stages.'
      );
    }
    const indexColumns = (
      sqlite.query(`PRAGMA index_info(${quote(index.name)})`).all() as { name: string | null }[]
    ).map((c) => c.name ?? '');
    // A partial or an expression index names its columns only in its SQL, so the words of its
    // column list and WHERE clause count too: `DROP COLUMN` fails on either (measured). Any word
    // counts, so a string literal or a comment that holds a dropped column's name stops too,
    // which is the safe side. An index on a table a stage drops is kept and recorded, because
    // `DROP TABLE` drops it too.
    const sql = index.sql ?? '';
    const words = sql
      .slice(Math.max(sql.indexOf('('), 0))
      .toLowerCase()
      .split(/[^a-z0-9_]+/);
    const onDropped = [...indexColumns, ...words].some((column) =>
      droppedColumns.has(key(index.tbl_name, column))
    );
    if (onDropped) {
      throw shapeConflict(
        `The index ${index.name} covers ${index.tbl_name} data that the upgrade drops, so the drop ` +
          'would fail.'
      );
    }
    keptIndexes.push(index.name);
  }

  const violations: Record<string, number> = {};
  for (const row of sqlite.query('PRAGMA foreign_key_check').all() as { table: string }[]) {
    violations[row.table] = (violations[row.table] ?? 0) + 1;
  }

  const formatIndex = formatColumns.findIndex(
    (columns) =>
      columns.size === storeColumns.size && [...columns].every((c) => storeColumns.has(c))
  );
  const detectedFormat = formatIndex === -1 ? 'v1:unmatched' : `v1:${V1_FORMAT_TAGS[formatIndex]}`;

  const details: StageDetails = {};
  if (keptTables.length) details['keptTables'] = keptTables;
  if (keptColumns.length) details['keptColumns'] = keptColumns;
  if (keptIndexes.length) details['keptIndexes'] = keptIndexes;
  if (changedColumns.length) details['changedColumns'] = changedColumns;
  if (Object.keys(violations).length) details['foreignKeyViolations'] = violations;
  return { detectedFormat, details: Object.keys(details).length ? details : null };
}
