/**
 * What a script may hold of the driver: a collection wrapped with the guard, the signal and the
 * notes, and each driver result as the script gets it.
 */
import {
  AbstractCursor,
  ChangeStream,
  Collection,
  type CollectionOptions,
  type Db,
  type FindOptions
} from 'mongodb';
import { limitCaps, pipelineCaps, stripPipelineLimits } from './cursorLimits';
import { boundToTarget, ESCAPES_THE_PROXY, refuseProxyEscape, sealHandle } from './dbProxyBoundary';
import {
  COLLECTION_OPTIONS_INDEX,
  COLLECTION_READ_METHODS,
  holdPending,
  issueCall
} from './dbProxyCalls';
import type { DbProxyContext } from './dbProxyContext';
import { wrapCursor } from './dbProxyCursor';
import type { DbProxyNotes } from './dbProxyNotes';
import { sentForm } from './sentForm';
import { assertNotAShellProjection } from './shellProjection';
import { projectionPicksFields } from './sourceDocuments';
import { DESTRUCTIVE_COLLECTION_METHODS } from './writeGuard';

export function createCollectionProxies(
  { db, bypassLimits, writeGuard, shared, run }: DbProxyContext,
  notes: DbProxyNotes,
  /** The wrapped `Db`, which a collection answers for its own `db`. */
  wrappedDb: () => Db
) {
  const { answers, opened, limits } = shared;
  const {
    noteCollection,
    noteReshape,
    onChainCall,
    observePipeline,
    noteOperation,
    recordWritten,
    noteWrite,
    judgedPipeline
  } = notes;

  /**
   * A driver result as the script may hold it. A cursor or change stream is recorded, because an
   * unexhausted one would stay open on the pooled client, and `closeOpened` closes it. It is
   * sealed, because it holds a raw handle. A `Collection`, such as `createCollection` resolves
   * to, is wrapped like `db.orders`.
   */
  const guardedResult = (value: unknown, reached: string): unknown => {
    if (value instanceof Promise) {
      const guarded = value.then((settled) => guardedResult(settled, reached));
      holdPending(run, guarded);
      return guarded;
    }
    if (value instanceof AbstractCursor || value instanceof ChangeStream) {
      opened.add(value);
      return sealHandle(value, reached, (sealed) => {
        if (typeof (sealed as { close?: unknown }).close === 'function') {
          opened.add(sealed as { close(): Promise<void> });
        }
      });
    }
    if (value instanceof Collection) return wrapReturnedCollection(value);
    if (Array.isArray(value) && value.some((item) => item instanceof Collection)) {
      return value.map((item) => guardedResult(item, reached));
    }
    return value;
  };
  /** A method issued through `issueCall`, and its result guarded. */
  const boundNoting = (
    value: unknown,
    target: object,
    reached: string,
    optionsAt: number | undefined,
    reads: boolean
  ): unknown => {
    if (typeof boundToTarget(value, target) !== 'function') return value;
    return (...args: unknown[]) =>
      guardedResult(
        issueCall(run, value as (...a: unknown[]) => unknown, target, args, optionsAt, reads),
        reached
      );
  };

  const isBulkBuilder = (method: string) =>
    method === 'initializeOrderedBulkOp' || method === 'initializeUnorderedBulkOp';

  /** A bulk builder writes in `execute()`, so that call gets the signal and is awaited too. */
  const holdBulkExecute = (builder: unknown, collectionName: string): unknown => {
    const execute = (builder as { execute?: unknown } | null)?.execute;
    if (typeof execute !== 'function') return builder;
    (builder as { execute: (options?: object) => unknown }).execute = (options?: object) => {
      recordWritten(db.databaseName, collectionName);
      return issueCall(
        run,
        execute as (...a: unknown[]) => unknown,
        builder as object,
        [options],
        0,
        false
      );
    };
    return builder;
  };

  const wrapCollection = (collection: ReturnType<Db['collection']>, collectionName: string) => {
    return new Proxy(collection, {
      get(target, prop) {
        // `client` and `s` are not functions, so check them before the lookup
        // (`ESCAPES_THE_PROXY`).
        if (typeof prop === 'string' && ESCAPES_THE_PROXY.has(prop)) {
          refuseProxyEscape(`db.${collectionName}.${prop}`);
        }
        // `Collection.db` is the raw, unguarded `Db` (driver 7.6). Hand back this wrapped one.
        if (prop === 'db') return wrappedDb();
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function' || typeof prop !== 'string') return value;

        /** Refused at the get, covering methods the wrapper never sees, such as `drop`. */
        if (writeGuard && DESTRUCTIVE_COLLECTION_METHODS.has(prop)) {
          return (...args: unknown[]) => {
            writeGuard.assert(prop, collectionName);
            noteOperation(prop);
            noteWrite(prop, collectionName);
            const result = issueCall(
              run,
              value as (...a: unknown[]) => unknown,
              target,
              args,
              COLLECTION_OPTIONS_INDEX[prop],
              false
            );
            // The bulk-op initializers return a builder; `holdBulkExecute` reaches its `execute()`.
            if (isBulkBuilder(prop)) return holdBulkExecute(result, collectionName);
            // `rename` resolves to a raw `Collection`.
            return guardedResult(result, `db.${collectionName}.${prop}()`);
          };
        }

        const optIdx = COLLECTION_OPTIONS_INDEX[prop];
        // The cursor of find and aggregate is observed, and with bypassLimits stripped.
        const isCursorFactory = prop === 'find' || prop === 'aggregate';
        if (isBulkBuilder(prop)) {
          return (...args: unknown[]) => {
            noteOperation(prop);
            const builder = (value as (...a: unknown[]) => unknown).apply(target, args);
            return holdBulkExecute(builder, collectionName);
          };
        }
        // Bound, or the driver's own `this.s` reads hit the refusal. See `boundToTarget`.
        const reached = `db.${collectionName}.${prop}()`;
        const reads = COLLECTION_READ_METHODS.has(prop);
        if (optIdx === undefined && !isCursorFactory) {
          return boundNoting(value, target, reached, undefined, reads);
        }
        // `findOne` is in METHOD_OPTIONS_INDEX, so it reaches the wrapper below.
        return (...args: unknown[]) => {
          noteOperation(prop);
          noteWrite(prop, collectionName);
          let limited = false;
          if (prop === 'aggregate') {
            // The driver gets a copy: a stage changed after the call is not run.
            args[0] = judgedPipeline(args[0], args[1]);
            observePipeline(args[0], collectionName);
            limited = pipelineCaps(args[0]);
            if (bypassLimits) args[0] = stripPipelineLimits(args[0]);
          }
          if (prop === 'find' || prop === 'findOne') {
            assertNotAShellProjection(prop, args[1]);
            // A projection that computes, slices or renames reshapes the rows.
            const projection = (args[1] as { projection?: unknown } | undefined)?.projection;
            if (projection !== undefined && !projectionPicksFields(projection)) noteReshape();
          }
          if (prop === 'find') {
            const options = args[1] as Pick<FindOptions, 'limit' | 'skip'> | undefined;
            if (options && typeof options === 'object' && !Array.isArray(options)) {
              if (options.limit !== undefined || options.skip !== undefined) {
                // Only `limit` is a cap; `skip` is still stripped below.
                limited = limitCaps(options.limit);
                /** Options-bag `limit` and `skip` are stripped too; copy the user's bag. */
                if (bypassLimits) {
                  const { limit: _limit, skip: _skip, ...rest } = options;
                  args[1] = rest;
                }
              }
            }
          }
          const result = issueCall(run, value, target, args, optIdx, reads);
          if (isCursorFactory && result && typeof result === 'object') {
            return wrapCursor(result, {
              bypassLimits,
              onChainCall,
              onStageAppended: (stage) => observePipeline([stage], collectionName),
              ...(writeGuard ? { sentForm: (value: unknown) => sentForm(value, db) } : {}),
              onReshape: noteReshape,
              aggregation: prop === 'aggregate',
              answers,
              limits,
              limited,
              onOpened: (cursor) => opened.add(cursor)
            });
          }
          // The document `findOne` resolves to is an answer; this reaction runs before the code's.
          if (prop === 'findOne' && result instanceof Promise) {
            void result.then(
              (doc) => {
                if (doc && typeof doc === 'object') answers.add(doc);
              },
              () => {}
            );
            return result;
          }
          return guardedResult(result, reached);
        };
      }
    });
  };

  const openCollection = (name: string, options?: CollectionOptions) => {
    noteCollection(name);
    return wrapCollection(db.collection(name, options), name);
  };
  /** A `Collection` the driver returned, which names a collection of this database. */
  const wrapReturnedCollection = (collection: Collection): unknown => {
    if (collection.dbName !== db.databaseName) {
      refuseProxyEscape(`a collection of ${collection.dbName}`);
    }
    noteCollection(collection.collectionName);
    return wrapCollection(collection, collection.collectionName);
  };

  return { guardedResult, boundNoting, openCollection, wrapCollection };
}
