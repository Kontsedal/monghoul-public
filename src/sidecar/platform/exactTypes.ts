/**
 * The exact types a result's relaxed value loses.
 *
 * The stored value stays byte for byte what v1 stores; a sparse list names each value the text
 * loses, for edit and copy: `double`, `negZero`, `long`, `undefined` and `literalKey`. Int32,
 * Double and small Longs are marked only for a cursor read unpromoted (`readCursorRaw`), promoted
 * back as the driver would.
 */

import type { ExactTypeMark } from '@shared/types';
import { bsonRoundTrip, isBsonValue, isRecordLike } from '../providers/mongodb/client/bsonTagKey';
import { isPlainObject, mongoUtils } from '../providers/mongodb/client/mongoSerialization';

/** Past this many marks the list is dropped and the result says so. */
export const MAX_EXACT_TYPES = 10_000;

/** The driver's bound for promoting a Long to a number (bson `JS_INT_MAX_LONG`, 2^53). */
const JS_INT_MAX = 2n ** 53n;

/** From the class, so a document's field named `_bsontype` does not count. */
const bsonType = (value: unknown): string | undefined =>
  isBsonValue(value) ? value._bsontype : undefined;

const promotable = (digits: string): boolean => {
  const value = BigInt(digits);
  return value <= JS_INT_MAX && value >= -JS_INT_MAX;
};

/** `undefined` past `MAX_EXACT_TYPES`. `raw` means unpromoted documents. */
export function collectExactTypes(value: unknown, raw = false): ExactTypeMark[] | undefined {
  const marks: ExactTypeMark[] = [];
  let overflow = false;
  const mark = (entry: ExactTypeMark) => {
    if (marks.length >= MAX_EXACT_TYPES) {
      overflow = true;
      return;
    }
    marks.push(entry);
  };
  /** `kept`: every object on the path is one `preserveInt64` enters, so a big Long stays exact. */
  const walk = (current: unknown, path: (string | number)[], kept: boolean) => {
    if (overflow) return;
    if (current === undefined) {
      if (path.length > 0) mark({ path, type: 'undefined' });
      return;
    }
    const type = bsonType(current);
    if (type === 'Double') {
      const number = (current as { value: number }).value;
      if (Object.is(number, -0)) mark({ path, type: 'negZero' });
      else if (Number.isInteger(number)) mark({ path, type: 'double' });
      return;
    }
    if (typeof current === 'number') {
      if (Object.is(current, -0)) mark({ path, type: 'negZero' });
      return;
    }
    if (type === 'Long') {
      // The text shows a number for a small Long the driver promotes, and for any Long the int64
      // walk cannot reach; the mark carries the digits the number may have rounded.
      const digits = String(current);
      if ((raw && promotable(digits)) || !kept) mark({ path, type: 'long', value: digits });
      return;
    }
    if (type !== undefined) return;
    if (Array.isArray(current)) {
      for (const [index, item] of current.entries()) walk(item, [...path, index], kept);
      return;
    }
    if (isRecordLike(current)) {
      const keys = Object.keys(current);
      if (keys.length === 1 && keys[0]!.startsWith('$')) mark({ path, type: 'literalKey' });
      const childKept = kept && isPlainObject(current);
      for (const key of keys) walk(current[key], [...path, key], childKept);
    }
  };
  walk(value, [], true);
  return overflow ? undefined : marks;
}

/** A document as the driver's default promotion hands it out: a BSON round trip with defaults. */
const promoteDocument = (doc: unknown): unknown => (isRecordLike(doc) ? bsonRoundTrip(doc) : doc);

/** The v1 stored value and its marks; `raw` documents are promoted back first. */
export function serializeResultExact(
  result: unknown,
  raw = false
): {
  value: unknown;
  exactTypes?: ExactTypeMark[];
  exactTypesTruncated?: true;
} {
  const promoted = raw && Array.isArray(result) ? result.map(promoteDocument) : result;
  const value = mongoUtils.serializeResult(promoted);
  const marks = collectExactTypes(result, raw);
  if (marks === undefined) return { value, exactTypesTruncated: true };
  return marks.length > 0 ? { value, exactTypes: marks } : { value };
}

/** The deserialization options a cursor carries when the script set none of its own. */
const DEFAULT_PROMOTION: Record<string, unknown> = {
  useBigInt64: false,
  promoteValues: true,
  promoteBuffers: false,
  promoteLongs: true,
  bsonRegExp: false,
  raw: false
};

/**
 * Turn promotion off on an unread returned cursor with default options and no `map`, so it keeps
 * Int32, Double and Long. The driver reads these options per document (driver 7.6); tests pin it.
 */
export function readCursorRaw(cursor: unknown): boolean {
  if (cursor === null || typeof cursor !== 'object') return false;
  const target = cursor as {
    initialized?: boolean;
    transform?: unknown;
    deserializationOptions?: Record<string, unknown>;
  };
  if (target.initialized !== false || target.transform != null) return false;
  const options = target.deserializationOptions;
  if (options === null || typeof options !== 'object') return false;
  for (const [key, expected] of Object.entries(DEFAULT_PROMOTION)) {
    if (options[key] !== expected) return false;
  }
  const fieldsAsRaw = options['fieldsAsRaw'];
  if (fieldsAsRaw != null && Object.keys(fieldsAsRaw as object).length > 0) return false;
  target.deserializationOptions = { ...options, promoteValues: false };
  return true;
}
