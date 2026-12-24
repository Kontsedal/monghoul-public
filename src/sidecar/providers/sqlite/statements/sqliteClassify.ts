/**
 * The class of a SQLite statement. Bun's `bun:sqlite` exposes no `sqlite3_stmt_readonly`, so the
 * host process prepares `EXPLAIN <statement>` and reads SQLite's own answer from the bytecode: the
 * `Transaction` opcode's p2 is 1 when the statement writes the file and 0 when it reads it (checked
 * on SQLite 3.53.4). Two opcodes change the file with no `Transaction` opcode, `JournalMode`
 * (`PRAGMA journal_mode = wal`) and `Vacuum`, so they mark a write too; a `JournalMode` that only
 * reads the mode does not. A statement with neither is classed by its first keyword: BEGIN,
 * COMMIT, ROLLBACK, SAVEPOINT and RELEASE control a transaction; ATTACH and DETACH change the connection's files; VACUUM and
 * REINDEX rewrite the file; any other one (a SELECT of no table, a `PRAGMA` that reads, a CTE of
 * constants) reads. Pure.
 */

/** What a statement does to the file and the connection. */
export type SqliteStatementClass = 'read' | 'write' | 'transaction' | 'attach';

/** A row of `EXPLAIN`'s answer, as `bun:sqlite` gives it. */
export interface SqliteExplainRow {
  opcode: string;
  p2: number | bigint;
  p3?: number | bigint;
}

/**
 * Whether a row changes the file. `JournalMode` with p3 -1 (`PAGER_JOURNALMODE_QUERY`) only reads
 * the mode: `PRAGMA journal_mode` with no value (checked on SQLite 3.53.4).
 */
function writesFile(row: SqliteExplainRow): boolean {
  if (row.opcode === 'JournalMode') return Number(row.p3 ?? 0) !== -1;
  return WRITE_OPCODES.has(row.opcode);
}

const TRANSACTION_WORDS = new Set(['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE']);
const ATTACH_WORDS = new Set(['ATTACH', 'DETACH']);
const WRITE_WORDS = new Set(['VACUUM', 'REINDEX']);
// `SqlExec` runs SQL of its own (`PRAGMA optimize` runs an ANALYZE), `Checkpoint` copies the WAL
// into the file, and `IncrVacuum` frees pages: each writes with no write `Transaction`. The
// plan's PRAGMA list refuses them first (`sqlitePragma.ts`); this is the second check.
const WRITE_OPCODES = new Set(['JournalMode', 'Vacuum', 'SqlExec', 'Checkpoint', 'IncrVacuum']);

/**
 * The first keyword of `sql` in upper case, past spaces and comments; `''` for none. A statement
 * that starts with a bracket or a quoted name answers `''`.
 */
export function firstKeyword(sql: string): string {
  let at = 0;
  for (;;) {
    while (at < sql.length && /\s/.test(sql[at] ?? '')) at += 1;
    if (sql.startsWith('--', at)) {
      const end = sql.indexOf('\n', at);
      if (end === -1) return '';
      at = end + 1;
      continue;
    }
    if (sql.startsWith('/*', at)) {
      const end = sql.indexOf('*/', at + 2);
      if (end === -1) return '';
      at = end + 2;
      continue;
    }
    break;
  }
  const word = /^[A-Za-z_]+/.exec(sql.slice(at));
  return word ? word[0].toUpperCase() : '';
}

/**
 * The class of `sql` from its `EXPLAIN` rows and its first keyword. An `EXPLAIN` statement never
 * gets here: `EXPLAIN EXPLAIN …` is a syntax error, so the host's prepare throws first.
 */
export function classifyStatement(
  sql: string,
  explain: readonly SqliteExplainRow[]
): SqliteStatementClass {
  const word = firstKeyword(sql);
  if (TRANSACTION_WORDS.has(word)) return 'transaction';
  if (ATTACH_WORDS.has(word)) return 'attach';
  const transactions = explain.filter((row) => row.opcode === 'Transaction');
  if (transactions.some((row) => Number(row.p2) !== 0)) return 'write';
  if (explain.some(writesFile)) return 'write';
  if (transactions.length === 0 && WRITE_WORDS.has(word)) return 'write';
  return 'read';
}
