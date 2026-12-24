/**
 * The messages between a MongoDB script's worker and the sidecar. The worker holds no driver
 * object: every database call crosses as one of these, and the sidecar runs it through the guarded
 * proxy (`dbProxy.ts`). The sidecar treats the worker as hostile, so `parseScriptMessage` checks
 * every message's shape before anything acts on it.
 *
 * Values in `args`, `value` and `docs` are in `toWire` form (`scriptValues.ts`).
 */
import type { QueryLogEntry } from '@shared/types';
import type { WireError } from './scriptValues';

/** What a call runs on: a database, a collection, the admin handle or a handle the run opened. */
export type ScriptTarget =
  | { kind: 'db'; db: string }
  | { kind: 'collection'; db: string; collection: string }
  | { kind: 'admin' }
  | { kind: 'handle'; id: number };

/** What the worker sends. */
export type WorkerToHost =
  /** The worker loaded its libraries and waits for `start`. */
  | { t: 'ready' }
  /** A method that returns a cursor, a change stream or a bulk builder; `id` names the new handle. */
  | { t: 'open'; id: number; target: ScriptTarget; method: string; args: unknown[] }
  /** A method of a handle that changes it and returns it, such as a cursor's `sort`. */
  | { t: 'chain'; id: number; method: string; args: unknown[] }
  /** An awaited call; the answer is a `reply` with the same `seq`. */
  | { t: 'call'; seq: number; target: ScriptTarget; method: string; args: unknown[] }
  /** A cursor's next documents, at most `max`; the answer's `value` is `{ docs, done }`. */
  | { t: 'batch'; seq: number; id: number; max: number }
  /** A bulk builder's recorded steps, run and then executed; the answer is the result. */
  | { t: 'bulk'; seq: number; id: number; steps: BulkStep[]; options: unknown }
  | { t: 'log'; entry: QueryLogEntry }
  /**
   * The script ended. `handle` when it returned a handle, with the number of `map` functions the
   * worker still applies; else `value`. `answer`: the value is what a database call answered.
   */
  | {
      t: 'done';
      value?: unknown;
      handle?: number;
      maps?: number;
      answer: boolean;
    }
  | { t: 'failed'; error: WireError }
  /** The answer to `mapped`: the documents with the worker's `map` functions applied. */
  | { t: 'mapped'; docs: unknown[] };

/** One recorded call on a bulk builder: a path of methods from the builder, such as `find().updateOne()`. */
export type BulkStep = Array<{ method: string; args: unknown[] }>;

/** What the sidecar sends. */
export type HostToWorker =
  /** Run this code. A worker runs one script and is never used again. */
  | { t: 'start'; data: ScriptWorkerData }
  /**
   * `raw`: the documents in `value` are BSON bytes, read with the driver's `raw` option, for the
   * worker to deserialize with these options. The sidecar then never decodes what the script reads.
   */
  | { t: 'reply'; seq: number; ok: true; value: unknown; raw?: Record<string, unknown> }
  | { t: 'reply'; seq: number; ok: false; error: WireError }
  /** Apply the returned cursor's `map` functions to these documents, read by the sidecar. */
  | { t: 'map'; id: number; docs: unknown[] };

/** The `workerData` that makes a thread of the sidecar's bundle a script worker. */
export const SCRIPT_WORKER_KIND = 'mongo-script';

/** What a worker runs, sent in `start`. */
export interface ScriptWorkerData {
  code: string;
  database: string;
  /** Who asked: `mcp` and `autoRun` lose the network globals. */
  origin: 'user' | 'mcp' | 'autoRun';
  /** The synchronous time budget of the first run of the code, in ms. */
  timeoutMs: number;
  /** The `// collection: name` of a `collection.` query, when the text names one. */
  collectionVariable?: string;
}

/** The largest batch a worker may ask for, so one message stays bounded. */
export const MAX_BATCH = 10_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isTarget(value: unknown): value is ScriptTarget {
  if (!isRecord(value)) return false;
  switch (value['kind']) {
    case 'db':
      return isName(value['db']);
    case 'collection':
      return isName(value['db']) && isName(value['collection']);
    case 'admin':
      return true;
    case 'handle':
      return isCount(value['id']);
    default:
      return false;
  }
}

function isSteps(value: unknown): value is BulkStep[] {
  return (
    Array.isArray(value) &&
    value.length <= 100_000 &&
    value.every(
      (step) =>
        Array.isArray(step) &&
        step.length > 0 &&
        step.length <= 8 &&
        step.every(
          (call) => isRecord(call) && isName(call['method']) && Array.isArray(call['args'])
        )
    )
  );
}

function isLogEntry(value: unknown): value is QueryLogEntry {
  return (
    isRecord(value) &&
    typeof value['level'] === 'string' &&
    ['log', 'warn', 'error', 'info', 'debug'].includes(value['level']) &&
    typeof value['message'] === 'string' &&
    typeof value['ts'] === 'number'
  );
}

function isWireError(value: unknown): value is WireError {
  return (
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    typeof value['message'] === 'string' &&
    isRecord(value['fields'])
  );
}

/** The message, or undefined for one of no known shape. Nothing is trusted past this check. */
export function parseScriptMessage(raw: unknown): WorkerToHost | undefined {
  if (!isRecord(raw)) return undefined;
  switch (raw['t']) {
    case 'ready':
      return raw as WorkerToHost;
    case 'open':
      return isCount(raw['id']) &&
        isTarget(raw['target']) &&
        isName(raw['method']) &&
        Array.isArray(raw['args'])
        ? (raw as WorkerToHost)
        : undefined;
    case 'chain':
      return isCount(raw['id']) && isName(raw['method']) && Array.isArray(raw['args'])
        ? (raw as WorkerToHost)
        : undefined;
    case 'call':
      return isCount(raw['seq']) &&
        isTarget(raw['target']) &&
        isName(raw['method']) &&
        Array.isArray(raw['args'])
        ? (raw as WorkerToHost)
        : undefined;
    case 'batch':
      return isCount(raw['seq']) &&
        isCount(raw['id']) &&
        isCount(raw['max']) &&
        raw['max'] >= 1 &&
        raw['max'] <= MAX_BATCH
        ? (raw as WorkerToHost)
        : undefined;
    case 'bulk':
      return isCount(raw['seq']) && isCount(raw['id']) && isSteps(raw['steps'])
        ? (raw as WorkerToHost)
        : undefined;
    case 'log':
      return isLogEntry(raw['entry']) ? (raw as WorkerToHost) : undefined;
    case 'done':
      return typeof raw['answer'] === 'boolean' &&
        (raw['handle'] === undefined || isCount(raw['handle'])) &&
        (raw['maps'] === undefined || isCount(raw['maps']))
        ? (raw as WorkerToHost)
        : undefined;
    case 'failed':
      return isWireError(raw['error']) ? (raw as WorkerToHost) : undefined;
    case 'mapped':
      return Array.isArray(raw['docs']) ? (raw as WorkerToHost) : undefined;
    default:
      return undefined;
  }
}
