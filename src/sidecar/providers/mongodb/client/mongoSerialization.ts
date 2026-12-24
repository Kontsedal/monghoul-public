import type { Long } from './bson';
import { isBsonValue, serializeEjson } from './bsonTagKey';

/** The members that tell a driver `Collection` or `Db` apart from a result document. */
interface DriverHandle {
  collectionName?: unknown;
  databaseName?: unknown;
  s?: { namespace?: unknown; client?: unknown };
}

/** A script's result as Extended JSON: the shape is whatever the user's script returned. */
// biome-ignore lint/suspicious/noExplicitAny: JSON of a user's script result, which callers read into
type SerializedResult = any;

/**
 * Normalizes MongoDB driver objects (Collection, Db, etc.) that contain circular references
 * into plain serializable objects before EJSON serialization.
 */
const normalizeDriverResult = (value: unknown): unknown => {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  const result = value as DriverHandle;

  // MongoDB Collection object: has collectionName, s.namespace, and circular db/client refs
  if (result.collectionName && result.s?.namespace) {
    return { ok: 1, collectionName: result.collectionName };
  }

  // MongoDB Db object: has databaseName and circular client refs
  if (result.databaseName && result.s?.client) {
    return { ok: 1, databaseName: result.databaseName };
  }

  return result;
};

/** A `{}`-style object, as opposed to a BSON class instance the serializer has its own shape for. */
export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Put back the int64s that relaxed Extended JSON rounded off: `9223372036854775807` would reach the
 * renderer as `9223372036854776000`, and `documentCodegen` builds Edit and Delete filters from what
 * the renderer holds, so a rounded Long `_id` matches nothing and a Long field saves as a rounded
 * double. Canonical mode would tag every number, so this serializes relaxed and restores the one
 * type it loses.
 */
const preserveInt64 = (original: unknown, serialized: unknown): unknown => {
  // `_bsontype`, not `instanceof Long`: bson's Timestamp EXTENDS Long, and rewriting one as
  // `{$numberLong}` would turn every timestamp in a result into a meaningless integer. The class
  // check comes first, because a document may have a field named `_bsontype`.
  if (isBsonValue(original) && original._bsontype === 'Long') {
    return { $numberLong: (original as Long).toString() };
  }
  if (Array.isArray(original) && Array.isArray(serialized)) {
    return original.map((item, index) => preserveInt64(item, serialized[index]));
  }
  // Only plain objects are walked: a Date or an ObjectId is an object too, and its serialized
  // form (`{$date}`, `{$oid}`) has nothing in it to line up against.
  if (isPlainObject(original) && isPlainObject(serialized)) {
    const repaired: Record<string, unknown> = { ...serialized };
    for (const key of Object.keys(serialized)) {
      if (key in original) repaired[key] = preserveInt64(original[key], serialized[key]);
    }
    return repaired;
  }
  return serialized;
};

/**
 * Serializes MongoDB query results into Extended JSON v2 format
 * Uses MongoDB's standard Extended JSON format for BSON type preservation
 */
const serializeResult = (result: unknown): SerializedResult => {
  const normalized = normalizeDriverResult(result);
  try {
    return preserveInt64(normalized, serializeEjson(normalized, { relaxed: true }));
  } catch {
    // Fallback for any other circular structure we didn't anticipate
    return { ok: 1 };
  }
};

/**
 * Strips query response for logging - aggressively limits array length, preserves document structure
 * Max size: ~5KB, max array items: 3, max depth: 3, max object keys: 50, max string length: 500
 */
const stripQueryResponse = (
  result: unknown,
  maxSize = 5000,
  maxArrayItems = 3,
  maxDepth = 3,
  maxObjectKeys = 50,
  currentDepth = 0
): SerializedResult => {
  if (currentDepth >= maxDepth) {
    return '[Max depth reached]';
  }

  if (result === null || result === undefined) {
    return result;
  }

  // Handle arrays - strip aggressively
  if (Array.isArray(result)) {
    if (result.length > maxArrayItems) {
      return [
        ...result
          .slice(0, maxArrayItems)
          .map((item) =>
            stripQueryResponse(
              item,
              maxSize,
              maxArrayItems,
              maxDepth,
              maxObjectKeys,
              currentDepth + 1
            )
          ),
        `[${result.length - maxArrayItems} more items...]`
      ];
    }
    return result.map((item) =>
      stripQueryResponse(item, maxSize, maxArrayItems, maxDepth, maxObjectKeys, currentDepth + 1)
    );
  }

  // Handle objects - preserve more structure
  if (typeof result === 'object') {
    const entries = Object.entries(result);

    // Limit number of object keys (but allow more than arrays)
    const limitedEntries = entries.slice(0, maxObjectKeys);
    const hasMoreKeys = entries.length > maxObjectKeys;

    const stripped: Record<string, unknown> = {};
    let totalSize = 0;

    for (const [key, value] of limitedEntries) {
      if (totalSize > maxSize) {
        stripped['...'] = '[More keys truncated]';
        break;
      }

      const strippedValue = stripQueryResponse(
        value,
        maxSize,
        maxArrayItems,
        maxDepth,
        maxObjectKeys,
        currentDepth + 1
      );
      const keySize = JSON.stringify({ [key]: strippedValue }).length;

      if (totalSize + keySize > maxSize) {
        stripped['...'] = '[Response too large, truncated]';
        break;
      }

      stripped[key] = strippedValue;
      totalSize += keySize;
    }

    if (hasMoreKeys && !stripped['...']) {
      stripped['...'] = `[${entries.length - maxObjectKeys} more keys...]`;
    }

    return stripped;
  }

  // Handle primitives - allow longer strings in documents
  if (typeof result === 'string' && result.length > 500) {
    return `${result.substring(0, 500)}...[truncated]`;
  }

  return result;
};

export const mongoUtils = {
  serializeResult,
  stripQueryResponse
};
