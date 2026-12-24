/**
 * The worker's stand-ins for `db`, a collection, a cursor and a bulk builder. They hold no driver
 * object: a call becomes a message (`scriptProtocol.ts`), and the sidecar runs it through the
 * guarded proxy. A method that answers a cursor at once, such as `find`, opens a handle with no
 * await, so the script's chains stay synchronous. Its failure, such as a refused write stage,
 * reaches the script at the handle's next awaited call.
 */
import { refuseProxyEscape } from '../dbProxy/dbProxyBoundary';
import { assertNotAShellProjection } from '../dbProxy/shellProjection';
import type { BulkStep, ScriptTarget, WorkerToHost } from './scriptProtocol';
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
import { toWire } from './scriptValues';

/** How the stand-ins reach the sidecar. */
export interface ScriptPort {
  /** Sends a message that has no answer. */
  post(message: WorkerToHost): void;
  /** Sends an awaited message and answers its reply's value, or throws its error. */
  call(message: DistributiveOmit<WorkerToHost & { seq: number }, 'seq'>): Promise<unknown>;
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/** `.then` on `db` would make it a thenable and break `return db`. */
const NEVER_A_COLLECTION = new Set(['then', 'catch', 'finally']);
const ESCAPES = new Set(['client', 's']);

export interface ScriptStubs {
  db: object;
  /** The handle of a cursor stand-in, and how many `map` functions it applies in the worker. */
  handleOf(value: unknown): { id: number; maps: number } | undefined;
  /** Whether a value is what a database call answered: a cursor, a `toArray` array, a document. */
  isAnswer(value: unknown): boolean;
  /** Applies a returned cursor's `map` functions to documents the sidecar read. */
  applyMaps(id: number, docs: unknown[]): unknown[];
}

export function createScriptStubs(port: ScriptPort, database: string): ScriptStubs {
  let nextHandle = 1;
  const handles = new WeakMap<object, { id: number; maps: Array<(doc: unknown) => unknown> }>();
  const byId = new Map<number, Array<(doc: unknown) => unknown>>();
  const answers = new WeakSet<object>();
  const dbs = new Map<string, object>();

  const call = (target: ScriptTarget, method: string, args: unknown[]) =>
    port.call({ t: 'call', target, method, args: args.map((a) => toWire(a)) });

  const answered = <T>(value: T): T => {
    if (value !== null && typeof value === 'object') answers.add(value);
    return value;
  };

  function open(target: ScriptTarget, method: string, args: unknown[]): object {
    const id = nextHandle++;
    port.post({ t: 'open', id, target, method, args: args.map((a) => toWire(a)) });
    return method.startsWith('initialize') ? bulkStub(id) : cursorStub(id, args, [], method);
  }

  function cursorStub(
    id: number,
    openArgs: unknown[],
    inherited: Array<(doc: unknown) => unknown>,
    method: string
  ): object {
    const maps = [...inherited];
    byId.set(id, maps);
    // The pipeline as the script last saw it: a push onto it changes nothing the server runs.
    const pipeline = method === 'aggregate' && Array.isArray(openArgs[0]) ? [...openArgs[0]] : [];
    let closed = false;
    let events: Record<string | symbol, unknown> | undefined;
    const target: ScriptTarget = { kind: 'handle', id };
    const apply = (doc: unknown) => maps.reduce((value, fn) => fn(value), doc);
    const batch = (max: number) =>
      port.call({ t: 'batch', id, max }) as Promise<{ docs: unknown[]; done: boolean }>;
    /**
     * The cursor's documents for `for await` and `forEach`: batches that grow from 100 to 5,000,
     * each asked for while the script works through the one before.
     */
    async function* documents(): AsyncGenerator<unknown> {
      // A change stream answers each change as it comes, so it is read one at a time.
      if (method === 'watch') {
        for (;;) {
          const { docs, done } = await batch(1);
          for (const doc of docs) yield apply(doc);
          if (done) return;
        }
      }
      let size = 100;
      let next = batch(size);
      for (;;) {
        const { docs, done } = await next;
        if (!done) {
          size = Math.min(size * 4, 5000);
          next = batch(size);
          // A script that stops reading early leaves this read unawaited.
          next.catch(() => {});
        }
        for (const doc of docs) yield apply(doc);
        if (done) return;
      }
    }

    const stub: Record<string | symbol, unknown> = {};
    const proxy: object = new Proxy(stub, {
      get(_target, prop) {
        if (prop === Symbol.asyncIterator) {
          return documents;
        }
        if (typeof prop !== 'string') return undefined;
        if (ESCAPES.has(prop)) refuseProxyEscape(`cursor.${prop}`);
        if (prop === 'pipeline') return [...pipeline];
        if (prop === 'closed' || prop === 'killed') return closed;
        if (prop === 'stream') {
          // The driver's `stream()` takes no options, so a `transform` passed to it does nothing.
          return () => eventsOf(documents, 'data');
        }
        if (prop === 'on' || prop === 'once' || prop === 'addListener') {
          // A change stream's `change` events, read in the worker one change at a time.
          events ??= eventsOf(documents, method === 'watch' ? 'change' : 'data');
          const add = events[prop] as (event: string, listener: unknown) => unknown;
          return (event: string, listener: (value: unknown) => void) => {
            add(event, listener);
            return proxy;
          };
        }
        if (prop === 'map') {
          return (fn: (doc: unknown) => unknown) => {
            if (typeof fn !== 'function') throw new TypeError('map takes a function');
            maps.push(fn);
            port.post({ t: 'chain', id, method: 'map', args: [] });
            return proxy;
          };
        }
        if (prop === 'clone') {
          return () => {
            const cloneId = nextHandle++;
            port.post({ t: 'open', id: cloneId, target, method: 'clone', args: [] });
            return answered(cursorStub(cloneId, [pipeline], maps, method));
          };
        }
        if (prop === 'forEach') {
          return async (fn: (doc: unknown) => unknown) => {
            for await (const doc of documents()) {
              if ((await fn(doc)) === false) return;
            }
          };
        }
        if (CURSOR_CHAIN_METHODS.has(prop)) {
          return (...args: unknown[]) => {
            if (prop === 'addStage' || prop === 'out' || prop === 'match' || prop === 'group') {
              pipeline.push(prop === 'addStage' ? args[0] : { [`$${prop}`]: args[0] });
            }
            port.post({ t: 'chain', id, method: prop, args: args.map((a) => toWire(a)) });
            return proxy;
          };
        }
        if (CURSOR_CALLS.has(prop)) {
          return async (...args: unknown[]) => {
            const value = await call(target, prop, args);
            if (prop === 'close') closed = true;
            if (prop === 'toArray' && Array.isArray(value)) return answered(value.map(apply));
            if ((prop === 'next' || prop === 'tryNext') && value !== null) return apply(value);
            return value;
          };
        }
        return undefined;
      }
    });
    handles.set(proxy, { id, maps });
    return answered(proxy);
  }

  /**
   * A readable source with the events a script listens to: `event` for each item, then `end` and
   * `close`, or `error`. Reading starts with the first `event` listener. It is also async iterable.
   */
  function eventsOf(
    read: () => AsyncGenerator<unknown>,
    event: string
  ): Record<string | symbol, unknown> {
    const listeners = new Map<string, Array<{ fn: (value?: unknown) => void; once: boolean }>>();
    let started = false;
    const emit = (name: string, value?: unknown) => {
      const list = listeners.get(name) ?? [];
      listeners.set(
        name,
        list.filter((entry) => !entry.once)
      );
      for (const entry of list) entry.fn(value);
      return list.length > 0;
    };
    const start = () => {
      if (started) return;
      started = true;
      void (async () => {
        try {
          for await (const item of read()) emit(event, item);
          emit('end');
          emit('close');
        } catch (error) {
          if (!emit('error', error)) throw error;
        }
      })();
    };
    const source: Record<string | symbol, unknown> = {};
    const add = (once: boolean) => (name: string, fn: (value?: unknown) => void) => {
      const list = listeners.get(name) ?? [];
      list.push({ fn, once });
      listeners.set(name, list);
      if (name === event) start();
      return source;
    };
    source['on'] = add(false);
    source['once'] = add(true);
    source['addListener'] = add(false);
    source[Symbol.asyncIterator] = read;
    source['pipe'] = () => {
      throw new Error('A stream cannot be piped in a query. Use for await or on(event).');
    };
    return source;
  }

  function bulkStub(id: number): object {
    const steps: BulkStep[] = [];
    const record = (step: BulkStep[number][]) => steps.push(step);
    const builder: Record<string, unknown> = {
      get length() {
        return steps.length;
      },
      insert(doc: unknown) {
        record([{ method: 'insert', args: [toWire(doc)] }]);
        return builder;
      },
      raw(op: unknown) {
        record([{ method: 'raw', args: [toWire(op)] }]);
        return builder;
      },
      find(selector: unknown) {
        const step: BulkStep = [{ method: 'find', args: [toWire(selector)] }];
        record(step);
        const operators: Record<string, unknown> = {};
        for (const method of BULK_FIND_METHODS) {
          operators[method] = (...args: unknown[]) => {
            step.push({ method, args: args.map((a) => toWire(a)) });
            const chains = ['upsert', 'collation', 'arrayFilters', 'hint'].includes(method);
            return chains ? operators : builder;
          };
        }
        return operators;
      },
      execute: async (options?: unknown) =>
        port.call({ t: 'bulk', id, steps, options: toWire(options) })
    };
    return builder;
  }

  function collectionStub(dbName: string, name: string): object {
    const target: ScriptTarget = { kind: 'collection', db: dbName, collection: name };
    const fields: Record<string, unknown> = {
      collectionName: name,
      dbName,
      namespace: `${dbName}.${name}`
    };
    return new Proxy(fields, {
      get(_fields, prop) {
        if (typeof prop !== 'string') return undefined;
        if (ESCAPES.has(prop)) refuseProxyEscape(`db.${name}.${prop}`);
        if (prop in fields) return fields[prop];
        if (prop === 'db') return dbStub(dbName);
        if (COLLECTION_CURSOR_FACTORIES.has(prop) || BULK_FACTORIES.has(prop)) {
          return (...args: unknown[]) => {
            // Thrown at the call, as the proxy throws it.
            if (prop === 'find') assertNotAShellProjection('find', args[1]);
            return open(target, prop, args);
          };
        }
        if (!COLLECTION_METHODS.has(prop)) return undefined;
        return async (...args: unknown[]) => {
          if (prop === 'findOne') assertNotAShellProjection('findOne', args[1]);
          const value = await call(target, prop, args);
          return prop === 'findOne' ? answered(value) : value;
        };
      }
    });
  }

  function adminStub(): object {
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined;
          if (ESCAPES.has(prop)) refuseProxyEscape(`db.admin().${prop}`);
          if (!ADMIN_METHODS.has(prop)) return undefined;
          return (...args: unknown[]) => call({ kind: 'admin' }, prop, args);
        }
      }
    );
  }

  function dbStub(dbName: string): object {
    const known = dbs.get(dbName);
    if (known) return known;
    const target: ScriptTarget = { kind: 'db', db: dbName };
    const stub = new Proxy(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined;
          if (ESCAPES.has(prop)) refuseProxyEscape(`db.${prop}`);
          switch (prop) {
            case 'databaseName':
              return dbName;
            case 'getName':
              return () => dbName;
            case 'getSiblingDB':
              return (other: string) => dbStub(String(other));
            case 'collection':
            case 'getCollection':
              return (name: string) => collectionStub(dbName, String(name));
            case 'admin':
              return () => adminStub();
          }
          if (DB_CURSOR_FACTORIES.has(prop))
            return (...args: unknown[]) => open(target, prop, args);
          if (DB_METHODS.has(prop)) return (...args: unknown[]) => call(target, prop, args);
          // The shell's `db.orders` shorthand, only for names `Db` lacks, as in mongosh.
          if (NEVER_A_COLLECTION.has(prop)) return undefined;
          return collectionStub(dbName, prop);
        }
      }
    );
    dbs.set(dbName, stub);
    return stub;
  }

  return {
    db: dbStub(database),
    handleOf(value) {
      if (value === null || typeof value !== 'object') return undefined;
      const known = handles.get(value);
      return known ? { id: known.id, maps: known.maps.length } : undefined;
    },
    isAnswer: (value) => value !== null && typeof value === 'object' && answers.has(value),
    applyMaps(id, docs) {
      const maps = byId.get(id) ?? [];
      return docs.map((doc) => maps.reduce((value, fn) => fn(value), doc));
    }
  };
}
