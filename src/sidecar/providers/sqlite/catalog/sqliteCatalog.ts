/**
 * The SQLite catalog reads, run on a host process through `query`, so a slow or locked file never
 * holds the sidecar's thread. Tables and views come from `PRAGMA table_list` (SQLite 3.37+, which
 * tells virtual and shadow tables apart and reports `WITHOUT ROWID` and `STRICT`); shadow tables
 * and `sqlite_%` objects are left out. Indexes and triggers come from `sqlite_schema`; an automatic
 * index (`sqlite_autoindex_`, no DDL) shows only in its table's details. A describe binds the name
 * to the pragma functions (`pragma_table_xinfo(?)`), never splicing it into SQL.
 */
import type {
  SqliteCatalogObject,
  SqliteColumnDescription,
  SqliteColumnStorage,
  SqliteForeignKeyDescription,
  SqliteIndexDescription,
  SqliteObjectDescription
} from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import type { SqliteQueryAnswer } from '../host/sqliteHostProtocol';
import type { SqliteCell } from '../host/sqliteValues';

/** One read on a host: a statement with bound values, and its rows. */
export type SqliteRead = (
  sql: string,
  params?: (string | number | null)[]
) => Promise<SqliteQueryAnswer>;

/** The object a describe names is not in the file (dropped, or renamed by another program). */
export class SqliteObjectMissingError extends Error {
  readonly locator: SqliteLocator;
  constructor(locator: SqliteLocator) {
    super(`The ${locator.kind} ${locator.name} is not in the file.`);
    this.locator = locator;
    this.name = 'SqliteObjectMissingError';
  }
}

/** The rows of a catalog read: far more than any file's objects, so a read is never cut. */
const CATALOG_ROWS = 100_000;

const textOf = (cell: SqliteCell | undefined): string | null => {
  if (!cell || cell.kind === 'null') return null;
  if (cell.kind === 'blob') return cell.hex;
  return cell.text;
};
const numberOf = (cell: SqliteCell | undefined): number => Number(textOf(cell) ?? 0);

/** The rows of `sql` as records keyed by column name. */
async function rowsOf(
  read: SqliteRead,
  sql: string,
  params: (string | number | null)[] = []
): Promise<Array<Record<string, SqliteCell>>> {
  const answer = await read(sql, params);
  return answer.rows.map((row) =>
    Object.fromEntries(answer.columns.map((column, at) => [column.name, row[at] as SqliteCell]))
  );
}

const STORAGE: Record<number, SqliteColumnStorage> = {
  0: 'normal',
  1: 'hidden',
  2: 'generated-virtual',
  3: 'generated-stored'
};

/** The objects of the main file, sorted by kind and then by name. */
export async function readSqliteObjects(read: SqliteRead): Promise<SqliteCatalogObject[]> {
  const tables = await rowsOf(
    read,
    `SELECT name, type, ncol, wr, strict FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'view', 'virtual') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`
  );
  const shown = new Set(tables.map((row) => textOf(row['name'])));
  const others = await rowsOf(
    read,
    `SELECT type, name, tbl_name FROM sqlite_schema WHERE type IN ('index', 'trigger') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`
  );
  const objects: SqliteCatalogObject[] = [];
  for (const row of tables) {
    const name = textOf(row['name']) ?? '';
    const type = textOf(row['type']);
    if (type === 'view') {
      objects.push({
        locator: { version: 1, providerId: 'sqlite', kind: 'view', name },
        kind: 'view',
        name,
        metadata: { kind: 'view', columnCount: numberOf(row['ncol']) }
      });
      continue;
    }
    objects.push({
      locator: { version: 1, providerId: 'sqlite', kind: 'table', name },
      kind: 'table',
      name,
      metadata: {
        kind: 'table',
        tableType: type === 'virtual' ? 'virtual' : 'table',
        columnCount: numberOf(row['ncol']),
        withoutRowid: numberOf(row['wr']) === 1,
        strict: numberOf(row['strict']) === 1
      }
    });
  }
  for (const row of others) {
    const table = textOf(row['tbl_name']) ?? '';
    // An index or a trigger of a shadow table belongs to its virtual table's module.
    if (!shown.has(table)) continue;
    const kind = textOf(row['type']) === 'index' ? 'index' : 'trigger';
    const name = textOf(row['name']) ?? '';
    objects.push({
      locator: { version: 1, providerId: 'sqlite', kind, name },
      kind,
      name,
      metadata: { kind, table }
    });
  }
  return objects.sort((a, b) =>
    a.kind === b.kind ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.kind < b.kind ? -1 : 1
  );
}

/** A table's or a view's columns, from `pragma_table_xinfo`. */
async function columnsOf(read: SqliteRead, table: string): Promise<SqliteColumnDescription[]> {
  const rows = await rowsOf(
    read,
    'SELECT cid, name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?)',
    [table]
  );
  return rows.map((row, at) => ({
    name: textOf(row['name']) ?? '',
    type: textOf(row['type']) ?? '',
    position: at + 1,
    notNull: numberOf(row['notnull']) === 1,
    defaultExpression: textOf(row['dflt_value']),
    primaryKeyPosition: numberOf(row['pk']),
    storage: STORAGE[numberOf(row['hidden'])] ?? 'normal'
  }));
}

/** An index's key columns, from `pragma_index_xinfo`; an expression column has no name. */
async function indexColumnsOf(
  read: SqliteRead,
  index: string
): Promise<SqliteIndexDescription['columns']> {
  const rows = await rowsOf(
    read,
    'SELECT seqno, name, "desc", coll FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno',
    [index]
  );
  return rows.map((row) => ({
    name: textOf(row['name']),
    descending: numberOf(row['desc']) === 1,
    collation: textOf(row['coll']) ?? 'BINARY'
  }));
}

const ORIGIN: Record<string, SqliteIndexDescription['origin']> = {
  c: 'create',
  u: 'unique',
  pk: 'primary-key'
};

/** The details of one object of the main file; throws `SqliteObjectMissingError` when it is gone. */
export async function describeSqliteObject(
  read: SqliteRead,
  locator: SqliteLocator
): Promise<SqliteObjectDescription> {
  const [found] = await rowsOf(
    read,
    'SELECT tbl_name, sql FROM sqlite_schema WHERE type = ? AND name = ?',
    [locator.kind, locator.name]
  );
  if (!found) throw new SqliteObjectMissingError(locator);
  const table = textOf(found['tbl_name']) ?? locator.name;
  const base = {
    providerId: 'sqlite' as const,
    locator,
    kind: locator.kind,
    observedAt: Date.now(),
    sql: textOf(found['sql']),
    table
  };
  if (locator.kind === 'trigger') return { ...base, columns: [] };
  if (locator.kind === 'index') {
    const keys = await indexColumnsOf(read, locator.name);
    return {
      ...base,
      columns: keys.map((key, at) => ({
        name: key.name ?? '<expression>',
        type: '',
        position: at + 1,
        notNull: false,
        defaultExpression: null,
        primaryKeyPosition: 0,
        storage: 'normal' as const
      }))
    };
  }
  const columns = await columnsOf(read, locator.name);
  if (locator.kind === 'view') return { ...base, columns };

  const [listed] = await rowsOf(
    read,
    `SELECT type, wr, strict FROM pragma_table_list WHERE schema = 'main' AND name = ?`,
    [locator.name]
  );
  const indexRows = await rowsOf(
    read,
    'SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY name',
    [locator.name]
  );
  const indexes: SqliteIndexDescription[] = [];
  for (const row of indexRows) {
    const name = textOf(row['name']) ?? '';
    indexes.push({
      name,
      unique: numberOf(row['unique']) === 1,
      origin: ORIGIN[textOf(row['origin']) ?? 'c'] ?? 'create',
      partial: numberOf(row['partial']) === 1,
      columns: await indexColumnsOf(read, name)
    });
  }
  const keyRows = await rowsOf(
    read,
    'SELECT id, seq, "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY id, seq',
    [locator.name]
  );
  const foreignKeys = new Map<number, SqliteForeignKeyDescription>();
  for (const row of keyRows) {
    const id = numberOf(row['id']);
    const key = foreignKeys.get(id) ?? {
      id,
      table: textOf(row['table']) ?? '',
      from: [],
      to: [],
      onUpdate: textOf(row['on_update']) ?? 'NO ACTION',
      onDelete: textOf(row['on_delete']) ?? 'NO ACTION'
    };
    key.from.push(textOf(row['from']) ?? '');
    key.to.push(textOf(row['to']));
    foreignKeys.set(id, key);
  }
  const triggers = await rowsOf(
    read,
    `SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY name`,
    [locator.name]
  );
  return {
    ...base,
    columns,
    tableFacts: {
      tableType: textOf(listed?.['type']) === 'virtual' ? 'virtual' : 'table',
      withoutRowid: numberOf(listed?.['wr']) === 1,
      strict: numberOf(listed?.['strict']) === 1,
      primaryKey: columns
        .filter((column) => column.primaryKeyPosition > 0)
        .sort((a, b) => a.primaryKeyPosition - b.primaryKeyPosition)
        .map((column) => column.name),
      indexes,
      foreignKeys: [...foreignKeys.values()],
      triggers: triggers.map((row) => textOf(row['name']) ?? '')
    }
  };
}

/** A read on a lease's host, with the catalog's row limit. */
export function hostRead(host: {
  request<T>(body: {
    op: 'query';
    sql: string;
    params: (string | number | null)[];
    cap: number;
  }): Promise<T>;
}): SqliteRead {
  return (sql, params = []) =>
    host.request<SqliteQueryAnswer>({ op: 'query', sql, params, cap: CATALOG_ROWS });
}
