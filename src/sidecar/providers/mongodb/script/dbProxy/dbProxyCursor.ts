/**
 * The query proxy's cursor wrapper: it reports chain calls and appended stages, and refuses the
 * cursor's routes out of the proxy.
 */
import { type CursorLimits, limitCaps, pipelineCaps } from './cursorLimits';
import { ESCAPES_THE_PROXY, refuseProxyEscape } from './dbProxyBoundary';
import { projectionPicksFields, reshapingCursorMethod } from './sourceDocuments';

/** Cursor chain methods the proxy reports back to the execution service. */
export type ObservedChainMethod = 'limit' | 'skip' | 'explain';

const OBSERVED_CHAIN_METHODS = new Set<string>(['limit', 'skip', 'explain']);

interface CursorWrapOptions {
  /** Turn `.limit()` / `.skip()` into chainable no-ops. */
  bypassLimits?: boolean;
  /** Called whenever the user's code invokes one of the observed chain methods. */
  onChainCall?: (method: ObservedChainMethod) => void;
  /** A stage appended after inspection: `.out()` and `.addStage({ $merge })` can add a write. */
  onStageAppended?: (stage: unknown) => void;
  /** A `map`, or a stage builder that changes what a document is. */
  onReshape?: () => void;
  /** The cursor is an aggregation cursor: its `project` appends a `$project` stage. */
  aggregation?: boolean;
  /** The driver's copy of an appended stage and of `pipeline`, so nothing changes after judging. */
  sentForm?: (value: unknown) => unknown;
  /** Called with each cursor this wraps, a clone included, so the run's end can close it. */
  onOpened?: (cursor: { close(): Promise<void> }) => void;
  /** The cursor and its `toArray` arrays join this set. */
  answers?: WeakSet<object>;
  /** Records which wrapped cursors carry the script's own limit (`cursorLimits.ts`). */
  limits?: CursorLimits;
  /** The cursor was made with the script's own limit: a `limit` option or a `$limit` stage. */
  limited?: boolean;
}

/**
 * The driver's copy: new stage objects and deep `$out` and `$merge` values; BSON values stay
 * shared.
 */
export function copyPipeline(pipeline: unknown): unknown {
  if (!Array.isArray(pipeline)) return pipeline;
  return pipeline.map((stage) => {
    if (!stage || typeof stage !== 'object' || Array.isArray(stage)) return stage;
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(stage)) {
      copy[key] = key === '$out' || key === '$merge' ? deepCopy(value) : value;
    }
    return copy;
  });
}

function deepCopy(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/** Only the two that can write; `.limit()` and `.skip()` are observed elsewhere. */
const STAGE_APPENDING_METHODS: Record<string, (arg: unknown) => unknown> = {
  out: (arg) => ({ $out: arg }),
  addStage: (arg) => arg
};

/**
 * Report `.limit()`, `.skip()` and `.explain()`; with `bypassLimits` the first two are no-ops.
 * Observing the cursor, not the text, so a commented `.limit(` cannot uncap a query.
 */
export function wrapCursor<C extends object>(cursor: C, options: CursorWrapOptions = {}): C {
  const { bypassLimits = false, onChainCall, onStageAppended, onReshape, answers } = options;
  const aggregation = options.aggregation === true;
  if (typeof (cursor as { close?: unknown }).close === 'function') {
    options.onOpened?.(cursor as unknown as { close(): Promise<void> });
  }
  const wrapped = new Proxy(cursor, {
    get(target, prop, receiver) {
      // `get client()` is a route out (`ESCAPES_THE_PROXY`).
      if (typeof prop === 'string' && ESCAPES_THE_PROXY.has(prop)) {
        refuseProxyEscape(`cursor.${prop}`);
      }
      if (prop === 'pipeline' && options.sentForm) {
        return options.sentForm(Reflect.get(target, prop, target));
      }
      if (onStageAppended && typeof prop === 'string' && prop in STAGE_APPENDING_METHODS) {
        const method = Reflect.get(target, prop, target);
        // Only aggregation cursors have `.out`.
        if (typeof method === 'function') {
          const toStage = STAGE_APPENDING_METHODS[prop]!;
          return (...args: unknown[]) => {
            if (options.sentForm) args[0] = options.sentForm(args[0]);
            const stage = toStage(args[0]);
            onStageAppended(stage);
            const result = (method as (...a: unknown[]) => unknown).apply(target, args);
            if (!bypassLimits && pipelineCaps([stage])) options.limits?.set(receiver, true);
            return result === target ? receiver : result;
          };
        }
      }
      if (typeof prop === 'string' && OBSERVED_CHAIN_METHODS.has(prop)) {
        const observed = prop as ObservedChainMethod;
        if (bypassLimits && observed !== 'explain') {
          // No-op; return the proxy itself so chaining keeps working.
          return () => {
            onChainCall?.(observed);
            return receiver;
          };
        }
        const method = Reflect.get(target, prop, target);
        if (typeof method !== 'function') return method;
        return (...args: unknown[]) => {
          onChainCall?.(observed);
          const result = (method as (...a: unknown[]) => unknown).apply(target, args);
          // An aggregation cursor's `limit` appends a `$limit` stage, which a later call keeps.
          if (observed === 'limit') {
            const caps = limitCaps(args[0]);
            if (caps || !aggregation) options.limits?.set(receiver, caps);
          }
          return result === target ? receiver : result;
        };
      }
      const value = Reflect.get(target, prop, target);
      if (typeof value === 'function') {
        const reshapes = (args: unknown[]): boolean =>
          typeof prop === 'string' &&
          (reshapingCursorMethod(prop, aggregation) ||
            (prop === 'project' && !aggregation && !projectionPicksFields(args[0])));
        // Re-wrap a returned cursor, so later chain calls are still seen.
        return (...args: unknown[]) => {
          if (onReshape && reshapes(args)) onReshape();
          const result = (value as (...a: unknown[]) => unknown).apply(target, args);
          if (result === target) return receiver;
          if (answers && prop === 'toArray' && result instanceof Promise) {
            void result.then(
              (docs) => {
                if (docs && typeof docs === 'object') answers.add(docs);
              },
              () => {}
            );
          }
          // A clone is a new cursor whose `.client` would escape, so wrap it with these options.
          if (prop === 'clone' && result && typeof result === 'object') {
            return wrapCursor(result as object, {
              ...options,
              limited: options.limits?.has(receiver) === true
            });
          }
          return result;
        };
      }
      return value;
    }
  });
  answers?.add(wrapped);
  if (options.limited && !bypassLimits) options.limits?.set(wrapped, true);
  return wrapped;
}

/** `wrapCursor` with limits bypassed and nothing observed — the streaming-export shape. */
export function wrapCursorBypassLimits<C extends object>(cursor: C): C {
  return wrapCursor(cursor, { bypassLimits: true });
}
