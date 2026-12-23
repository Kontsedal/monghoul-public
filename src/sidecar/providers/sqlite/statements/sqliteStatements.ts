/**
 * The statements of SQLite source and the one a run takes. The text splits at real semicolons: a
 * semicolon in a string, a quoted name or a comment does not split, and neither does one inside a
 * trigger's body. A statement that starts `CREATE [TEMP|TEMPORARY] TRIGGER` runs to the semicolon
 * after the `END` that closes its `BEGIN`; `CASE` and `END` inside the body nest. The statement at
 * the caret or the selection follows the other engines' rules, so Run takes what the
 * editor shows. The class comes later, from the host's EXPLAIN. Nothing here connects.
 */
import type { SqlDiagnostic, SqlSelectionRefusal } from '@shared/providers/sql/sqlAnalysis';
import { lexSqlite, type SqliteSqlToken } from '@shared/providers/sqlite/sqliteTokens';
import type { SqlSourceOffsets } from '../../sql/run/sqlProviders';
import { statementUnderCaret } from '../../sql/run/sqlSelection';
import type { SqliteStatementClass } from './sqliteClassify';
import { sqlitePragmaOf } from './sqlitePragma';

/** One statement: from its first token to its semicolon, less the white space at its end. */
export interface SqliteStatement {
  startUtf16: number;
  endUtf16: number;
  tokens: SqliteSqlToken[];
}

export type SqliteSplit =
  { ok: true; statements: SqliteStatement[] } | { ok: false; diagnostic: SqlDiagnostic };

/** The statement a run takes, or why there is none. */
export type SqliteSelected =
  | { state: 'statement'; statement: SqliteStatement }
  | { state: 'refused'; reasonCode: SqlSelectionRefusal; diagnostic?: SqlDiagnostic };

/** A lexer error from its place to the end of its line. */
function diagnosticOf(text: string, message: string, at: number, base: number): SqlDiagnostic {
  let end = at + 1;
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++;
  return { message, startUtf16: at + base, endUtf16: end + base };
}

const upper = (token: SqliteSqlToken | undefined) =>
  token?.kind === 'word' ? token.text.toUpperCase() : '';

/** Whether the statement's first tokens are `CREATE [TEMP|TEMPORARY] TRIGGER`. */
function startsTrigger(tokens: readonly SqliteSqlToken[]): boolean {
  if (upper(tokens[0]) !== 'CREATE') return false;
  const next = upper(tokens[1]);
  if (next === 'TRIGGER') return true;
  return (next === 'TEMP' || next === 'TEMPORARY') && upper(tokens[2]) === 'TRIGGER';
}

/** The statements of `text`; `base` moves each offset, for a selection inside a larger text. */
export function splitSqlite(text: string, base = 0): SqliteSplit {
  const lexed = lexSqlite(text);
  if (!lexed.ok) {
    return { ok: false, diagnostic: diagnosticOf(text, lexed.message, lexed.at, base) };
  }
  const statements: SqliteStatement[] = [];
  let current: SqliteSqlToken[] = [];
  // In a trigger: the depth of BEGIN and CASE that END has not closed, and whether BEGIN came.
  let depth = 0;
  let begun = false;
  const close = (limit: number) => {
    if (current.length > 0) {
      let end = limit;
      const last = current[current.length - 1] as SqliteSqlToken;
      while (end > last.end && /\s/.test(text[end - 1] ?? '')) end--;
      statements.push({
        startUtf16: (current[0] as SqliteSqlToken).start + base,
        endUtf16: end + base,
        tokens: current.map((token) => ({
          ...token,
          start: token.start + base,
          end: token.end + base
        }))
      });
    }
    current = [];
    depth = 0;
    begun = false;
  };
  for (const token of lexed.tokens) {
    if (token.kind === 'semicolon') {
      const inBody = startsTrigger(current) && (!begun || depth > 0);
      if (!inBody) {
        close(token.start);
        continue;
      }
    }
    current.push(token);
    if (!startsTrigger(current)) continue;
    const word = upper(token);
    if (word === 'BEGIN' || word === 'CASE') {
      if (word === 'BEGIN') begun = true;
      depth++;
    } else if (word === 'END' && depth > 0) {
      depth--;
    }
  }
  close(text.length);
  return { ok: true, statements };
}

/**
 * The statement a run takes from `text` at `offsets`: the selection when it holds one statement,
 * else the statement under the caret. An unclosed string or comment, two statements in a
 * selection, or none at all refuses with the shared reason code.
 */
export function selectSqliteStatement(text: string, offsets: SqlSourceOffsets): SqliteSelected {
  const start = Math.min(offsets.selectionStart, offsets.selectionEnd);
  const end = Math.max(offsets.selectionStart, offsets.selectionEnd);
  if (start !== end) {
    const part = splitSqlite(text.slice(start, end), start);
    if (!part.ok)
      return { state: 'refused', reasonCode: 'PARSE_ERROR', diagnostic: part.diagnostic };
    if (part.statements.length === 0) return { state: 'refused', reasonCode: 'EMPTY_QUERY' };
    if (part.statements.length > 1) return { state: 'refused', reasonCode: 'MULTIPLE_STATEMENTS' };
    return { state: 'statement', statement: part.statements[0] as SqliteStatement };
  }
  const whole = splitSqlite(text);
  if (!whole.ok)
    return { state: 'refused', reasonCode: 'PARSE_ERROR', diagnostic: whole.diagnostic };
  const statement = statementUnderCaret(text, whole.statements, offsets.cursorOffset);
  return statement
    ? { state: 'statement', statement }
    : { state: 'refused', reasonCode: 'EMPTY_QUERY' };
}

/** The statements a script takes: every statement of the selection, else of the whole text. */
export function selectSqliteScript(text: string, offsets: SqlSourceOffsets): SqliteSplit {
  const start = Math.min(offsets.selectionStart, offsets.selectionEnd);
  const end = Math.max(offsets.selectionStart, offsets.selectionEnd);
  return start !== end ? splitSqlite(text.slice(start, end), start) : splitSqlite(text);
}

/** Why a draft does not run a statement. */
export const SQLITE_REFUSALS = {
  attach: 'ATTACH and DETACH do not run here: Monghoul shows the main file of the connection only.',
  transaction:
    'BEGIN, COMMIT and ROLLBACK do not run here: each statement commits on its own, and a grid apply runs in one transaction.',
  extension: 'load_extension() does not run here: Monghoul loads no SQLite extension.',
  vacuumInto:
    'VACUUM INTO does not run here: it writes another file, and Monghoul writes only this one.',
  openPragma: 'This PRAGMA does not run here: it changes how Monghoul opens the file.'
} as const;

/** The PRAGMAs a draft may read but not set: each changes how the host opens or locks the file. */
const OPEN_PRAGMAS = new Set([
  'JOURNAL_MODE',
  'LOCKING_MODE',
  'WRITABLE_SCHEMA',
  'KEY',
  'REKEY',
  'MMAP_SIZE',
  'TEMP_STORE_DIRECTORY',
  'DATA_STORE_DIRECTORY'
]);

/**
 * The refusal of a statement in a draft, or null when it may run. `statementClass` is the host's;
 * the other rules read the tokens: a `load_extension(` call, `VACUUM INTO`, and a PRAGMA
 * of `OPEN_PRAGMAS` that sets a value (`PRAGMA x = v` or `PRAGMA x(v)`). BEGIN, COMMIT and
 * ROLLBACK are refused in a single run only: a script may group its statements. Pure.
 */
export function sqliteStatementRefusal(
  statement: SqliteStatement,
  statementClass: SqliteStatementClass,
  run: 'single' | 'script' = 'single'
): string | null {
  if (statementClass === 'attach') return SQLITE_REFUSALS.attach;
  if (statementClass === 'transaction') {
    return run === 'single' ? SQLITE_REFUSALS.transaction : null;
  }
  const tokens = statement.tokens;
  for (let at = 0; at < tokens.length; at++) {
    if (upper(tokens[at]) === 'LOAD_EXTENSION' && tokens[at + 1]?.text === '(') {
      return SQLITE_REFUSALS.extension;
    }
  }
  const first = upper(tokens[0]);
  if (first === 'VACUUM' && tokens.some((token) => upper(token) === 'INTO')) {
    return SQLITE_REFUSALS.vacuumInto;
  }
  // A quoted name counts as its text: SQLite runs `PRAGMA "locking_mode"(x)`.
  const pragma = sqlitePragmaOf(tokens);
  if (pragma && OPEN_PRAGMAS.has(pragma.name) && pragma.hasValue) return SQLITE_REFUSALS.openPragma;
  return null;
}

/** The statement's text as the host prepares it. */
export function sqliteStatementText(text: string, statement: SqliteStatement): string {
  return text.slice(statement.startUtf16, statement.endUtf16);
}
