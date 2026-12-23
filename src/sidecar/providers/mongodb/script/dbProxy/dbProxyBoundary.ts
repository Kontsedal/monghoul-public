/**
 * The boundary rules of the db proxy (`dbProxy.ts`): which driver properties hand out an
 * unguarded handle, which guarded `Db` methods name a collection, and how a driver method is
 * bound so the driver's own reads stay inside it.
 */

/**
 * Properties that hand back a driver handle no proxy here wraps. All are public on the driver
 * (mongodb 7.6.0): `Db` declares `readonly client: MongoClient`, `Collection` sets `this.client =
 * db.client` and keeps the raw `Db` at `this.s.db`, and `AbstractCursor` has `get client()`. Such a
 * handle skips the write guard, the abort signal, the scope check and observation, so
 * `db.orders.client.db(n).collection(n).deleteMany({})` is the same hole as `db.client`. Refused at
 * every boundary (`Db`, collection, cursor, the `db.admin()` handle, `sealHandle`) and for every
 * query, not only a protected one.
 * `getSiblingDB` is the supported way to another database.
 */
export const ESCAPES_THE_PROXY = new Set(['client', 's']);

/** The guarded `Db` methods whose first argument names a collection. */
export const COLLECTION_NAMING_DB_METHODS = new Set([
  'dropCollection',
  'createCollection',
  'renameCollection',
  'createIndex'
]);

/**
 * Hand back a driver method bound to the raw object, never the proxy. Otherwise `this` is the
 * proxy, the driver's own reads of `this.s` and `this.client` (in `resolveOptions`) hit the
 * `ESCAPES_THE_PROXY` refusal, and `db.stats()`, `db.watch()` or `listIndexes()` would break. Bound
 * to `target`, the refusal only sees a property the user named.
 */
export function boundToTarget<T extends object>(value: unknown, target: T): unknown {
  if (typeof value !== 'function') return value;
  return (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(target, args);
}

/**
 * The fields of a cursor or change stream that hold a raw handle in driver 7.9: `parent` on the
 * `listCollections`, `listIndexes` and `watch` results, `db` on a `runCursorCommand` cursor.
 */
const HANDLE_ESCAPES = new Set([...ESCAPES_THE_PROXY, 'parent', 'db']);

/**
 * A cursor or change stream that the proxy does not wrap, with its raw handles refused. Its
 * methods run on the real object. A call that returns the object, as a chained `batchSize` does,
 * returns the sealed one. A returned cursor, such as a clone, is sealed too, and `onSealed` is
 * told of it.
 */
export function sealHandle<T extends object>(
  handle: T,
  reached: string,
  onSealed?: (sealed: object) => void
): T {
  const sealed: T = new Proxy(handle, {
    get(target, prop) {
      if (typeof prop === 'string' && HANDLE_ESCAPES.has(prop)) {
        refuseProxyEscape(`${reached}.${prop}`);
      }
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = (value as (...a: unknown[]) => unknown).apply(target, args);
        if (result === target) return sealed;
        if (holdsRawHandle(result)) {
          onSealed?.(result);
          return sealHandle(result, reached, onSealed);
        }
        return result;
      };
    }
  });
  return sealed;
}

/** A synchronous result that is a driver object with a raw handle on it. */
function holdsRawHandle(value: unknown): value is object {
  if (!value || typeof value !== 'object' || value instanceof Promise) return false;
  for (const field of HANDLE_ESCAPES) if (field in value) return true;
  return false;
}

/** Refuse one of `ESCAPES_THE_PROXY`, naming the spelling the user actually wrote. */
export function refuseProxyEscape(reached: string): never {
  throw new Error(
    `${reached} is not available inside a query, because a handle taken from it would skip ` +
      'write protection and cancellation. Use db.getSiblingDB(name) to reach another database.'
  );
}
