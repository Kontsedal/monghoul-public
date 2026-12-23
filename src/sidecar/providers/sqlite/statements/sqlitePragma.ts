/**
 * What a SQLite PRAGMA does. EXPLAIN's bytecode does not
 * show every PRAGMA that writes: `PRAGMA optimize` runs an ANALYZE through `SqlExec`, and
 * `PRAGMA wal_checkpoint` copies the WAL into the file, with no write `Transaction` opcode. A
 * PRAGMA that sets a connection setting (`case_sensitive_like(1)`, `hard_heap_limit(1)`) has none
 * either, and it stays on the pooled host. So a PRAGMA reads only when this list says so: a
 * PRAGMA of `READ_PRAGMAS` in any form, or one of `VALUE_PRAGMAS` with no value. Every other
 * PRAGMA is a write. SQLite takes a quoted name (`PRAGMA "locking_mode"`), so the name is read
 * from a word, a quoted name or a string. Pure.
 */
import type { SqliteSqlToken } from '@shared/providers/sqlite/sqliteTokens';

/** The PRAGMAs that read in every form: the argument names an object or a limit, not a value. */
const READ_PRAGMAS = new Set([
  'TABLE_INFO',
  'TABLE_XINFO',
  'TABLE_LIST',
  'INDEX_LIST',
  'INDEX_INFO',
  'INDEX_XINFO',
  'FOREIGN_KEY_LIST',
  'FOREIGN_KEY_CHECK',
  'INTEGRITY_CHECK',
  'QUICK_CHECK',
  'DATABASE_LIST',
  'COLLATION_LIST',
  'FUNCTION_LIST',
  'MODULE_LIST',
  'PRAGMA_LIST',
  'COMPILE_OPTIONS'
]);

/** The PRAGMAs that read their setting when they name no value, and set it when they name one. */
const VALUE_PRAGMAS = new Set([
  'APPLICATION_ID',
  'AUTO_VACUUM',
  'AUTOMATIC_INDEX',
  'BUSY_TIMEOUT',
  'CACHE_SIZE',
  'CACHE_SPILL',
  'CELL_SIZE_CHECK',
  'DATA_VERSION',
  'DEFER_FOREIGN_KEYS',
  'ENCODING',
  'FOREIGN_KEYS',
  'FREELIST_COUNT',
  'HARD_HEAP_LIMIT',
  'IGNORE_CHECK_CONSTRAINTS',
  'JOURNAL_MODE',
  'JOURNAL_SIZE_LIMIT',
  'LOCKING_MODE',
  'MAX_PAGE_COUNT',
  'MMAP_SIZE',
  'PAGE_COUNT',
  'PAGE_SIZE',
  'QUERY_ONLY',
  'READ_UNCOMMITTED',
  'RECURSIVE_TRIGGERS',
  'REVERSE_UNORDERED_SELECTS',
  'SCHEMA_VERSION',
  'SECURE_DELETE',
  'SOFT_HEAP_LIMIT',
  'SYNCHRONOUS',
  'TEMP_STORE',
  'THREADS',
  'TRUSTED_SCHEMA',
  'USER_VERSION',
  'WAL_AUTOCHECKPOINT'
]);

/** A PRAGMA statement's name in upper case, and whether a value or an argument follows it. */
export interface SqlitePragma {
  name: string;
  /** `= value` or `(value)` follows the name. */
  hasValue: boolean;
}

/** The text of a name token with its quotes removed and a doubled quote undone; '' for another. */
export function sqliteNameText(token: SqliteSqlToken | undefined): string {
  if (!token) return '';
  if (token.kind === 'word') return token.text;
  if (token.kind !== 'quoted' && token.kind !== 'string') return '';
  const open = token.text[0] ?? '';
  const inner = token.text.slice(1, -1);
  if (open === '[') return inner;
  return inner.split(open + open).join(open);
}

/** The PRAGMA of a statement's tokens, or null for a statement that is not a PRAGMA. */
export function sqlitePragmaOf(tokens: readonly SqliteSqlToken[]): SqlitePragma | null {
  const first = tokens[0];
  if (first?.kind !== 'word' || first.text.toUpperCase() !== 'PRAGMA') return null;
  // PRAGMA [schema.]name [= value | (value)]
  const named = tokens[2]?.text === '.' ? 3 : 1;
  const after = tokens[named + 1]?.text;
  return {
    name: sqliteNameText(tokens[named]).toUpperCase(),
    hasValue: after === '=' || after === '('
  };
}

/** Whether a PRAGMA only reads: a read PRAGMA in any form, or a setting's PRAGMA with no value. */
export function sqlitePragmaReads(pragma: SqlitePragma): boolean {
  if (READ_PRAGMAS.has(pragma.name)) return true;
  return VALUE_PRAGMAS.has(pragma.name) && !pragma.hasValue;
}
