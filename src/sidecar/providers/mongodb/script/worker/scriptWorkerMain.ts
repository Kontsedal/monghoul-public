/**
 * A MongoDB script's worker: its own thread and event loop, so the sidecar can end it at any point
 * with `terminate()`. Its realm holds no driver object, client, store or secret: `db` is the
 * stand-in of `scriptStubs.ts`, and every database call crosses the port to the sidecar.
 *
 * It loads the shell libraries, says `ready`, runs the one script `start` names, and reports the
 * end. The sidecar terminates it then; it is never used for another script.
 */
import vm from 'node:vm';
import { parentPort } from 'node:worker_threads';
import type { QueryLogEntry } from '@shared/types';
import { BSON, type DeserializeOptions } from '../../client/bson';
import { createLogCapture } from '../sandbox';
import { buildQuerySandbox, createSandboxTimers } from '../sandboxGlobals';
import { compileUserCode } from './compileUserCode';
import type { HostToWorker, ScriptWorkerData, WorkerToHost } from './scriptProtocol';
import { createScriptStubs, type ScriptPort } from './scriptStubs';
import { errorFromWire, errorToWire, fromWire, toWire } from './scriptValues';

const port = parentPort;
if (!port) throw new Error('The script worker runs only as a worker thread.');

const post = (message: WorkerToHost) => port.postMessage(message);
let nextSeq = 1;
const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

const scriptPort: ScriptPort = {
  post,
  call(message) {
    const seq = nextSeq++;
    return new Promise((resolve, reject) => {
      waiting.set(seq, { resolve, reject });
      post({ ...message, seq } as WorkerToHost);
    });
  }
};

/** The log array, whose every entry also crosses to the sidecar at once, in order. */
class StreamedLogs extends Array<QueryLogEntry> {
  override push(...entries: QueryLogEntry[]): number {
    for (const entry of entries) post({ t: 'log', entry });
    return super.push(...entries);
  }
}

let stubs: ReturnType<typeof createScriptStubs> | undefined;

/**
 * The documents of a raw read, deserialized here with the cursor's own options, as the driver
 * would have in the sidecar: a `next` answers one, a `toArray` an array, a `batch` `{ docs }`.
 */
function decodeRaw(value: unknown, options: unknown): unknown {
  const decode = (bytes: unknown) =>
    bytes instanceof Uint8Array
      ? BSON.deserialize(bytes, { ...(options as object), raw: false } as DeserializeOptions)
      : bytes;
  if (Array.isArray(value)) return value.map(decode);
  if (value instanceof Uint8Array) return decode(value);
  if (
    value !== null &&
    typeof value === 'object' &&
    Array.isArray((value as { docs?: unknown }).docs)
  ) {
    const read = value as { docs: unknown[]; done: boolean };
    return { docs: read.docs.map(decode), done: read.done };
  }
  return value;
}

async function run(data: ScriptWorkerData): Promise<void> {
  stubs = createScriptStubs(scriptPort, data.database);
  const timers = createSandboxTimers();
  const sandbox = buildQuerySandbox({
    db: stubs.db,
    timerGlobals: timers.globals,
    // Never aborted here: the sidecar ends a stopped script by terminating its thread.
    abortSignal: new AbortController().signal,
    logCapture: createLogCapture(new StreamedLogs()),
    origin: data.origin
  });
  if (data.collectionVariable !== undefined) {
    sandbox['collection'] = (stubs.db as { collection(name: string): unknown }).collection(
      data.collectionVariable
    );
  }
  try {
    const { script } = compileUserCode(data.code);
    let result = await script.runInContext(vm.createContext(sandbox), {
      timeout: data.timeoutMs
    });
    // A value of the code's own with a `toArray`, read here: its function cannot cross.
    if (!stubs.handleOf(result) && typeof result?.toArray === 'function') {
      result = await result.toArray();
    }
    const handle = stubs.handleOf(result);
    post(
      handle
        ? { t: 'done', handle: handle.id, maps: handle.maps, answer: true }
        : { t: 'done', value: toWire(result), answer: stubs.isAnswer(result) }
    );
  } catch (error) {
    post({ t: 'failed', error: errorToWire(error) });
  }
}

port.on('message', (message: HostToWorker) => {
  switch (message.t) {
    case 'start':
      void run(message.data);
      break;
    case 'reply': {
      const pending = waiting.get(message.seq);
      if (!pending) return;
      waiting.delete(message.seq);
      // A reply that cannot be read fails its call, so the script's await still settles.
      try {
        if (message.ok) {
          pending.resolve(
            message.raw ? decodeRaw(message.value, fromWire(message.raw)) : fromWire(message.value)
          );
        } else pending.reject(errorFromWire(message.error));
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
      break;
    }
    case 'map':
      try {
        const docs = stubs?.applyMaps(message.id, fromWire(message.docs) as unknown[]) ?? [];
        post({ t: 'mapped', docs: toWire(docs) as unknown[] });
      } catch (error) {
        post({ t: 'failed', error: errorToWire(error) });
      }
      break;
  }
});

post({ t: 'ready' });
