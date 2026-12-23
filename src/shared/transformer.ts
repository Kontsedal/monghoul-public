// A small tRPC data transformer that round-trips Dates and nothing else, so the client bundle stays
// small. The traversal copies lazily: it returns the original references when no Date is found,
// so a large plain-JSON payload (such as EJSON query results) allocates almost nothing.
//
// A document may have a field named `__date`. An object whose one key is `__date` or `__plain`
// crosses inside `{__plain: …}`, so the other side reads it as an object and never as a Date.

const DK = '__date';
const PK = '__plain';

/** An object the other side would read as one of the transformer's own wrappers. */
const looksLikeWrapper = (obj: Record<string, unknown>): boolean =>
  (Object.hasOwn(obj, DK) || Object.hasOwn(obj, PK)) && Object.keys(obj).length === 1;

function serialize(value: unknown): unknown {
  if (value instanceof Date) {
    return { [DK]: value.toISOString() };
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return lazyMapArray(value, serialize);
  }
  const obj = value as Record<string, unknown>;
  const mapped = lazyMapObject(obj, serialize);
  return looksLikeWrapper(obj) ? { [PK]: mapped } : mapped;
}

function deserialize(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return lazyMapArray(value, deserialize);
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj[DK] === 'string' && Object.keys(obj).length === 1) {
    return new Date(obj[DK] as string);
  }
  const inner = obj[PK];
  if (
    inner !== null &&
    typeof inner === 'object' &&
    !Array.isArray(inner) &&
    looksLikeWrapper(obj)
  ) {
    return lazyMapObject(inner as Record<string, unknown>, deserialize);
  }
  return lazyMapObject(obj, deserialize);
}

function lazyMapArray(arr: unknown[], fn: (v: unknown) => unknown): unknown[] {
  let copy: unknown[] | null = null;
  for (let i = 0; i < arr.length; i++) {
    const mapped = fn(arr[i]);
    if (mapped !== arr[i] && !copy) {
      copy = arr.slice(0, i);
    }
    if (copy) copy.push(mapped);
  }
  return copy ?? arr;
}

function lazyMapObject(
  obj: Record<string, unknown>,
  fn: (v: unknown) => unknown
): Record<string, unknown> {
  const keys = Object.keys(obj);
  let copy: Record<string, unknown> | null = null;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    const mapped = fn(obj[k]);
    if (mapped !== obj[k] && !copy) {
      copy = {};
      for (let j = 0; j < i; j++) copy[keys[j]!] = obj[keys[j]!];
    }
    if (copy) copy[k] = mapped;
  }
  return copy ?? obj;
}

export const transformer = { serialize, deserialize };
