/**
 * The calls a script's worker asks for, run on the run's guarded proxy (`dbProxy.ts`), and the
 * cursors and bulk builders the run opened. The host (`scriptHost.ts`) owns the worker and sends
 * the answers. The worker is hostile, so a target or a method outside the script API's surface
 * (`scriptSurface.ts`) and a handle the run did not open are refused here.
 */
import type { BulkStep, ScriptTarget } from './scriptProtocol';
import {
  ADMIN_METHODS,
  BULK_FACTORIES,
  BULK_FIND_METHODS,
  COLLECTION_CURSOR_FACTORIES,
  COLLECTION_METHODS,
  CURSOR_CALLS,
  CURSOR_CHAIN_METHODS,
  DB_CURSOR_FACTORIES,
  DB_METHODS
} from './scriptSurface';
import { fromWire } from './scriptValues';

/** The most handles a run opens, so a loop of opens cannot grow the sidecar's memory. */
const MAX_HANDLES = 10_000;

/** What a call gave: its value, and the options that decode it when it holds BSON bytes. */
export interface ScriptAnswer {
  value: unknown;
  raw?: Record<string, unknown>;
}

type HandleKind = 'cursor' | 'bulk';

interface Handle {
  kind: HandleKind;
  value: object;
}

/** The cursor reads the worker asks for, which cross as BSON bytes when the cursor allows it. */
const RAW_READS = new Set(['next', 'tryNext', 'toArray']);

/**
 * Runs `read` with the driver's `raw` option on `cursor`, which the driver reads per document, so
 * documents come back as BSON bytes. Answers the options the worker decodes them with, or
 * undefined for a cursor with no such options, such as a change stream.
 */
async function readRawly<T>(
  cursor: object,
  read: () => Promise<T>
): Promise<{ value: T; raw?: Record<string, unknown> }> {
  const target = cursor as { deserializationOptions?: Record<string, unknown> | null };
  const options = target.deserializationOptions;
  if (options === null || typeof options !== 'object' || options['raw']) {
    return { value: await read() };
  }
  target.deserializationOptions = { ...options, raw: true };
  try {
    return { value: await read(), raw: options };
  } finally {
    target.deserializationOptions = options;
  }
}

/** `input.db` is the run's guarded `Db` proxy, and every call runs through it. */
export function createScriptCalls(input: { db: object; database: string }) {
  const handles = new Map<number, Handle>();
  /** A handle whose open or chain failed: its error reaches the script at its next call. */
  const failed = new Map<number, unknown>();
  /** The failed handles whose error reached the script. One that never did fails the run. */
  const delivered = new Set<number>();
  const dbs = new Map<string, object>();
  const collections = new Map<string, object>();
  const refuse = (message: string): never => {
    throw new Error(message);
  };

  const dbOf = (name: string): object => {
    if (name === input.database) return input.db;
    let sibling = dbs.get(name);
    if (!sibling) {
      sibling = (input.db as { getSiblingDB(name: string): object }).getSiblingDB(name);
      dbs.set(name, sibling);
    }
    return sibling;
  };

  /** The object a target names, and the methods a message may call on it. */
  const resolve = (target: ScriptTarget): { value: object; methods: ReadonlySet<string> } => {
    switch (target.kind) {
      case 'db':
        return { value: dbOf(target.db), methods: DB_METHODS };
      case 'collection': {
        const key = `${target.db}\u0000${target.collection}`;
        let collection = collections.get(key);
        if (!collection) {
          collection = (dbOf(target.db) as { collection(name: string): object }).collection(
            target.collection
          );
          collections.set(key, collection);
        }
        return { value: collection, methods: COLLECTION_METHODS };
      }
      case 'admin':
        return { value: (input.db as { admin(): object }).admin(), methods: ADMIN_METHODS };
      case 'handle': {
        const error = failed.get(target.id);
        if (error !== undefined) {
          delivered.add(target.id);
          throw error;
        }
        const handle = handles.get(target.id);
        if (!handle) refuse('The query named a cursor it did not open.');
        return { value: handle!.value, methods: CURSOR_CALLS };
      }
    }
  };

  const invoke = (value: object, method: string, args: unknown[]): unknown => {
    const fn = Reflect.get(value, method);
    if (typeof fn !== 'function') refuse(`${method} is not a function`);
    return (fn as (...a: unknown[]) => unknown).apply(value, fromWire(args) as unknown[]);
  };

  /** Whether the run may open a handle of this ID: the ID is new and the count is in bounds. */
  const mayOpen = (id: number): boolean =>
    !handles.has(id) && !failed.has(id) && handles.size + failed.size < MAX_HANDLES;

  const open = (id: number, target: ScriptTarget, method: string, args: unknown[]) => {
    try {
      let kind: HandleKind = 'cursor';
      if (target.kind === 'handle') {
        if (method !== 'clone') refuse(`${method} does not open a cursor`);
      } else if (target.kind === 'collection') {
        if (BULK_FACTORIES.has(method)) kind = 'bulk';
        else if (!COLLECTION_CURSOR_FACTORIES.has(method))
          refuse(`${method} does not open a cursor`);
      } else if (target.kind === 'db') {
        if (!DB_CURSOR_FACTORIES.has(method)) refuse(`${method} does not open a cursor`);
      } else {
        refuse(`${method} does not open a cursor`);
      }
      const value = invoke(resolve(target).value, method, args);
      if (value === null || typeof value !== 'object') refuse(`${method} answered no cursor`);
      handles.set(id, { kind, value: value as object });
    } catch (error) {
      failed.set(id, error);
    }
  };

  const chain = (id: number, method: string, args: unknown[]) => {
    if (failed.has(id)) return;
    const handle = handles.get(id);
    try {
      if (handle?.kind !== 'cursor') refuse('The query named a cursor it did not open.');
      if (!CURSOR_CHAIN_METHODS.has(method)) refuse(`${method} is not a cursor method`);
      // The worker applies the function; the sidecar's cursor learns that the rows changed shape.
      if (method === 'map')
        (handle!.value as { map(fn: (d: unknown) => unknown): unknown }).map((doc) => doc);
      else invoke(handle!.value, method, args);
    } catch (error) {
      failed.set(id, error);
    }
  };

  const call = async (
    target: ScriptTarget,
    method: string,
    args: unknown[]
  ): Promise<ScriptAnswer> => {
    const { value, methods } = resolve(target);
    if (!methods.has(method)) refuse(`${method} is not a function`);
    if (
      (target.kind === 'collection' &&
        (COLLECTION_CURSOR_FACTORIES.has(method) || BULK_FACTORIES.has(method))) ||
      (target.kind === 'db' && DB_CURSOR_FACTORIES.has(method))
    ) {
      refuse(`${method} answers a cursor, not a value`);
    }
    if (target.kind === 'handle' && RAW_READS.has(method)) {
      return readRawly(value, async () => await invoke(value, method, args));
    }
    return { value: await invoke(value, method, args) };
  };

  const batch = async (id: number, max: number): Promise<ScriptAnswer> => {
    const { value } = resolve({ kind: 'handle', id });
    const cursor = value as { next(): Promise<unknown> };
    return readRawly(cursor, async () => {
      const docs: unknown[] = [];
      while (docs.length < max) {
        const doc = await cursor.next();
        if (doc === null) return { docs, done: true };
        docs.push(doc);
      }
      return { docs, done: false };
    });
  };

  const bulk = async (id: number, steps: BulkStep[], options: unknown) => {
    const error = failed.get(id);
    if (error !== undefined) {
      delivered.add(id);
      throw error;
    }
    const handle = handles.get(id);
    if (handle?.kind !== 'bulk') refuse('The query named a bulk builder it did not open.');
    for (const step of steps) {
      let at: object = handle!.value;
      step.forEach(({ method, args }, index) => {
        const allowed =
          index === 0 ? ['insert', 'raw', 'find'].includes(method) : BULK_FIND_METHODS.has(method);
        if (!allowed) refuse(`${method} is not a bulk method`);
        at = invoke(at, method, args) as object;
      });
    }
    return { value: await invoke(handle!.value, 'execute', [options]) };
  };

  /** A failure the script never saw, other than the one of the handle it returned. */
  const unseenFailure = (returnedId: number | undefined): { error: unknown } | undefined => {
    const unseen = [...failed].find(([id]) => !delivered.has(id) && id !== returnedId);
    return unseen && { error: unseen[1] };
  };

  /** The cursor a script returned, or the error that ends the run in its place. */
  const returnedCursor = (id: number): { cursor: object } | { error: unknown } => {
    const error = failed.get(id);
    const returned = handles.get(id);
    if (error !== undefined || !returned || returned.kind !== 'cursor') {
      return { error: error ?? new Error('The query returned a cursor it did not open.') };
    }
    return { cursor: returned.value };
  };

  return { mayOpen, open, chain, call, batch, bulk, unseenFailure, returnedCursor };
}
