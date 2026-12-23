/**
 * The lines of an Import keys file: a pure parser of one line into the header, a key, the summary
 * or an invalid line. It never throws, and a bad line names its reason only, never its text.
 *
 * - Bytes are exact: `{ text }` must be well formed (a lone surrogate would turn into U+FFFD), and
 *   `{ base64 }` must be canonical, so the bytes read back are the bytes the export read.
 * - `ttlMs` is read from the line's own token, so a value past 2^53 is not rounded; one above
 *   2^63 - 1 is refused, and 0 is a key that had run out.
 * - A value is checked as the server would take it, before anything is sent: a hash, list, set or
 *   zset needs a part, a score must be a number, a stream's IDs must rise, and JSON must parse.
 */
import { isRedisScore } from '@shared/providers/redis/redisChangePlans';
import { REDIS_EXPORT_TYPES, type RedisExportType } from '@shared/providers/redis/redisKeysExport';

/** A key's value with its bytes decoded, by its type. */
type RedisImportValue =
  | { type: 'string' | 'json'; bytes: Uint8Array }
  | { type: 'hash'; fields: [Uint8Array, Uint8Array][] }
  | { type: 'list' | 'set'; items: Uint8Array[] }
  | { type: 'zset'; members: [Uint8Array, string][] }
  | { type: 'stream'; entries: { id: string; fields: [Uint8Array, Uint8Array][] }[] };

export interface RedisImportRecord {
  key: Uint8Array;
  /** The PEXPIRE milliseconds as text, or null for no expiry. */
  ttlMs: string | null;
  value: RedisImportValue;
}

type RedisImportInvalid =
  'json' | 'shape' | 'bytes' | 'type' | 'ttl' | 'empty' | 'score' | 'entryId' | 'document';

export type RedisImportLine =
  // The header and the summary are as the file wrote them: a reader checks each field it uses.
  | { kind: 'header'; header: Readonly<Record<string, unknown>> }
  | { kind: 'summary'; summary: Readonly<Record<string, unknown>> }
  | { kind: 'key'; record: RedisImportRecord }
  | { kind: 'expired' }
  | { kind: 'invalid'; reason: RedisImportInvalid };

class Invalid extends Error {
  readonly reason: RedisImportInvalid;
  constructor(reason: RedisImportInvalid) {
    super(reason);
    this.reason = reason;
  }
}

/** A parsed JSON object, with the members the file's lines may have. */
type JsonObject = { [member: string]: unknown } & {
  text?: unknown;
  base64?: unknown;
  id?: unknown;
  fields?: unknown;
  items?: unknown;
  members?: unknown;
  entries?: unknown;
  summary?: unknown;
  type?: unknown;
  ttlMs?: unknown;
  key?: unknown;
  value?: unknown;
};

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const encoder = new TextEncoder();

/** One `{ text }` or `{ base64 }` member as its exact bytes. */
function bytesOf(value: unknown): Uint8Array {
  if (!isObject(value)) throw new Invalid('bytes');
  const keys = Object.keys(value);
  if (keys.length !== 1) throw new Invalid('bytes');
  if (typeof value.text === 'string') {
    if (!value.text.isWellFormed()) throw new Invalid('bytes');
    return encoder.encode(value.text);
  }
  if (typeof value.base64 === 'string') {
    const bytes = Buffer.from(value.base64, 'base64');
    if (bytes.toString('base64') !== value.base64) throw new Invalid('bytes');
    return new Uint8Array(bytes);
  }
  throw new Invalid('bytes');
}

const pairOf = (value: unknown): [Uint8Array, Uint8Array] => {
  if (!Array.isArray(value) || value.length !== 2) throw new Invalid('shape');
  return [bytesOf(value[0]), bytesOf(value[1])];
};

const listOf = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw new Invalid('shape');
  if (value.length === 0) throw new Invalid('empty');
  return value;
};

const ENTRY_ID = /^(\d{1,20})-(\d{1,20})$/;
const U64 = 2n ** 64n;

/** A stream's entries: IDs that rise, below 2^64 and never 0-0, each with a field pair. */
function entriesOf(value: unknown): { id: string; fields: [Uint8Array, Uint8Array][] }[] {
  if (!Array.isArray(value)) throw new Invalid('shape');
  let last: [bigint, bigint] = [0n, 0n];
  return value.map((entry) => {
    if (!isObject(entry) || typeof entry.id !== 'string') throw new Invalid('shape');
    const parts = ENTRY_ID.exec(entry.id);
    if (!parts) throw new Invalid('entryId');
    const id: [bigint, bigint] = [BigInt(parts[1] ?? '0'), BigInt(parts[2] ?? '0')];
    const rises = id[0] > last[0] || (id[0] === last[0] && id[1] > last[1]);
    if (id[0] >= U64 || id[1] >= U64 || !rises) throw new Invalid('entryId');
    last = id;
    const fields = listOf(entry.fields).map(pairOf);
    return { id: entry.id, fields };
  });
}

/** The value of a key line by its type. */
function importValueOf(type: RedisExportType, value: unknown): RedisImportValue {
  switch (type) {
    case 'string':
      return { type, bytes: bytesOf(value) };
    case 'json': {
      const bytes = bytesOf(value);
      try {
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        // A bad document would fail at EXEC, after a replace had deleted the old key.
        throw new Invalid('document');
      }
      return { type, bytes };
    }
    case 'hash':
      if (!isObject(value)) throw new Invalid('shape');
      return { type, fields: listOf(value.fields).map(pairOf) };
    case 'list':
      if (!isObject(value)) throw new Invalid('shape');
      return { type, items: listOf(value.items).map(bytesOf) };
    case 'set':
      if (!isObject(value)) throw new Invalid('shape');
      return { type, items: listOf(value.members).map(bytesOf) };
    case 'zset':
      if (!isObject(value)) throw new Invalid('shape');
      return {
        type,
        members: listOf(value.members).map((pair): [Uint8Array, string] => {
          if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[1] !== 'string') {
            throw new Invalid('shape');
          }
          if (!isRedisScore(pair[1])) throw new Invalid('score');
          return [bytesOf(pair[0]), pair[1]];
        })
      };
    case 'stream':
      if (!isObject(value)) throw new Invalid('shape');
      return { type, entries: entriesOf(value.entries) };
  }
}

/** The line's own `ttlMs` token, so a long value keeps every digit. */
const TTL_TOKEN = /"ttlMs":(null|0|[1-9][0-9]*)[,}]/;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
/** PEXPIRE takes up to 2^63 - 1; the token goes out as text, so no digit is lost. */
const MAX_TTL = 2n ** 63n - 1n;

/** One line of the file. Blank lines are the reader's to skip. */
export function parseImportLine(text: string): RedisImportLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: 'invalid', reason: 'json' };
  }
  if (!isObject(parsed)) return { kind: 'invalid', reason: 'shape' };
  if ('monghoulRedisKeys' in parsed) return { kind: 'header', header: parsed };
  if (isObject(parsed.summary)) return { kind: 'summary', summary: parsed.summary };
  try {
    const type = parsed.type;
    if (typeof type !== 'string' || !(REDIS_EXPORT_TYPES as readonly string[]).includes(type)) {
      throw new Invalid('type');
    }
    const token = TTL_TOKEN.exec(text)?.[1];
    if (token === undefined) throw new Invalid('ttl');
    if (token !== 'null' && BigInt(token) > MAX_TTL) throw new Invalid('ttl');
    // Up to 2^53 - 1 the parsed number and the token must be the same value; past it the
    // number is rounded, and the token is the line's own.
    const exact = token === 'null' || BigInt(token) <= MAX_SAFE;
    if (token === 'null' ? parsed.ttlMs !== null : exact && parsed.ttlMs !== Number(token)) {
      throw new Invalid('ttl');
    }
    const key = bytesOf(parsed.key);
    const value = importValueOf(type as RedisExportType, parsed.value);
    // PEXPIRE 0 would delete the key: it had run out when the file was made.
    if (token === '0') return { kind: 'expired' };
    return { kind: 'key', record: { key, ttlMs: token === 'null' ? null : token, value } };
  } catch (error) {
    if (error instanceof Invalid) return { kind: 'invalid', reason: error.reason };
    return { kind: 'invalid', reason: 'shape' };
  }
}
