import type { CollectionOptions, Db } from 'mongodb';
import { createCursorLimits, pipelineCaps, stripPipelineLimits } from './cursorLimits';
import { createAdminProxies } from './dbProxyAdmin';
import {
  COLLECTION_NAMING_DB_METHODS,
  ESCAPES_THE_PROXY,
  refuseProxyEscape
} from './dbProxyBoundary';
import { type CallRun, DB_OPTIONS_INDEX, DB_READ_METHODS, issueCall } from './dbProxyCalls';
import { createCollectionProxies } from './dbProxyCollection';
import type { DbProxyContext, DbProxyOptions, SharedProxyState } from './dbProxyContext';
import { wrapCursor } from './dbProxyCursor';
import { createDbProxyNotes } from './dbProxyNotes';
import type { DbProxyObservations } from './dbProxyObservations';
import { createShellHelpers, SHELL_DB_HELPERS } from './dbProxyShell';
import { sentForm } from './sentForm';
import { DESTRUCTIVE_DB_METHODS, isReadOnlyCommand } from './writeGuard';

export { stripPipelineLimits } from './cursorLimits';
export { wrapCursorBypassLimits } from './dbProxyCursor';
export type { DbProxyObservations } from './dbProxyObservations';

/** `.then` on `db` would make it a thenable and break `return db`. */
const NEVER_A_COLLECTION = new Set(['then', 'catch', 'finally']);

/** Proxy `db`: observe collection calls and inject the abort signal into every method's options. */
export function createDbProxy(
  db: Db,
  signal?: AbortSignal,
  proxyOptions?: DbProxyOptions,
  sharedState?: SharedProxyState
): {
  proxy: Db;
  getCollectionName: () => string | undefined;
  getCollectionSource: () => { database: string; collection: string } | undefined;
  /** Whether a value is what the proxy answered: a cursor, a `toArray` array, a `findOne` document. */
  isAnswer: (value: unknown) => boolean;
  /** Whether a value is a cursor that carries the script's own limit (`cursorLimits.ts`). */
  isUserLimited: (value: unknown) => boolean;
  getObservations: () => DbProxyObservations;
  settlePending: () => Promise<void>;
  closeOpened: () => Promise<void>;
} {
  const bypassLimits = proxyOptions?.bypassLimits === true;
  const writeGuard = proxyOptions?.writeGuard;
  const shared: SharedProxyState = sharedState ?? {
    calledCollections: new Set<string>(),
    calledDatabases: new Set<string>(),
    answers: new WeakSet<object>(),
    pending: new Set<Promise<unknown>>(),
    opened: new Set<{ close(): Promise<void> }>(),
    limits: createCursorLimits(),
    observations: {
      explained: false,
      hasWriteStage: false,
      mayHaveWritten: false,
      operations: [],
      written: [],
      reshaped: false
    }
  };
  const { calledCollections, calledDatabases, answers, pending, opened, limits, observations } =
    shared;
  /** Every driver call goes through `issueCall` with this, so it takes the signal and is held. */
  const run: CallRun = {
    signal,
    pending,
    onWrite: () => {
      observations.mayHaveWritten = true;
      proxyOptions?.onWrite?.();
    }
  };

  const context: DbProxyContext = {
    db,
    options: proxyOptions,
    bypassLimits,
    writeGuard,
    shared,
    run
  };
  const notes = createDbProxyNotes(context);
  const { noteCollection, onChainCall, observePipeline, judgedPipeline } = notes;
  // The collection wrapper hands `proxy` out for `Collection.db`; it runs only after its line below.
  const { guardedResult, boundNoting, openCollection, wrapCollection } = createCollectionProxies(
    context,
    notes,
    () => proxy
  );
  const { adminCommand, adminOf } = createAdminProxies(context);

  const getSiblingDB = (name: string): Db => {
    const open = proxyOptions?.openSiblingDb;
    if (!open) {
      throw new TypeError('db.getSiblingDB() is not available in this execution context.');
    }
    // Its own guard for its own database; `shared` keeps its writes in `settlePending()`.
    return createDbProxy(
      open(name),
      signal,
      { ...proxyOptions, writeGuard: writeGuard?.forDatabase(name) },
      shared
    ).proxy;
  };
  const shellHelper = createShellHelpers(context, { openCollection, adminCommand, getSiblingDB });

  const proxy: Db = new Proxy(db, {
    get(target, prop) {
      if (prop === 'collection') {
        return (name: string, options?: CollectionOptions) => openCollection(name, options);
      }

      /** A database-level pipeline: unwrapped, its `$out` would skip the write guard. */
      if (prop === 'aggregate') {
        return (...args: unknown[]) => {
          args[0] = judgedPipeline(args[0], args[1]);
          observePipeline(args[0], undefined);
          const limited = pipelineCaps(args[0]);
          if (bypassLimits) args[0] = stripPipelineLimits(args[0]);
          const cursor = issueCall(
            run,
            target.aggregate as (...a: unknown[]) => unknown,
            target,
            args,
            DB_OPTIONS_INDEX['aggregate'],
            true
          );
          return cursor && typeof cursor === 'object'
            ? wrapCursor(cursor as object, {
                bypassLimits,
                onChainCall,
                onStageAppended: (stage) => observePipeline([stage], undefined),
                ...(writeGuard ? { sentForm: (value: unknown) => sentForm(value, db) } : {}),
                onOpened: (opening) => opened.add(opening),
                aggregation: true,
                limits,
                limited
              })
            : cursor;
        };
      }

      /** Shell helpers `Db` lacks; the shorthand below would turn them into collections. */
      if (typeof prop === 'string' && SHELL_DB_HELPERS.has(prop)) {
        return shellHelper(prop);
      }

      /** `db.command()` can drop a collection without naming a destructive method. */
      if (prop === 'command' || prop === 'runCursorCommand') {
        const method = Reflect.get(target, prop, target);
        if (typeof method === 'function') {
          return (...args: unknown[]) => {
            if (writeGuard) {
              args[0] = sentForm(args[0], db, args[1]);
              writeGuard.assertCommand(args[0]);
            }
            return guardedResult(
              issueCall(
                run,
                method,
                target,
                args,
                DB_OPTIONS_INDEX[prop],
                isReadOnlyCommand(args[0])
              ),
              `db.${prop}()`
            );
          };
        }
      }

      if (prop === 'admin') {
        return adminOf(target);
      }

      if (writeGuard && typeof prop === 'string') {
        if (DESTRUCTIVE_DB_METHODS.has(prop)) {
          const method = Reflect.get(target, prop, target);
          if (typeof method === 'function') {
            return (...args: unknown[]) => {
              // Only collection-name arguments count, or `setProfilingLevel('all')` would pass.
              const named =
                COLLECTION_NAMING_DB_METHODS.has(prop) && typeof args[0] === 'string'
                  ? args[0]
                  : undefined;
              writeGuard.assert(`db.${prop}()`, named);
              // A user belongs to the server, so any protection on the connection refuses this.
              if (prop === 'removeUser') writeGuard.assertCommand({ dropUser: args[0] });
              return guardedResult(
                issueCall(run, method, target, args, DB_OPTIONS_INDEX[prop], false),
                `db.${prop}()`
              );
            };
          }
        }
      }

      if (typeof prop === 'string' && ESCAPES_THE_PROXY.has(prop)) {
        refuseProxyEscape(`db.${prop}`);
      }

      const value = Reflect.get(target, prop, target);
      if (value !== undefined) {
        return boundNoting(
          value,
          target,
          `db.${String(prop)}()`,
          typeof prop === 'string' ? DB_OPTIONS_INDEX[prop] : undefined,
          typeof prop === 'string' && DB_READ_METHODS.has(prop)
        );
      }

      // The shell's `db.orders` shorthand, only for names `Db` lacks, as in mongosh.
      if (typeof prop !== 'string' || NEVER_A_COLLECTION.has(prop)) return value;
      noteCollection(prop);
      return wrapCollection(target.collection(prop), prop);
    }
  }) as Db;

  const getCollectionName = (): string | undefined => {
    if (calledCollections.size === 1) {
      return calledCollections.values().next().value;
    }
    return undefined;
  };

  /** The one collection called and its database, sibling ones included; else undefined. */
  const getCollectionSource = (): { database: string; collection: string } | undefined => {
    const collection = getCollectionName();
    if (collection === undefined || calledDatabases.size !== 1) return undefined;
    return { database: calledDatabases.values().next().value as string, collection };
  };

  /** Loops, since awaiting one batch can start the next. */
  const settlePending = async (): Promise<void> => {
    while (pending.size > 0) {
      const batch = [...pending];
      pending.clear();
      await Promise.all(batch);
    }
  };

  /**
   * Close every opened cursor and change stream; a failed close is ignored. A cursor the run's
   * signal already ended is `killed`: the driver is sending its `killCursors`, and a second
   * `close` would end the cursor's session first and lose that command, leaving the cursor open
   * on the server.
   */
  const closeOpened = async (): Promise<void> => {
    const all = [...opened].filter((cursor) => {
      const state = cursor as { closed?: unknown; killed?: unknown };
      return state.closed !== true && state.killed !== true;
    });
    opened.clear();
    await Promise.allSettled(all.map((cursor) => Promise.resolve().then(() => cursor.close())));
  };

  return {
    proxy,
    getCollectionName,
    getCollectionSource,
    isAnswer: (value: unknown) => !!value && typeof value === 'object' && answers.has(value),
    isUserLimited: limits.has,
    getObservations: () => ({ ...observations }),
    settlePending,
    closeOpened
  };
}
