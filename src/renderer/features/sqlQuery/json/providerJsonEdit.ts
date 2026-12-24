/**
 * The edits of a node of a `json` or `jsonb` cell. Pure. A node is addressed by segments
 * (`['items', 2, 'sku']`), because a dotted path is ambiguous for keys like `a.b` or `[0]`. Edits
 * change the cell text by position (`setNode` replaces the node's text, `removeMember` removes a
 * member and one comma), so every other byte stays: number digits, key order and a `json` value's
 * spaces (a JavaScript object would reorder integer keys and turn `1.50` into `1.5`). Each result
 * passes `readSqlJson`, so duplicate keys or depth past `MAX_DEPTH` are refused with the cell's
 * reason.
 */
import { readSqlJson, sqlJsonRefusal } from './providerJson';

/** A step from a node to its child: an object key or an array index. */
export type JsonSegment = string | number;

export type JsonNodeKind = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';

/** Where a node's text is in the cell text, as UTF-16 offsets. */
export interface JsonNodeSpan {
  kind: JsonNodeKind;
  start: number;
  end: number;
  /** An object member: its key's first offset (the opening quote). */
  keyStart?: number;
  /** An array item: its index. */
  index?: number;
}

/** The answer of an edit: the new cell text, or why there is none. */
export type JsonEditResult = { ok: true; text: string } | { ok: false; error: string };

export const NODE_GONE_TEXT = 'The value is not in the cell any more.';
export const ARRAY_ITEM_UNSET_TEXT = 'An array item cannot be removed here. Set it to null.';
export const ROOT_UNSET_TEXT = 'The whole value has no key to remove.';
export const NUMBER_INPUT_TEXT = 'A JSON number looks like 12, -0.5 or 1e3.';
export const BOOLEAN_INPUT_TEXT = 'A boolean is true or false.';
export const JSON_INPUT_TEXT = 'The text is not JSON.';
export const JSONB_NUL_TEXT = 'jsonb cannot hold \\u0000.';

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** A JSON string token: its quotes, its characters and its escapes. */
const STRING_TOKEN = /"(?:[^"\\]|\\.)*"/g;

/** Whether the text holds a character the bar's one-line input cannot: a line break, a tab, a control. */
function holdsControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 0x20) return true;
  return false;
}

/** Whether a string token of JSON text decodes to U+0000, which a `jsonb` value cannot hold. */
function holdsNul(text: string): boolean {
  for (const token of text.match(STRING_TOKEN) ?? []) {
    try {
      if ((JSON.parse(token) as string).includes('\u0000')) return true;
    } catch {
      // Not a whole token: the read-back check refuses the text.
    }
  }
  return false;
}

class JsonGone extends Error {}

/** The node at `segments` in `text`, or null when the text has no such node or is not JSON. */
export function locateNode(text: string, segments: readonly JsonSegment[]): JsonNodeSpan | null {
  let at = 0;
  const skipSpace = () => {
    while (at < text.length) {
      const c = text.charCodeAt(at);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return;
      at++;
    }
  };
  /** A string token from its opening quote; returns its decoded text. */
  const readString = (): string => {
    const start = at;
    at++;
    while (at < text.length) {
      const c = text[at];
      if (c === '\\') at += 2;
      else if (c === '"') {
        at++;
        return JSON.parse(text.slice(start, at)) as string;
      } else at++;
    }
    throw new JsonGone();
  };
  /** Pass one whole value from `at`. */
  const skipValue = (): void => {
    skipSpace();
    const c = text[at];
    if (c === '"') {
      readString();
      return;
    }
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      at++;
      skipSpace();
      if (text[at] === close) {
        at++;
        return;
      }
      for (;;) {
        skipSpace();
        if (c === '{') {
          if (text[at] !== '"') throw new JsonGone();
          readString();
          skipSpace();
          if (text[at] !== ':') throw new JsonGone();
          at++;
        }
        skipValue();
        skipSpace();
        if (text[at] === ',') at++;
        else if (text[at] === close) {
          at++;
          return;
        } else throw new JsonGone();
      }
    }
    const start = at;
    while (at < text.length && /[-+.\w]/.test(text[at] as string)) at++;
    if (at === start) throw new JsonGone();
  };
  const kindAt = (): JsonNodeKind => {
    const c = text[at];
    if (c === '{') return 'object';
    if (c === '[') return 'array';
    if (c === '"') return 'string';
    if (c === 't' || c === 'f') return 'boolean';
    if (c === 'n') return 'null';
    return 'number';
  };

  try {
    skipSpace();
    let keyStart: number | undefined;
    let index: number | undefined;
    for (const segment of segments) {
      keyStart = undefined;
      index = undefined;
      if (typeof segment === 'number') {
        if (text[at] !== '[') return null;
        at++;
        skipSpace();
        if (text[at] === ']') return null;
        for (let i = 0; ; i++) {
          skipSpace();
          if (i === segment) {
            index = i;
            break;
          }
          skipValue();
          skipSpace();
          if (text[at] !== ',') return null;
          at++;
        }
      } else {
        if (text[at] !== '{') return null;
        at++;
        skipSpace();
        if (text[at] === '}') return null;
        for (;;) {
          skipSpace();
          if (text[at] !== '"') return null;
          const start = at;
          const key = readString();
          skipSpace();
          if (text[at] !== ':') return null;
          at++;
          skipSpace();
          if (key === segment) {
            keyStart = start;
            break;
          }
          skipValue();
          skipSpace();
          if (text[at] !== ',') return null;
          at++;
        }
      }
    }
    skipSpace();
    const start = at;
    const kind = kindAt();
    skipValue();
    return {
      kind,
      start,
      end: at,
      ...(keyStart === undefined ? {} : { keyStart }),
      ...(index === undefined ? {} : { index })
    };
  } catch (error) {
    if (error instanceof JsonGone || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The exact text of a node: a number with its digits, a string with its quotes and escapes. */
export function nodeText(text: string, segments: readonly JsonSegment[]): string | null {
  const span = locateNode(text, segments);
  return span ? text.slice(span.start, span.end) : null;
}

/** The new text, read back: refused with the cell's own reason when it would not expand. */
function checked(text: string): JsonEditResult {
  const read = readSqlJson(text);
  if (read.ok) return { ok: true, text };
  return {
    ok: false,
    error: sqlJsonRefusal({ kind: 'unreadable', reason: read.reason }) ?? JSON_INPUT_TEXT
  };
}

/** `text` with the node at `segments` replaced by the JSON text `value`. */
export function setNode(
  text: string,
  segments: readonly JsonSegment[],
  value: string
): JsonEditResult {
  const span = locateNode(text, segments);
  if (!span) return { ok: false, error: NODE_GONE_TEXT };
  return checked(text.slice(0, span.start) + value + text.slice(span.end));
}

/** `text` with the object member at `segments` removed, with one comma and its spaces. */
export function removeMember(text: string, segments: readonly JsonSegment[]): JsonEditResult {
  if (segments.length === 0) return { ok: false, error: ROOT_UNSET_TEXT };
  const span = locateNode(text, segments);
  if (!span) return { ok: false, error: NODE_GONE_TEXT };
  if (span.keyStart === undefined) return { ok: false, error: ARRAY_ITEM_UNSET_TEXT };
  const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
  // A comma after the member goes with it, and the spaces up to the next key.
  let after = span.end;
  while (isSpace(text[after])) after++;
  if (text[after] === ',') {
    after++;
    while (isSpace(text[after])) after++;
    return checked(text.slice(0, span.keyStart) + text.slice(after));
  }
  // The last member: the comma before it goes with it.
  let before = span.keyStart - 1;
  while (isSpace(text[before])) before--;
  if (text[before] === ',') return checked(text.slice(0, before) + text.slice(span.end));
  // The only member: the object stays, empty.
  return checked(text.slice(0, span.keyStart) + text.slice(span.end));
}

/** The kinds of a value the edit bar writes into a node. */
export type JsonInputKind = 'string' | 'number' | 'boolean' | 'null' | 'json';

/**
 * The JSON text of the bar's input. A number is written as typed, so its digits stay exact; `jsonb`
 * cannot hold the character U+0000, so a `jsonb` value refuses it.
 */
export function valueTextOf(kind: JsonInputKind, input: string, jsonb: boolean): JsonEditResult {
  if (kind === 'null') return { ok: true, text: 'null' };
  if (kind === 'boolean') {
    const word = input.trim();
    return word === 'true' || word === 'false'
      ? { ok: true, text: word }
      : { ok: false, error: BOOLEAN_INPUT_TEXT };
  }
  if (kind === 'number') {
    const digits = input.trim();
    return NUMBER.test(digits)
      ? { ok: true, text: digits }
      : { ok: false, error: NUMBER_INPUT_TEXT };
  }
  const text = kind === 'string' ? JSON.stringify(input) : input.trim();
  if (kind === 'json' && !readSqlJson(text).ok) return { ok: false, error: JSON_INPUT_TEXT };
  // The decoded strings: the six characters `\u0000` typed as text are no U+0000.
  if (jsonb && holdsNul(text)) return { ok: false, error: JSONB_NUL_TEXT };
  return { ok: true, text };
}

/**
 * What the bar starts with for a node: its kind and its text (a string decoded). A string with a
 * line break, a tab or another control character starts as JSON, with its escapes: the bar's
 * one-line input drops a line break, so the decoded text would lose it.
 */
export function inputOf(
  text: string,
  segments: readonly JsonSegment[]
): { kind: JsonInputKind; input: string } | null {
  const span = locateNode(text, segments);
  if (!span) return null;
  const source = text.slice(span.start, span.end);
  if (span.kind === 'string') {
    const decoded = JSON.parse(source) as string;
    return holdsControl(decoded)
      ? { kind: 'json', input: source }
      : { kind: 'string', input: decoded };
  }
  if (span.kind === 'object' || span.kind === 'array') return { kind: 'json', input: source };
  if (span.kind === 'null') return { kind: 'null', input: '' };
  return { kind: span.kind, input: source };
}
