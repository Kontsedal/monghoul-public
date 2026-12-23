/**
 * The bound values of a SQLite statement: the placeholders the text names and how they bind. Pure,
 * over `lexSqlite`, so the draft lists fields without a server call and the sidecar binds the same
 * names. A placeholder's name is its text (`?3`, `:id`, `@id`, `$id`); a bare `?` takes the number
 * after the largest before it, as SQLite does (`? ?5 ?` is `?1`, `?5`, `?6`). Named placeholders
 * bind by name, numbered by position, and a statement using both is refused. A value binds as a
 * number only in plain number form (`10`, `-2.5`; not `007`, `1e3` or `10 `), otherwise as TEXT;
 * NULL is SQL NULL.
 */
import { lexSqlite } from './sqliteTokens';

export interface SqliteParameterUse {
  name: string;
  /** SQLite gives a bound value no type in the text. */
  type: null;
  /** UTF-16 offsets of the placeholder. */
  start: number;
  end: number;
}

/**
 * The refusal of a bare `?` that the window and the statement number differently: the window
 * numbers it over the whole text, so a bare `?` after an earlier statement's places is `?3` there
 * and `?1` in its statement.
 */
export const SQLITE_BARE_PARAMETER_TEXT =
  'A bare ? in this statement has another number in the parameter fields. Write ?1, ?2 or :name in this statement.';

/** Every placeholder of `text`, in text order; none when the text does not lex. */
export function sqliteParametersOf(text: string): SqliteParameterUse[] {
  const lexed = lexSqlite(text);
  if (!lexed.ok) return [];
  const uses: SqliteParameterUse[] = [];
  let largest = 0;
  for (const token of lexed.tokens) {
    if (token.kind !== 'parameter') continue;
    let name = token.text;
    if (name === '?') {
      largest += 1;
      name = `?${largest}`;
    } else if (name.startsWith('?')) {
      largest = Math.max(largest, Number(name.slice(1)));
    }
    uses.push({ name, type: null, start: token.start, end: token.end });
  }
  return uses;
}

/** A value the host binds: TEXT, a number in its plain form, or NULL. */
export type SqliteBoundValue = string | number | null;

const PLAIN_INTEGER = /^-?(?:0|[1-9][0-9]*)$/;
const PLAIN_REAL = /^-?(?:0|[1-9][0-9]*)\.[0-9]+$/;

/** A value's bound form: a number when its text is one in its plain form, else the text. */
export function sqliteBoundValue(text: string | null): SqliteBoundValue {
  if (text === null) return null;
  if (PLAIN_INTEGER.test(text)) {
    const value = Number(text);
    // An integer past 2^53 stays text: a number would lose its digits.
    return Number.isSafeInteger(value) ? value : text;
  }
  if (PLAIN_REAL.test(text)) {
    const value = Number(text);
    return String(value) === text ? value : text;
  }
  return text;
}

export type SqliteBinding =
  | { ok: true; params: SqliteBoundValue[] | Record<string, SqliteBoundValue> }
  | { ok: false; message: string };

/** The text that refuses a statement that mixes named and numbered placeholders. */
export const SQLITE_MIXED_PARAMETERS_TEXT =
  'A statement binds its values by name (:id, @id, $id) or by number (?, ?1), not both.';

/**
 * How the values of `uses` bind: by position for numbered names (`?1` first), by name for named
 * ones; refused when the text mixes them or a name has no value entered.
 */
export function sqliteBindingOf(
  uses: readonly SqliteParameterUse[],
  parameters: readonly { name?: string | null; text: string | null }[]
): SqliteBinding {
  const names = [...new Set(uses.map((use) => use.name))];
  const numbered = names.filter((name) => name.startsWith('?'));
  if (numbered.length > 0 && numbered.length < names.length) {
    return { ok: false, message: SQLITE_MIXED_PARAMETERS_TEXT };
  }
  const entered = new Map(parameters.map((parameter) => [parameter.name ?? '', parameter.text]));
  const missing = names.find((name) => !entered.has(name));
  if (missing !== undefined) return { ok: false, message: `Enter a value for ${missing}.` };
  if (numbered.length > 0) {
    // SQLite binds `?N` to place N: the array holds every place up to the largest.
    const largest = Math.max(...numbered.map((name) => Number(name.slice(1))));
    const params: SqliteBoundValue[] = Array.from({ length: largest }, () => null);
    for (const name of numbered) {
      params[Number(name.slice(1)) - 1] = sqliteBoundValue(entered.get(name) ?? null);
    }
    return { ok: true, params };
  }
  const params: Record<string, SqliteBoundValue> = {};
  for (const name of names) params[name] = sqliteBoundValue(entered.get(name) ?? null);
  return { ok: true, params };
}
