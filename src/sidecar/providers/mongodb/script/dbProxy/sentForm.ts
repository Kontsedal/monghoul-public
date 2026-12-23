import { BSON, DBRef, type Db, Double, Int32 } from 'mongodb';

/**
 * A command or pipeline as the driver will send it, built once from the serialized BSON. A value
 * that answers differently on a second read (accessor, `Proxy`, `toBSON`, `Map`) could show the
 * guard one command and send another; the guard judges this copy and the driver sends it.
 * BSON types survive the copy.
 */
export function sentForm(value: unknown, db: Db, options?: unknown): unknown {
  const callOptions =
    options && typeof options === 'object'
      ? (options as { ignoreUndefined?: unknown; serializeFunctions?: unknown })
      : {};
  // A test double of `Db` has no `bsonOptions`; the driver's defaults are false for both.
  const dbOptions: Partial<Db['bsonOptions']> = db.bsonOptions ?? {};
  const bytes = BSON.serialize(
    { v: value },
    {
      checkKeys: false,
      ignoreUndefined: Boolean(callOptions.ignoreUndefined ?? dbOptions.ignoreUndefined),
      serializeFunctions: Boolean(callOptions.serializeFunctions ?? dbOptions.serializeFunctions)
    }
  );
  const copy = BSON.deserialize(bytes, {
    promoteValues: false,
    promoteLongs: false,
    promoteBuffers: false,
    bsonRegExp: true
  });
  return plain(copy['v']);
}

function plain(value: unknown): unknown {
  if (value instanceof Int32) return value.value;
  // A whole number as a JS number would serialize as an integer, so it stays a `Double`.
  if (value instanceof Double) return Number.isInteger(value.value) ? value : value.value;
  if (value instanceof DBRef) {
    // The serializer's DBRef order, which the server reads the same way.
    const doc: Record<string, unknown> = { $ref: value.collection, $id: plain(value.oid) };
    if (value.db != null) doc['$db'] = value.db;
    for (const [key, field] of Object.entries(value.fields)) doc[key] = plain(field);
    return doc;
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const doc: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) doc[key] = plain(field);
    return doc;
  }
  return value;
}
