/**
 * The host reads of a SQLite file's Database Map: the catalog in one read,
 * a row a link follows, and one line's check for a Scan.
 *
 * - `readMap` sends one statement over `pragma_table_list` joined with `pragma_table_xinfo`,
 *   `pragma_foreign_key_list` and `pragma_index_list`, each row tagged by its kind. A view over a
 *   dropped table makes `pragma_table_xinfo` fail the whole statement, so the read then runs again
 *   with the tables' columns only and reads each view alone; a view that fails has no columns.
 * - `readRow` binds each key value as text. A column with an affinity converts the text, so `'42'`
 *   finds the integer 42; a column with no affinity also matches an integer by its text. A BLOB
 *   key is never followed: a link takes text values only.
 * - `checkLine` reads at most `rows` source rows and `values` distinct values in one statement, and
 *   looks each up in the target column, natively or both as text (`sqliteComparesNatively`).
 *
 * Each read has the profile's time limit: past it, or at a Stop, the host is killed, which stops
 * the statement. No user text is in a statement; the limits are integers.
 */
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import type {
  LineCheck,
  LineCheckCounts,
  MapRelation,
  RowCell,
  RowColumn
} from '../../../databaseMap/sql/postgresqlMapRow';
import type {
  SqliteMapCatalog,
  SqliteMapColumn,
  SqliteMapForeignKey,
  SqliteMapIndex,
  SqliteMapTable
} from '../../../databaseMap/sql/sqliteMap';
import { sqliteAffinityOf } from '../../../databaseMap/sql/sqliteMap';
import { ReadTimeLimitError, readSignal } from '../../sql/transfer/sqlTableReader';
import type { SqliteLease, SqliteTarget } from '../host/sqliteContexts';
import { SqliteHostFailure } from '../host/sqliteHostProcess';
import type { SqliteQueryAnswer } from '../host/sqliteHostProtocol';
import type { SqliteCell } from '../host/sqliteValues';

/** The catalog rows one map read takes at most. */
const SQLITE_MAP_ROWS = 100_000;

/** The main file's own objects, with no `sqlite_` table. */
const OWN = `l.schema = 'main' AND l.name NOT LIKE 'sqlite!_%' ESCAPE '!'`;

/**
 * The catalog of the main file, one row a fact. `r` is the kind: 0 a table, view or virtual
 * table; 1 a foreign key's column pair; 2 a column; 3 an index's key column.
 */
function sqliteMapSql(viewColumns: boolean): string {
  return `SELECT 0 AS r, l.name AS t, 0 AS n, l.type AS a, l.wr AS b, l.strict AS c, NULL AS d, NULL AS e
  FROM pragma_table_list AS l WHERE ${OWN} AND l.type IN ('table', 'view', 'virtual')
UNION ALL
SELECT 1, l.name, f.id, f.seq, f."table", f."from", f."to", NULL
  FROM pragma_table_list AS l, pragma_foreign_key_list(l.name, 'main') AS f
  WHERE ${OWN} AND l.type = 'table'
UNION ALL
SELECT 2, l.name, x.cid, x.name, x.type, x."notnull", x.pk, x.hidden
  FROM pragma_table_list AS l, pragma_table_xinfo(l.name, 'main') AS x
  WHERE ${OWN} AND l.type IN (${viewColumns ? "'table', 'view'" : "'table'"}) AND x.hidden IN (0, 2, 3)
UNION ALL
SELECT 3, l.name, ix.seqno, il.name, il."unique", il.partial, ix.name, il.origin
  FROM pragma_table_list AS l, pragma_index_list(l.name, 'main') AS il,
    pragma_index_xinfo(il.name, 'main') AS ix
  WHERE ${OWN} AND l.type = 'table' AND ix.key = 1
ORDER BY r, t, n`;
}

/** One view's columns, for the read that cannot take views in one statement. */
const VIEW_COLUMNS_SQL = `SELECT 2, ?1, x.cid, x.name, x.type, x."notnull", x.pk, x.hidden
  FROM pragma_table_xinfo(?1, 'main') AS x WHERE x.hidden IN (0, 2, 3) ORDER BY x.cid`;

const textOf = (cell: SqliteCell | undefined): string | null =>
  !cell || cell.kind === 'null' || cell.kind === 'blob' ? null : cell.text;

const numberOf = (cell: SqliteCell | undefined): number => {
  const text = textOf(cell);
  return text === null ? 0 : Number(text);
};

/** The catalog of one statement's rows (and the views read alone). Pure. */
function parseSqliteMapCatalog(
  rows: readonly (readonly SqliteCell[])[],
  capped: boolean,
  unreadViews: string[] = []
): SqliteMapCatalog {
  const tables = new Map<string, SqliteMapTable>();
  const keys = new Map<string, SqliteMapForeignKey & { seq: number[] }>();
  const indexes = new Map<string, SqliteMapIndex & { seq: number[] }>();
  let virtualTables = 0;
  for (const row of rows) {
    const kind = numberOf(row[0]);
    const table = textOf(row[1]) ?? '';
    if (kind === 0) {
      const type = textOf(row[3]);
      if (type === 'virtual') {
        virtualTables += 1;
        continue;
      }
      tables.set(table, {
        name: table,
        kind: type === 'view' ? 'view' : 'table',
        strict: numberOf(row[5]) !== 0,
        columns: []
      });
    } else if (kind === 1) {
      const id = numberOf(row[2]);
      const name = `${table}\u0000${id}`;
      const key = keys.get(name) ?? {
        table,
        id,
        parent: textOf(row[4]) ?? '',
        from: [],
        to: [],
        seq: []
      };
      key.seq.push(numberOf(row[3]));
      key.from.push(textOf(row[5]) ?? '');
      key.to.push(textOf(row[6]));
      keys.set(name, key);
    } else if (kind === 2) {
      const column: SqliteMapColumn = {
        name: textOf(row[3]) ?? '',
        type: textOf(row[4]) ?? '',
        notNull: numberOf(row[5]) !== 0,
        pk: numberOf(row[6])
      };
      tables.get(table)?.columns.push(column);
    } else if (kind === 3) {
      const indexName = textOf(row[3]) ?? '';
      const name = `${table}\u0000${indexName}`;
      const index = indexes.get(name) ?? {
        table,
        name: indexName,
        unique: numberOf(row[4]) !== 0,
        partial: numberOf(row[5]) !== 0,
        columns: [],
        seq: []
      };
      index.seq.push(numberOf(row[2]));
      index.columns.push(textOf(row[6]));
      indexes.set(name, index);
    }
  }
  /** The parts in their order of `seq`. */
  const ordered = <T>(seq: number[], parts: T[]) =>
    seq
      .map((at, i) => ({ at, part: parts[i] as T }))
      .sort((a, b) => a.at - b.at)
      .map((p) => p.part);
  return {
    tables: [...tables.values()],
    foreignKeys: [...keys.values()].map(({ seq, ...key }) => ({
      ...key,
      from: ordered(seq, key.from),
      to: ordered(seq, key.to)
    })),
    indexes: [...indexes.values()].map(({ seq, ...index }) => ({
      ...index,
      columns: ordered(seq, index.columns)
    })),
    virtualTables,
    unreadViews,
    capped
  };
}

/** The statement of one line's check. `rows` and `values` are whole numbers. Pure. */
export function sqliteCheckSql(line: LineCheck, limits: { rows: number; values: number }): string {
  const source = `main.${quoteSqliteName(line.source.name)}`;
  const target = `main.${quoteSqliteName(line.target.name)}`;
  const column = quoteSqliteName(line.column);
  const targetColumn = quoteSqliteName(line.targetColumn);
  const on = line.sameFamily
    ? `t.${targetColumn} = d.v`
    : `CAST(t.${targetColumn} AS TEXT) = CAST(d.v AS TEXT)`;
  return `WITH r AS MATERIALIZED (SELECT s.${column} AS v FROM ${source} AS s LIMIT ${Math.max(0, Math.trunc(limits.rows))}),
d AS (SELECT DISTINCT v FROM r WHERE v IS NOT NULL LIMIT ${Math.max(0, Math.trunc(limits.values))})
SELECT (SELECT count(*) FROM r), (SELECT count(v) FROM r), (SELECT count(*) FROM d),
  (SELECT count(*) FROM d WHERE EXISTS (SELECT 1 FROM ${target} AS t WHERE ${on}))`;
}

/**
 * The statement of a row read by its key columns, `?1` for the first value. A column with no
 * affinity also matches a number by its text, so a text value finds the integer 7. Pure.
 */
export function sqliteRowSql(relation: MapRelation, columns: string[], types: string[]): string {
  const conditions = columns.map((name, i) => {
    const column = quoteSqliteName(name);
    const place = `?${i + 1}`;
    return sqliteAffinityOf(types[i] ?? '') === 'blob'
      ? `(${column} = ${place} OR (typeof(${column}) IN ('integer', 'real') AND CAST(${column} AS TEXT) = ${place}))`
      : `${column} = ${place}`;
  });
  return `SELECT * FROM main.${quoteSqliteName(relation.name)} WHERE ${conditions.join(' AND ')} LIMIT 1`;
}

/** A cell of a followed row, and its column's category from the cell's own class. */
function rowCellOf(
  cell: SqliteCell,
  declaredType: string | null
): { cell: RowCell; category: RowColumn['category'] } {
  switch (cell.kind) {
    case 'null':
      return { cell: null, category: 'text' };
    case 'integer':
      return { cell: cell.text, category: 'integer' };
    case 'real':
      return { cell: cell.text, category: 'float' };
    case 'blob':
      return {
        cell: { kind: 'bytes', hex: cell.hex, originalBytes: cell.bytes },
        category: 'binary'
      };
    case 'text':
      return {
        cell: cell.text,
        category: (declaredType ?? '').toUpperCase().includes('JSON') ? 'json' : 'text'
      };
  }
}

export interface SqliteMapReaderDeps {
  lease(target: SqliteTarget, signal?: AbortSignal): Promise<SqliteLease>;
  targetOf(connectionId: string): Promise<SqliteTarget>;
}

/** The map's three reads of a SQLite profile. */
export class SqliteMapReader {
  private readonly deps: SqliteMapReaderDeps;

  constructor(deps: SqliteMapReaderDeps) {
    this.deps = deps;
  }

  /** Runs `body` on a leased host within the profile's time limit; Stop and the limit kill it. */
  private async withHost<T>(
    connectionId: string,
    signal: AbortSignal | undefined,
    body: (
      query: (sql: string, params: string[], cap: number) => Promise<SqliteQueryAnswer>
    ) => Promise<T>
  ): Promise<T> {
    const target = await this.deps.targetOf(connectionId);
    const deadline = readSignal(
      signal ?? new AbortController().signal,
      Date.now() + target.config.queryTimeoutMs
    );
    try {
      const lease = await this.deps.lease(target, deadline.signal);
      const onStop = () => lease.release(true);
      lease.signal.addEventListener('abort', onStop, { once: true });
      try {
        return await body((sql, params, cap) =>
          lease.host.request<SqliteQueryAnswer>({ op: 'query', sql, params, cap })
        );
      } finally {
        lease.signal.removeEventListener('abort', onStop);
        lease.release();
      }
    } catch (error) {
      if (deadline.timedOut()) throw new ReadTimeLimitError();
      if (signal?.aborted) throw signal.reason ?? error;
      throw error;
    } finally {
      deadline.dispose();
    }
  }

  async readMap(
    connectionId: string,
    database: string,
    signal?: AbortSignal
  ): Promise<SqliteMapCatalog> {
    if (database !== 'main') throw new Error('A SQLite profile has one database: main.');
    return this.withHost(connectionId, signal, async (query) => {
      try {
        const answer = await query(sqliteMapSql(true), [], SQLITE_MAP_ROWS);
        return parseSqliteMapCatalog(answer.rows, answer.more);
      } catch (error) {
        // A view over a dropped table fails the one statement: read the views one at a time.
        if (!(error instanceof SqliteHostFailure) || error.code !== 'SQLITE_ERROR') throw error;
      }
      const answer = await query(sqliteMapSql(false), [], SQLITE_MAP_ROWS);
      const rows: SqliteCell[][] = [...answer.rows];
      const views = answer.rows
        .filter((row) => numberOf(row[0]) === 0 && textOf(row[3]) === 'view')
        .map((row) => textOf(row[1]) ?? '');
      const unread: string[] = [];
      for (const view of views) {
        try {
          rows.push(...(await query(VIEW_COLUMNS_SQL, [view], SQLITE_MAP_ROWS)).rows);
        } catch (error) {
          if (!(error instanceof SqliteHostFailure)) throw error;
          unread.push(view);
        }
      }
      return parseSqliteMapCatalog(rows, answer.more, unread);
    });
  }

  async readRow(
    connectionId: string,
    _database: string,
    read: { relation: MapRelation; columns: string[]; values: string[] },
    signal?: AbortSignal
  ): Promise<{ columns: RowColumn[]; row: RowCell[] | null }> {
    return this.withHost(connectionId, signal, async (query) => {
      const declared = await query(
        `SELECT name, type FROM pragma_table_xinfo(?1, 'main')`,
        [read.relation.name],
        10_000
      );
      const typeOf = new Map(
        declared.rows.map((row) => [(textOf(row[0]) ?? '').toLowerCase(), textOf(row[1]) ?? ''])
      );
      const types = read.columns.map((column) => {
        const type = typeOf.get(column.toLowerCase());
        if (type === undefined) {
          throw new Error(`The column ${column} is not in table ${read.relation.name}.`);
        }
        return type;
      });
      const answer = await query(sqliteRowSql(read.relation, read.columns, types), read.values, 1);
      const cells = answer.rows[0];
      if (!cells) {
        return {
          columns: answer.columns.map((column) => ({ name: column.name, category: 'text' })),
          row: null
        };
      }
      const parts = cells.map((cell, i) =>
        rowCellOf(cell, answer.columns[i]?.declaredType ?? null)
      );
      return {
        columns: answer.columns.map((column, i) => ({
          name: column.name,
          category: parts[i]?.category ?? 'text'
        })),
        row: parts.map((part) => part.cell)
      };
    });
  }

  async checkLine(
    connectionId: string,
    _database: string,
    check: LineCheck,
    limits: { rows: number; values: number },
    signal?: AbortSignal
  ): Promise<LineCheckCounts> {
    return this.withHost(connectionId, signal, async (query) => {
      const row = (await query(sqliteCheckSql(check, limits), [], 1)).rows[0] ?? [];
      return {
        sampled: numberOf(row[0]),
        present: numberOf(row[1]),
        tested: numberOf(row[2]),
        matched: numberOf(row[3])
      };
    });
  }
}
