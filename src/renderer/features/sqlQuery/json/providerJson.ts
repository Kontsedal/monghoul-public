/**
 * A `json` or `jsonb` cell as MongoDB's table view reads a nested value.
 *
 * The cell holds the exact text the server sent. `readSqlJson` reads it into the plain value
 * MongoDB's cell preview and `NestedDataViewer` take, with no SQL run. Three rules keep the value
 * true to the text:
 *
 * - A number keeps every digit. A number that a JavaScript number writes back as the same text is
 *   a number; another integer is `{$numberLong: text}` and another number is
 *   `{$numberDecimal: text}`, which MongoDB's viewer draws as the text in the number color.
 * - A key that comes two times in one object (a `json` value can hold one) makes the value
 *   unreadable: an object holds one value for a key, so the expansion would lose one.
 * - A value nested deeper than `MAX_DEPTH` is unreadable, so a hostile value cannot use up the
 *   stack.
 *
 * A one-key object whose key starts with `$` is an object of the text, not an Extended JSON type:
 * `readSqlJson` marks it (`markPlainJson`), so `{"$ref": "#/x"}` expands with its key and
 * `{"$numberLong": "12"}` is not a number. Keys that are integers come first
 * in the expansion, in number order, as in MongoDB's viewer: a JavaScript object keeps them so.
 * The value inspector shows the exact text.
 */
import { markPlainJson } from '@renderer/results/values/extendedJSON';
import { isExpandable } from '@renderer/results/values/extendedJSONValues';
import type { SqlCategory, SqlCell } from '@shared/providers/sql/sqlResult';

/** The deepest nesting a value may have and still expand. */
export const MAX_DEPTH = 512;

export type SqlJsonFailure = 'syntax' | 'repeated-key' | 'too-deep';

export type SqlJsonRead = { ok: true; value: unknown } | { ok: false; reason: SqlJsonFailure };

class JsonStop extends Error {
  readonly reason: SqlJsonFailure;
  constructor(reason: SqlJsonFailure) {
    super(reason);
    this.reason = reason;
  }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const INTEGER = /^-?\d+$/;

/** Reads JSON text into a plain value that keeps every number's digits. */
export function readSqlJson(text: string): SqlJsonRead {
  let at = 0;

  const skipSpace = (): void => {
    while (at < text.length) {
      const c = text.charCodeAt(at);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return;
      at++;
    }
  };

  const readString = (): string => {
    const start = at;
    at++;
    while (at < text.length) {
      const c = text[at];
      if (c === '\\') at += 2;
      else if (c === '"') {
        at++;
        // The platform reads the escapes.
        return JSON.parse(text.slice(start, at)) as string;
      } else at++;
    }
    throw new JsonStop('syntax');
  };

  const readNumber = (): unknown => {
    NUMBER.lastIndex = at;
    const match = NUMBER.exec(text);
    if (!match) throw new JsonStop('syntax');
    at += match[0].length;
    const digits = match[0];
    const number = Number(digits);
    if (String(number) === digits) return number;
    return INTEGER.test(digits) ? { $numberLong: digits } : { $numberDecimal: digits };
  };

  const readWord = (word: string, value: unknown): unknown => {
    if (!text.startsWith(word, at)) throw new JsonStop('syntax');
    at += word.length;
    return value;
  };

  const readValue = (depth: number): unknown => {
    skipSpace();
    const c = text[at];
    if (c === '{') return readObject(depth);
    if (c === '[') return readArray(depth);
    if (c === '"') return readString();
    if (c === 't') return readWord('true', true);
    if (c === 'f') return readWord('false', false);
    if (c === 'n') return readWord('null', null);
    return readNumber();
  };

  // A container read at `depth` is nesting level `depth + 1`.
  const readObject = (depth: number): Record<string, unknown> => {
    if (depth >= MAX_DEPTH) throw new JsonStop('too-deep');
    at++;
    const object: Record<string, unknown> = {};
    const keys = new Set<string>();
    skipSpace();
    if (text[at] === '}') {
      at++;
      return object;
    }
    for (;;) {
      skipSpace();
      if (text[at] !== '"') throw new JsonStop('syntax');
      const key = readString();
      if (keys.has(key)) throw new JsonStop('repeated-key');
      keys.add(key);
      skipSpace();
      if (text[at] !== ':') throw new JsonStop('syntax');
      at++;
      // `defineProperty`, so a key `__proto__` is a key and not the object's prototype.
      Object.defineProperty(object, key, {
        value: readValue(depth + 1),
        enumerable: true,
        writable: true,
        configurable: true
      });
      skipSpace();
      if (text[at] === ',') at++;
      else if (text[at] === '}') {
        at++;
        if (keys.size === 1 && key.startsWith('$')) markPlainJson(object);
        return object;
      } else throw new JsonStop('syntax');
    }
  };

  const readArray = (depth: number): unknown[] => {
    if (depth >= MAX_DEPTH) throw new JsonStop('too-deep');
    at++;
    const array: unknown[] = [];
    skipSpace();
    if (text[at] === ']') {
      at++;
      return array;
    }
    for (;;) {
      array.push(readValue(depth + 1));
      skipSpace();
      if (text[at] === ',') at++;
      else if (text[at] === ']') {
        at++;
        return array;
      } else throw new JsonStop('syntax');
    }
  };

  try {
    const value = readValue(0);
    skipSpace();
    if (at !== text.length) return { ok: false, reason: 'syntax' };
    return { ok: true, value };
  } catch (error) {
    if (error instanceof JsonStop) return { ok: false, reason: error.reason };
    // `JSON.parse` of a string token with a bad escape.
    if (error instanceof SyntaxError) return { ok: false, reason: 'syntax' };
    throw error;
  }
}

/**
 * What a cell of a SQL result is to the expansion: a value that expands, a JSON scalar (drawn in
 * MongoDB's value colors, with nothing to expand), a JSON cell that cannot be read and why, or
 * `null` for every other cell (another category, SQL NULL).
 */
export type SqlJsonCell =
  | { kind: 'expandable'; value: unknown }
  | { kind: 'scalar'; value: unknown }
  | { kind: 'cut' }
  | { kind: 'unreadable'; reason: SqlJsonFailure };

export function sqlJsonCell(cell: SqlCell, category: SqlCategory): SqlJsonCell | null {
  if (category !== 'json' || cell === null) return null;
  if (typeof cell !== 'string') return { kind: 'cut' };
  const read = readSqlJson(cell);
  if (!read.ok) return { kind: 'unreadable', reason: read.reason };
  return isExpandable(read.value)
    ? { kind: 'expandable', value: read.value }
    : { kind: 'scalar', value: read.value };
}

/**
 * A peeked row with each named JSON column read as the grid reads it, so MongoDB's
 * peek tree opens it. A value that cannot be read stays its text. Null when no value changed.
 */
export function peekJsonTree(
  document: Record<string, unknown>,
  names: readonly string[]
): Record<string, unknown> | null {
  let tree: Record<string, unknown> | null = null;
  for (const name of names) {
    const text = Object.hasOwn(document, name) ? document[name] : undefined;
    if (typeof text !== 'string') continue;
    const read = readSqlJson(text);
    if (!read.ok) continue;
    tree ??= { ...document };
    // `defineProperty`, so a column `__proto__` stays a field.
    Object.defineProperty(tree, name, {
      value: read.value,
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return tree;
}

/** Why a JSON cell does not expand, for its title. */
export function sqlJsonRefusal(json: SqlJsonCell): string | null {
  if (json.kind === 'cut') return 'A cut value does not expand.';
  if (json.kind !== 'unreadable') return null;
  if (json.reason === 'repeated-key') {
    return 'An object holds one key two times, so the value does not expand. The value inspector shows the exact text.';
  }
  if (json.reason === 'too-deep') {
    return `The value is nested deeper than ${MAX_DEPTH} levels, so it does not expand.`;
  }
  return 'The text is not JSON, so it does not expand.';
}
