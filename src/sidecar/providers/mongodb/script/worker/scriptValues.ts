/**
 * How a value crosses between a script's worker and the sidecar. `postMessage` copies by structured
 * clone, which keeps `undefined`, `-0`, a `Date`, a typed array and a cycle, but drops every class.
 * So a value that needs more than the clone crosses as a mark, and comes back as the receiving
 * realm's own class.
 *
 * A mark is a `Map` with one entry: its key names the kind, its value holds the data. Only a mark
 * crosses as a `Map`, because a `Map` in a value crosses as a mark of its own. So no document can
 * read as a mark, whatever its keys: a document is a plain object or an array, never a `Map`. The
 * kinds:
 *
 * - `oid`: an `ObjectId`, as its hex string. It is the most common BSON value, and EJSON costs more.
 * - `bson`: any other BSON value, as canonical Extended JSON of `{ v: value }`.
 * - `script`: an object the script built, in its own realm, as its fields. It comes back as an
 *   object of another realm, as it was when scripts ran in the sidecar: the result serializer
 *   reads a realm's plain object and a script's object apart, so an exact Long stays exact in one
 *   and keeps its v1 text in the other.
 * - `class`: a driver result class a script calls methods on, as `[name, fields]`
 *   (`scriptResults.ts`).
 * - `map` and `set`: a `Map` or a `Set` of the value, as its entries.
 *
 * A function or a symbol does not cross: it is left out, as the driver's serializer leaves it out.
 * A function where the server runs JavaScript, such as `$where`, crosses as its source
 * (`scriptFunctions.ts`). A plain object or an array crosses as itself, walked for marks, so a
 * document pays no more than one prototype check per object.
 */

import { types } from 'node:util';
import vm from 'node:vm';
import { BSON, ObjectId } from '../../client/bson';
import { isBsonValue } from '../../client/bsonTagKey';
import { functionAsCode, serverFunctionPlace } from './scriptFunctions';
import { CROSSING_CLASSES, classFields, rebuildClass } from './scriptResults';

type MarkKind = 'oid' | 'bson' | 'script' | 'class' | 'map' | 'set';

/** A crossing mark: one entry, its kind and its data. */
type Mark = Map<MarkKind, unknown>;

function mark(kind: MarkKind, data: unknown): Mark {
  const made: Mark = new Map();
  made.set(kind, data);
  return made;
}

/** A plain object of this realm, or one with no prototype. */
function isPlainHere(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** An object of the script's realm: a plain object whose prototype is another realm's. */
function isScriptRealmObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto !== null && proto !== Object.prototype && Object.getPrototypeOf(proto) === null;
}

let foreignObject: (() => Record<string, unknown>) | undefined;
/** A new plain object of a realm of its own, made once and reused for every script object. */
function newScriptObject(): Record<string, unknown> {
  foreignObject ??= vm.runInNewContext('() => ({})') as () => Record<string, unknown>;
  return foreignObject();
}

/** The built-in kinds the structured clone copies as themselves, read across realms. */
const CLONEABLE_TAGS = new Set([
  '[object Date]',
  '[object RegExp]',
  '[object ArrayBuffer]',
  '[object Error]'
]);

/** The objects the structured clone copies as themselves. Any other class crosses as its fields. */
function isCloneable(value: object): boolean {
  return ArrayBuffer.isView(value) || CLONEABLE_TAGS.has(Object.prototype.toString.call(value));
}

/**
 * The form of `value` that `postMessage` can copy. Arrays and plain objects are walked; a cycle
 * stays a cycle. A `Date`, a `RegExp`, a typed array or an `Error` is left to the structured
 * clone. `parentKey` is the key `value` sits under.
 */
export function toWire(
  value: unknown,
  seen = new Map<object, unknown>(),
  parentKey?: string
): unknown {
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value === null || typeof value !== 'object') return value;
  const known = seen.get(value);
  if (known !== undefined) return known;
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) out[i] = toWire(value[i], seen);
    return out;
  }
  if (isPlainHere(value)) return fieldsToWire(value, {}, seen, parentKey);
  if (isBsonValue(value)) {
    if (value._bsontype === 'ObjectId') {
      return mark('oid', (value as ObjectId).toHexString());
    }
    return mark('bson', BSON.EJSON.stringify({ v: value }, { relaxed: false }));
  }
  if (types.isMap(value)) {
    const entries: unknown[] = [];
    const out = mark('map', entries);
    seen.set(value, out);
    for (const entry of value as Map<unknown, unknown>) entries.push(toWire(entry, seen));
    return out;
  }
  if (types.isSet(value)) {
    const items: unknown[] = [];
    const out = mark('set', items);
    seen.set(value, out);
    for (const item of value as Set<unknown>) items.push(toWire(item, seen));
    return out;
  }
  if (isCloneable(value)) return value;
  const className = (value as { constructor?: { name?: unknown } }).constructor?.name;
  if (typeof className === 'string' && CROSSING_CLASSES.has(className)) {
    return mark('class', [className, toWire(classFields(className, value), seen)]);
  }
  if (isScriptRealmObject(value)) {
    const fields: Record<string, unknown> = {};
    const out = mark('script', fields);
    seen.set(value, out);
    fieldsToWire(value, fields, seen, parentKey);
    return out;
  }
  // Another class crosses as its fields.
  return fieldsToWire(value, {}, seen, parentKey);
}

/** The own fields of `value`, put in `out`, which stands for `value` in a cycle. */
function fieldsToWire(
  value: object,
  out: Record<string, unknown>,
  seen: Map<object, unknown>,
  parentKey: string | undefined
): unknown {
  if (!seen.has(value)) seen.set(value, out);
  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const item = record[key];
    if (typeof item === 'function') {
      const place = serverFunctionPlace(record, key, parentKey);
      if (place !== undefined) {
        out[key] = toWire(functionAsCode(place, item as (...args: unknown[]) => unknown), seen);
      }
      continue;
    }
    if (typeof item === 'symbol') continue;
    out[key] = toWire(item, seen, key);
  }
  return out;
}

/** The text of a crossing this side cannot read: only a hostile worker sends one. */
const UNREADABLE_TEXT =
  'A value crossed between the query and the app in a form the app does not read.';

/**
 * The value `toWire` sent, with each mark made in this realm's classes. Arrays and plain objects
 * are decoded in place. Throws on a mark it cannot read.
 */
export function fromWire(value: unknown, seen = new Map<object, unknown>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  const known = seen.get(value);
  if (known !== undefined) return known;
  if (value instanceof Map) return markFromWire(value, seen);
  if (Array.isArray(value)) {
    seen.set(value, value);
    for (let i = 0; i < value.length; i++) value[i] = fromWire(value[i], seen);
    return value;
  }
  if (!isPlainHere(value)) return value;
  seen.set(value, value);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) record[key] = fromWire(record[key], seen);
  return value;
}

function markFromWire(wire: Map<unknown, unknown>, seen: Map<object, unknown>): unknown {
  if (wire.size !== 1) throw new Error(UNREADABLE_TEXT);
  // The common case first, with no iterator.
  const oid = wire.get('oid');
  if (typeof oid === 'string') return ObjectId.createFromHexString(oid);
  const kind = wire.keys().next().value;
  const data = wire.get(kind);
  switch (kind) {
    case 'oid':
      if (typeof data !== 'string') break;
      return ObjectId.createFromHexString(data);
    case 'bson':
      if (typeof data !== 'string') break;
      return (BSON.EJSON.parse(data, { relaxed: false }) as { v: unknown }).v;
    case 'script': {
      if (data === null || typeof data !== 'object' || !isPlainHere(data)) break;
      const made = newScriptObject();
      seen.set(wire, made);
      for (const [key, item] of Object.entries(data)) made[key] = fromWire(item, seen);
      return made;
    }
    case 'class': {
      if (!Array.isArray(data) || typeof data[0] !== 'string' || !CROSSING_CLASSES.has(data[0])) {
        break;
      }
      const fields = fromWire(data[1], seen);
      return rebuildClass(data[0], (fields ?? {}) as Record<string, unknown>);
    }
    case 'map': {
      if (!Array.isArray(data)) break;
      const made = new Map<unknown, unknown>();
      seen.set(wire, made);
      for (const entry of data) {
        const pair = fromWire(entry, seen);
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error(UNREADABLE_TEXT);
        made.set(pair[0], pair[1]);
      }
      return made;
    }
    case 'set': {
      if (!Array.isArray(data)) break;
      const made = new Set<unknown>();
      seen.set(wire, made);
      for (const item of data) made.add(fromWire(item, seen));
      return made;
    }
  }
  throw new Error(UNREADABLE_TEXT);
}

/** An error as it crosses: its class name, its text and the driver's fields a script reads. */
export interface WireError {
  name: string;
  message: string;
  /** `code`, `codeName`, `errorLabels`, `errInfo`, `writeErrors` and the like, as data. */
  fields: Record<string, unknown>;
}

const ERROR_FIELDS = [
  'code',
  'codeName',
  'errorLabels',
  'errInfo',
  'errorResponse',
  'writeErrors',
  'writeConcernError',
  'result',
  'keyPattern',
  'keyValue'
];

export function errorToWire(error: unknown): WireError {
  if (!(error instanceof Error) && (error === null || typeof error !== 'object')) {
    return { name: 'Error', message: String(error), fields: {} };
  }
  const source = error as Error & Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const key of ERROR_FIELDS) {
    try {
      if (source[key] !== undefined) fields[key] = toWire(source[key]);
    } catch {
      // A field that cannot cross is left out; the error's name and text still do.
    }
  }
  return {
    name: typeof source.name === 'string' ? source.name : 'Error',
    message: typeof source.message === 'string' ? source.message : String(error),
    fields
  };
}

/** An `Error` of this realm that carries the crossed error's name, text and fields. */
export function errorFromWire(wire: WireError): Error {
  const error = new Error(wire.message);
  error.name = wire.name;
  Object.assign(error, fromWire(wire.fields));
  return error;
}
