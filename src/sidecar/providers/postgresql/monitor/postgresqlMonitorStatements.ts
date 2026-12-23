/**
 * The Statements mode of the PostgreSQL Cluster Monitor. It reads the extension's function in its
 * own schema, after the probe found it ready, at most 200 statements in the user's order. Nothing
 * here creates or resets the extension.
 *
 * The counters come from `pg_stat_statements(false)`, which reads no text;
 * `pg_stat_statements(true)` reads the server's whole text file, so it runs only for statements not
 * seen yet, and each text is kept for the profile revision (`StatementTexts`). The text is shown,
 * never logged or sent.
 *
 * An entry is the query id, database, role and `toplevel` (absent before 1.9, where every entry is
 * top level). Column names follow the extension's version, not the server's: 1.8 named
 * `*_exec_time`, and 1.11 renamed the block times to `shared_blk_*_time`.
 *
 * The monitor marks its own statements (`MONITOR_STATEMENT_MARK`) and the list hides entries whose
 * kept text has the mark. A heuristic: pg_stat_statements keeps one entry per structure with the
 * first text it saw, so whichever came first names the shared entry.
 */
import type {
  MonitorStatementsSort,
  PostgresqlStatement
} from '@shared/providers/monitor/monitorWire';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import type { MonitorRow } from './postgresqlMonitorRows';
import { flag, textOrNull } from './postgresqlMonitorRows';
import { MONITOR_STATEMENT_MARK } from './postgresqlMonitorSql';

/** The most statements the list reads. One more row says the list was cut. */
export const STATEMENTS_LIMIT = 200;

/** The longest statement text the list carries. */
export const STATEMENT_QUERY_CHARS = 2000;

/** The most texts the monitor keeps for one profile revision; the oldest go first. */
export const STATEMENT_TEXTS_KEPT = 5000;

/** The names of the columns that changed between the extension's versions. */
export interface StatementColumns {
  totalTime: string;
  meanTime: string;
  minTime: string;
  maxTime: string;
  blockReadTime: string;
  blockWriteTime: string;
  /** `s.toplevel`, or `true` for an extension older than 1.9. */
  toplevel: string;
}

/** `1.10` as `[1, 10]`; a text this does not read as `[0, 0]`. */
function versionParts(version: string): [number, number] {
  const match = /^(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2])] : [0, 0];
}

function atLeast(version: string, major: number, minor: number): boolean {
  const [a, b] = versionParts(version);
  return a > major || (a === major && b >= minor);
}

/** The columns of the extension's `version` (`pg_extension.extversion`). */
export function statementColumns(version: string): StatementColumns {
  const exec = atLeast(version, 1, 8) ? '_exec_time' : '_time';
  const blocks = atLeast(version, 1, 11) ? 'shared_blk_' : 'blk_';
  return {
    totalTime: `total${exec}`,
    meanTime: `mean${exec}`,
    minTime: `min${exec}`,
    maxTime: `max${exec}`,
    blockReadTime: `${blocks}read_time`,
    blockWriteTime: `${blocks}write_time`,
    toplevel: atLeast(version, 1, 9) ? 's.toplevel' : 'true'
  };
}

const ORDER_COLUMN: Partial<Record<MonitorStatementsSort, (columns: StatementColumns) => string>> =
  {
    totalTime: (c) => c.totalTime,
    meanTime: (c) => c.meanTime,
    calls: () => 'calls',
    rows: () => 'rows',
    blocksRead: () => 'shared_blks_read'
  };

/** The four values that name an entry, as the columns of a read. */
function identity(c: StatementColumns): string {
  return `s.queryid::text AS query_id, s.dbid::text AS dbid, s.userid::text AS userid,
  ${c.toplevel} AS toplevel`;
}

/**
 * The counters: the first 201 entries by `sort`, with no text. `$1` is the keys (`entryKeyOf`) of
 * the entries whose kept text has the monitor's mark: a key, not a query ID, so another role's
 * entry of the same ID stays. A statement of another role that the role may not read has a NULL
 * `queryid`.
 */
export function statementCountersSql(
  schema: string,
  version: string,
  sort: MonitorStatementsSort
): string {
  const c = statementColumns(version);
  // ClickHouse's orders are not PostgreSQL's: such a sort reads by total time.
  const order = (ORDER_COLUMN[sort] ?? ORDER_COLUMN.totalTime)?.(c) ?? c.totalTime;
  return `SELECT ${identity(c)}, d.datname AS database, r.rolname AS user_name,
  s.calls, s.${c.totalTime} AS total_ms, s.${c.meanTime} AS mean_ms,
  s.${c.minTime} AS min_ms, s.${c.maxTime} AS max_ms, s.rows,
  s.shared_blks_hit, s.shared_blks_read, s.temp_blks_written,
  s.${c.blockReadTime} AS block_read_ms, s.${c.blockWriteTime} AS block_write_ms
FROM ${quoteIdentifier(schema)}.pg_stat_statements(false::boolean) s
LEFT JOIN pg_catalog.pg_database d ON d.oid = s.dbid
LEFT JOIN pg_catalog.pg_roles r ON r.oid = s.userid
WHERE s.queryid IS NULL OR NOT (
  (s.queryid::text || ':' || s.dbid::text || ':' || s.userid::text || ':' || (${c.toplevel})::text)
    = ANY ($1::text[])
)
ORDER BY s.${order} DESC NULLS LAST, s.queryid
LIMIT ${STATEMENTS_LIMIT + 1}`;
}

/** The texts of the entries whose query IDs are `$1` (`bigint[]`), cut to 2000 characters. */
export function statementTextsSql(schema: string, version: string): string {
  const c = statementColumns(version);
  return `SELECT ${identity(c)}, pg_catalog.left(s.query, ${STATEMENT_QUERY_CHARS}) AS query_text
FROM ${quoteIdentifier(schema)}.pg_stat_statements(true::boolean) s
WHERE s.queryid = ANY ($1::bigint[])`;
}

const numberOf = (value: unknown): number =>
  value === null || value === undefined ? 0 : Number(value);

/** The key of an entry: its query ID, database, role and `toplevel`. */
export function entryKeyOf(row: MonitorRow): string {
  return `${textOrNull(row['query_id'])}:${textOrNull(row['dbid'])}:${textOrNull(row['userid'])}:${flag(row['toplevel'])}`;
}

/** One row of `statementCountersSql` as the wire's statement, with its kept text. */
export function statementOf(row: MonitorRow, text: string | null): PostgresqlStatement {
  const queryId = textOrNull(row['query_id']);
  return {
    queryId,
    databaseId: textOrNull(row['dbid']) ?? '',
    userId: textOrNull(row['userid']) ?? '',
    toplevel: flag(row['toplevel']),
    database: textOrNull(row['database']),
    user: textOrNull(row['user_name']),
    calls: numberOf(row['calls']),
    totalTimeMs: numberOf(row['total_ms']),
    meanTimeMs: numberOf(row['mean_ms']),
    minTimeMs: numberOf(row['min_ms']),
    maxTimeMs: numberOf(row['max_ms']),
    rows: numberOf(row['rows']),
    sharedBlocksHit: numberOf(row['shared_blks_hit']),
    sharedBlocksRead: numberOf(row['shared_blks_read']),
    tempBlocksWritten: numberOf(row['temp_blks_written']),
    blockReadTimeMs: numberOf(row['block_read_ms']),
    blockWriteTimeMs: numberOf(row['block_write_ms']),
    query: queryId === null ? null : text
  };
}

/** How long the monitor reads no text after a text read failed. */
export const TEXT_RETRY_MS = 60_000;

/**
 * The texts the monitor has read for one profile revision, by entry key, and the keys of the
 * entries whose text has the monitor's mark. An entry's text is the first one the
 * server kept, so it does not change while the entry lives. After a text read fails, the monitor
 * reads no text for `TEXT_RETRY_MS`, because that read takes the server's whole text file.
 */
export class StatementTexts {
  readonly #texts = new Map<string, string>();
  readonly marked = new Set<string>();
  /** When the last text read failed, or `null`. */
  failedAt: number | null = null;

  get(key: string): string | undefined {
    return this.#texts.get(key);
  }

  /** The query IDs of `rows` with no kept text. */
  missing(rows: readonly MonitorRow[]): string[] {
    const ids = new Set<string>();
    for (const row of rows) {
      const id = textOrNull(row['query_id']);
      if (id !== null && !this.#texts.has(entryKeyOf(row))) ids.add(id);
    }
    return [...ids];
  }

  /** Keeps the texts of a `statementTextsSql` read. */
  keep(rows: readonly MonitorRow[]): void {
    for (const row of rows) {
      const text = textOrNull(row['query_text']);
      const id = textOrNull(row['query_id']);
      if (text === null || id === null) continue;
      if (text.includes(MONITOR_STATEMENT_MARK)) this.marked.add(entryKeyOf(row));
      this.#texts.delete(entryKeyOf(row));
      this.#texts.set(entryKeyOf(row), text);
      if (this.#texts.size > STATEMENT_TEXTS_KEPT) {
        const oldest = this.#texts.keys().next().value;
        if (oldest !== undefined) this.#texts.delete(oldest);
      }
    }
  }
}
