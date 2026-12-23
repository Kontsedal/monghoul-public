/**
 * The SQLite file's path stays out of an assistant's reach. A profile names
 * a file by a path the user picked in a dialog, and the activity rows never keep it.
 *
 * - `sqliteAssistantRefusal` refuses a statement that reads the path: `PRAGMA database_list` (the
 *   name after PRAGMA and its schema) and the table function `pragma_database_list` anywhere, in
 *   any case, quoted or not. It reads the tokens, not a parse, so a CTE or a subquery cannot hide
 *   the function; a table or column named `database_list` is not refused. MCP asks
 *   it of the submitted text, and an approval asks it again of the text the user edited.
 * - `scrubSqlitePath` replaces the path, its other slash form and its folder in a text an
 *   assistant reads. The file's name alone is no secret: a new profile is named after it.
 * - `scrubSqliteResult` scrubs every text of a result an assistant reads: the cells, the column
 *   names and the error. A view or a user's own run can select the path, which the
 *   statement guard cannot see.
 */
import { lexSqlite } from '@shared/providers/sqlite/sqliteTokens';

/** The refusal of a statement that would read the file's path. */
export const SQLITE_PATH_REFUSAL_TEXT =
  "This SQLite statement would read the file's path, which Monghoul keeps from an assistant. Leave out PRAGMA database_list and pragma_database_list.";

/** The PRAGMA and the table function that read the path. */
const PATH_PRAGMA = 'database_list';
const PATH_FUNCTION = 'pragma_database_list';

/** A quoted name's text with its quotes taken off. */
function unquoted(text: string): string {
  const first = text[0];
  if (first === '[') return text.slice(1, -1);
  if (first === '"' || first === '`') return text.slice(1, -1).replaceAll(first + first, first);
  return text;
}

/** Why an assistant may not run `text`, or null. Pure. */
export function sqliteAssistantRefusal(text: string): string | null {
  const lexed = lexSqlite(text);
  // A text SQLite cannot read does not run: the plan refuses it with its own words.
  if (!lexed.ok) return null;
  const tokens = lexed.tokens;
  const nameAt = (i: number): string | null => {
    const token = tokens[i];
    if (!token) return null;
    if (token.kind === 'string') return token.text.slice(1, -1).toLowerCase();
    if (token.kind === 'word' || token.kind === 'quoted') return unquoted(token.text).toLowerCase();
    return null;
  };
  // SQLite reads a PRAGMA's name after PRAGMA or after `PRAGMA schema.`; a string is a name there.
  const afterPragma = (i: number) =>
    nameAt(i - 1) === 'pragma' || (tokens[i - 1]?.text === '.' && nameAt(i - 3) === 'pragma');
  for (let i = 0; i < tokens.length; i++) {
    const name = nameAt(i);
    if (name === PATH_FUNCTION) return SQLITE_PATH_REFUSAL_TEXT;
    if (name === PATH_PRAGMA && afterPragma(i)) return SQLITE_PATH_REFUSAL_TEXT;
  }
  return null;
}

export const SCRUBBED_PATH = '<file>';

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` with the path and its folder in no case replaced by `<file>`. Pure. */
export function scrubSqlitePath(text: string, path: string | null | undefined): string {
  if (!path) return text;
  const forms = new Set<string>();
  for (const form of [path, path.replaceAll('\\', '/'), path.replaceAll('/', '\\')]) {
    forms.add(form);
    const cut = Math.max(form.lastIndexOf('/'), form.lastIndexOf('\\'));
    // A root folder alone (`C:`, `/`) is no path to hide.
    if (cut > 2) forms.add(form.slice(0, cut));
  }
  // The longest form first, so the folder does not cut the whole path in two.
  let out = text;
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(escaped(form), 'gi'), SCRUBBED_PATH);
  }
  return out;
}

/** Every string of `value` scrubbed of the path, keys too. Pure. */
function scrubDeep(value: unknown, path: string): unknown {
  if (typeof value === 'string') return scrubSqlitePath(value, path);
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, path));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      Object.defineProperty(out, scrubSqlitePath(key, path), {
        value: scrubDeep(item, path),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return out;
  }
  return value;
}

/** A SQLite result with the path scrubbed from its cells, column names and error. Pure. */
export function scrubSqliteResult<T>(result: T, path: string | null | undefined): T {
  return path ? (scrubDeep(result, path) as T) : result;
}
