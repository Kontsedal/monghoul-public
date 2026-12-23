/**
 * The value a SQL edit stages, and the true or false choice of a boolean column (`SqlEditKind`: a
 * value, a boolean, NULL or DEFAULT).
 * - `booleanWriteOf` follows the engine's rule (`SqlGridEdits.booleans`): PostgreSQL's `boolean`
 *   (exact name or boolean OID) and ClickHouse's `Bool` take `true` and `false`; SQLite has none,
 *   so a declared type containing BOOL takes 1 and 0 (`isSqliteBooleanType`), as Generate Data and
 *   the import write.
 * - `choiceTakes`: SQLite stores anything anywhere, so only NULL, 0 or 1 opens the choice; `yes` or
 *   2 opens the text editor unchanged.
 * - `editValueOf`: the choice holds `true` or `false`; a SQLite BOOL column stages `1` or `0`, so
 *   review and grid show what the apply writes.
 */
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import { isSqliteBooleanType } from '@shared/providers/sqlite/sqliteDeclaredType';
import { isBooleanType } from './providerMutationDraft';

/** The kinds a SQL edit holds: a value, a boolean value, NULL or DEFAULT. */
export type SqlEditKind = 'value' | 'boolean' | 'null' | 'default';

/** What the true and false choice writes: the words, or 1 and 0 (SQLite). */
export type BooleanWrite = 'words' | 'bits';

/** PostgreSQL's `boolean` OID, which a result column carries. */
const BOOLEAN_OID = 16;

/** How a column's true and false choice writes, or null for a column with no choice. */
export function booleanWriteOf(
  type: string,
  booleans: BooleanWrite,
  typeOid?: number
): BooleanWrite | null {
  if (booleans === 'bits') return isSqliteBooleanType(type) ? 'bits' : null;
  return typeOid === BOOLEAN_OID || isBooleanType(type) ? 'words' : null;
}

/**
 * Whether a cell's value opens the choice: any value for the words; for 1 and 0, only `0` and `1`
 * (NULL and DEFAULT are no value and open it too). A SQLite cell shows an integer and a text of the
 * same digits alike, and either one keeps its storage class when the choice writes it back.
 */
export const choiceTakes = (write: BooleanWrite, text: string): boolean =>
  write === 'words' || text === '0' || text === '1';

/** A boolean's text as the true and false choice holds it. */
export const truthy = (text: string): boolean => /^(t|true|y|yes|on|1)$/i.test(text.trim());

/** The value an edit stages. A choice that writes 1 and 0 (`bits`) stages `1` for `true`. */
export const editValueOf = (kind: SqlEditKind, text: string, bits?: boolean): PgEditValue =>
  kind === 'null'
    ? { kind: 'null' }
    : kind === 'default'
      ? { kind: 'default' }
      : { kind: 'value', text: bits ? (text === 'true' ? '1' : '0') : text };
