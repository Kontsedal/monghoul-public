/**
 * A document may hold a field named `_bsontype`: MongoDB stores it like any other field. The `bson`
 * library reads that key as a type tag on any object, so `EJSON.serialize`, `BSON.serialize` and
 * `BSON.calculateObjectSize` throw on a document that has it. The functions here call the library
 * as it is. Only when that throws and a plain object of the value has the key do they run it on a
 * copy where the key has another name of the same length, then give the key its name back.
 */
import { BSON, EJSON } from './bson';

const TAG = '_bsontype';

/** Every bson class carries this symbol. A document with a `_bsontype` field does not. */
const BSON_VERSION = Symbol.for('@@mdb.bson.version');

/** A BSON class instance from either copy of bson, known by its class and not by its keys. */
export const isBsonValue = (value: unknown): value is { readonly _bsontype: string } => {
  if (value === null || typeof value !== 'object') return false;
  const record = value as { _bsontype?: unknown; [BSON_VERSION]?: unknown };
  return record[BSON_VERSION] !== undefined && typeof record._bsontype === 'string';
};

/** A plain object of any realm, since sandbox objects have another `Object.prototype`. */
export const isRecordLike = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
};

/** Whether a plain object in the value, at any depth, has its own `_bsontype` key. */
const hasTagKey = (value: unknown, seen = new Set<object>()): boolean => {
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  if (Array.isArray(value)) {
    seen.add(value);
    return value.some((item) => hasTagKey(item, seen));
  }
  if (!isRecordLike(value)) return false;
  seen.add(value);
  if (Object.hasOwn(value, TAG)) return true;
  return Object.values(value).some((item) => hasTagKey(item, seen));
};

/** A name of the tag's length that the object does not use. */
const standInFor = (record: Record<string, unknown>): string => {
  for (let code = 0; ; code++) {
    const name = `_bsonty${code.toString(36).padStart(2, '0')}`;
    if (!Object.hasOwn(record, name)) return name;
  }
};

/**
 * A copy of the plain objects and arrays of the value, with each `_bsontype` key renamed, and the
 * function that names it `_bsontype` again in what the library made of the copy.
 */
const renameTagKeys = (value: unknown): { copy: unknown; restore: (out: unknown) => unknown } => {
  const renamed = new Map<object, string>();
  const path = new Set<object>();
  const copyOf = (current: unknown): unknown => {
    if (current === null || typeof current !== 'object') return current;
    const isArray = Array.isArray(current);
    if (!isArray && !isRecordLike(current)) return current;
    // A cycle stays a cycle in the copy's shape, so the library reports it as before.
    if (path.has(current)) return current;
    path.add(current);
    try {
      if (isArray) return current.map(copyOf);
      const record = current as Record<string, unknown>;
      const standIn = Object.hasOwn(record, TAG) ? standInFor(record) : undefined;
      const copy: Record<string, unknown> = {};
      for (const key of Object.keys(record)) {
        const name = key === TAG && standIn !== undefined ? standIn : key;
        Object.defineProperty(copy, name, {
          value: copyOf(record[key]),
          enumerable: true,
          writable: true,
          configurable: true
        });
      }
      if (standIn !== undefined) renamed.set(copy, standIn);
      return copy;
    } finally {
      path.delete(current);
    }
  };
  const copy = copyOf(value);
  const restore = (from: unknown, out: unknown): unknown => {
    if (Array.isArray(from) && Array.isArray(out)) {
      return out.map((item, index) => restore(from[index], item));
    }
    if (!isRecordLike(from) || !isRecordLike(out)) return out;
    const standIn = renamed.get(from);
    const restored: Record<string, unknown> = {};
    for (const key of Object.keys(out)) {
      const name = key === standIn ? TAG : key;
      Object.defineProperty(restored, name, {
        value: restore(from[key], out[key]),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return restored;
  };
  return { copy, restore: (out) => restore(copy, out) };
};

/** `EJSON.serialize` that reads a `_bsontype` key of a plain object as a field. */
export function serializeEjson(value: unknown, options: { relaxed: boolean }): unknown {
  try {
    return EJSON.serialize(value, options);
  } catch (error) {
    if (!hasTagKey(value)) throw error;
  }
  const { copy, restore } = renameTagKeys(value);
  return restore(EJSON.serialize(copy, options));
}

/** A document through `BSON.serialize` and `BSON.deserialize` with the default options. */
export function bsonRoundTrip(document: Record<string, unknown>): Record<string, unknown> {
  try {
    return BSON.deserialize(BSON.serialize(document));
  } catch (error) {
    if (!hasTagKey(document)) throw error;
  }
  const { copy, restore } = renameTagKeys(document);
  const out = BSON.deserialize(BSON.serialize(copy as Record<string, unknown>));
  return restore(out) as Record<string, unknown>;
}

/** `BSON.calculateObjectSize`. The stand-in name has the tag's length, so the size is exact. */
export function bsonSize(document: Record<string, unknown>): number {
  try {
    return BSON.calculateObjectSize(document);
  } catch (error) {
    if (!hasTagKey(document)) throw error;
  }
  return BSON.calculateObjectSize(renameTagKeys(document).copy as Record<string, unknown>);
}
