/**
 * The sidecar's side of a MongoDB script's worker. It starts the worker, answers its messages by
 * running each call through the run's guarded proxy, and ends it with `terminate()`.
 *
 * The worker is hostile. Every message is checked (`parseScriptMessage`), a target or a method
 * outside the script API's surface is refused and so is a handle the run did not open
 * (`scriptCalls.ts`), and the counts of handles and calls in flight are bounded. A message of no
 * known shape ends the run.
 */
import type { Worker } from 'node:worker_threads';
import type { QueryLogEntry } from '@shared/types';
import { createScriptCalls, type ScriptAnswer } from './scriptCalls';
import { takeWorker } from './scriptPool';
import {
  type HostToWorker,
  MAX_BATCH,
  parseScriptMessage,
  type ScriptTarget,
  type ScriptWorkerData,
  type WorkerToHost
} from './scriptProtocol';
import { errorFromWire, errorToWire, fromWire, toWire } from './scriptValues';

export { liveScriptWorkers, stopWarmScriptWorker, warmScriptWorkers } from './scriptPool';

/** The text of a run whose worker sent a message the sidecar does not take. */
const BAD_WORKER_MESSAGE_TEXT = "The query's worker sent a message the app does not take.";

/** Bounds a script cannot pass, so a loop of calls cannot grow the sidecar's memory. */
const SCRIPT_LIMITS = { callsInFlight: 1_000, logs: 501 };

/** How the script ended: a value, or a cursor it returned, which the sidecar reads. */
type ScriptEnd =
  | { kind: 'value'; value: unknown; answer: boolean }
  | { kind: 'cursor'; cursor: object; id: number; maps: number };

export interface ScriptRun {
  /** Settles when the script ends; rejects with its error, or when the worker ended first. */
  ended: Promise<ScriptEnd>;
  /**
   * The documents of a returned cursor, with the worker's `map` functions applied. Rejects when
   * the worker ends first, or ended before the call.
   */
  mapDocs(id: number, docs: unknown[]): Promise<unknown[]>;
  /** Ends the worker at once; a script that loops ends too. Safe to call more than once. */
  terminate(): void;
}

export interface ScriptHostInput {
  /** The run's guarded `Db` proxy (`dbProxy.ts`). Every call runs through it. */
  db: object;
  database: string;
  data: ScriptWorkerData;
  onLog(entry: QueryLogEntry): void;
  /** The worker to run in; a warm one when absent. A test hands in a hostile one. */
  worker?: () => Promise<ScriptWorkerLike>;
}

/** What the host uses of a worker thread. */
export type ScriptWorkerLike = Pick<Worker, 'postMessage' | 'on' | 'terminate'>;

export function runScript(input: ScriptHostInput): ScriptRun {
  const calls = createScriptCalls(input);
  let inFlight = 0;
  let worker: ScriptWorkerLike | undefined;
  let ended = false;
  let terminated = false;
  /** Why the worker can answer nothing more: it was ended, it exited or it failed. */
  let gone: unknown;
  let mapped: { resolve(docs: unknown[]): void; reject(error: unknown): void } | undefined;
  let settle!: { resolve(end: ScriptEnd): void; reject(error: unknown): void };
  const endedPromise = new Promise<ScriptEnd>((resolve, reject) => {
    settle = { resolve, reject };
  });

  const finish = (error: unknown) => {
    if (!ended) settle.reject(error);
    ended = true;
    mapped?.reject(error);
    mapped = undefined;
  };
  /** The worker answers nothing more: the run's end and every request to it reject with `error`. */
  const lose = (error: unknown) => {
    gone ??= error;
    finish(error);
  };
  const send = (message: HostToWorker) => {
    if (!terminated) worker?.postMessage(message);
  };
  const open = (id: number, target: ScriptTarget, method: string, args: unknown[]) => {
    if (!calls.mayOpen(id)) {
      // No script does this: the run ends.
      lose(new Error('The query opened too many cursors, or named one twice.'));
      terminated = true;
      void worker?.terminate();
      return;
    }
    calls.open(id, target, method, args);
  };

  /**
   * Sends the reply `build` makes. A value that cannot cross becomes an error reply, so the
   * script's call still settles; a reply that cannot be sent at all ends the run.
   */
  const reply = (seq: number, build: () => HostToWorker) => {
    try {
      send(build());
    } catch (error) {
      try {
        send({ t: 'reply', seq, ok: false, error: errorToWire(error) });
      } catch {
        lose(error);
        terminated = true;
        void worker?.terminate();
      }
    }
  };

  /** Runs an awaited message and replies; the reply is the only way its result crosses. */
  const answer = (seq: number, work: () => Promise<ScriptAnswer>) => {
    if (inFlight >= SCRIPT_LIMITS.callsInFlight) {
      send({
        t: 'reply',
        seq,
        ok: false,
        error: errorToWire(new Error('The query has too many calls in flight.'))
      });
      return;
    }
    inFlight++;
    work()
      .then(
        ({ value, raw }) =>
          reply(seq, () => ({
            t: 'reply',
            seq,
            ok: true,
            value: raw ? value : toWire(value),
            ...(raw ? { raw: toWire(raw) as Record<string, unknown> } : {})
          })),
        (error) => reply(seq, () => ({ t: 'reply', seq, ok: false, error: errorToWire(error) }))
      )
      .finally(() => {
        inFlight--;
      });
  };

  let logs = 0;
  const onMessage = (raw: unknown) => {
    const message = parseScriptMessage(raw);
    if (!message) {
      lose(new Error(BAD_WORKER_MESSAGE_TEXT));
      terminated = true;
      void worker?.terminate();
      return;
    }
    try {
      handle(message);
    } catch (error) {
      // The one place a handler's error goes: a message the checks let through and the handler
      // still could not take, such as a value that cannot be read, ends the run with that error.
      lose(error);
      terminated = true;
      void worker?.terminate();
    }
  };

  const handle = (message: WorkerToHost) => {
    switch (message.t) {
      case 'ready':
        return;
      case 'open':
        return open(message.id, message.target, message.method, message.args);
      case 'chain':
        return calls.chain(message.id, message.method, message.args);
      case 'call':
        return answer(message.seq, () => calls.call(message.target, message.method, message.args));
      case 'batch':
        return answer(message.seq, () => calls.batch(message.id, Math.min(message.max, MAX_BATCH)));
      case 'bulk':
        return answer(message.seq, () => calls.bulk(message.id, message.steps, message.options));
      case 'log':
        if (logs++ < SCRIPT_LIMITS.logs) input.onLog(message.entry);
        return;
      case 'done': {
        if (ended) return;
        // A refusal the script never saw, at a call that used to throw, fails the run as it did.
        const unseen = calls.unseenFailure(message.handle);
        if (unseen) return finish(unseen.error);
        if (message.handle === undefined) {
          // Read before the run is marked ended, so a value that cannot be read fails the run.
          const value = fromWire(message.value);
          ended = true;
          settle.resolve({ kind: 'value', value, answer: message.answer });
          return;
        }
        const returned = calls.returnedCursor(message.handle);
        if ('error' in returned) return finish(returned.error);
        ended = true;
        settle.resolve({
          kind: 'cursor',
          cursor: returned.cursor,
          id: message.handle,
          maps: message.maps ?? 0
        });
        return;
      }
      case 'failed':
        if (mapped) {
          mapped.reject(errorFromWire(message.error));
          mapped = undefined;
          return;
        }
        finish(errorFromWire(message.error));
        return;
      case 'mapped': {
        if (!mapped) return;
        const docs = fromWire(message.docs) as unknown[];
        mapped.resolve(docs);
        mapped = undefined;
        return;
      }
    }
  };

  void (input.worker ?? takeWorker)().then(
    (taken) => {
      worker = taken;
      if (terminated) {
        void taken.terminate();
        return;
      }
      taken.on('message', onMessage);
      taken.on('error', (error) => lose(error));
      taken.on('exit', () => lose(new Error('The query worker stopped.')));
      taken.postMessage({ t: 'start', data: input.data } satisfies HostToWorker);
    },
    (error) => lose(error)
  );

  return {
    ended: endedPromise,
    mapDocs(id, docs) {
      return new Promise((resolve, reject) => {
        if (gone !== undefined) return reject(gone);
        if (mapped) return reject(new Error('The query worker is already mapping documents.'));
        mapped = { resolve, reject };
        send({ t: 'map', id, docs: toWire(docs) as unknown[] });
      });
    },
    terminate() {
      lose(new Error('The query worker was stopped.'));
      terminated = true;
      void worker?.terminate();
    }
  };
}
