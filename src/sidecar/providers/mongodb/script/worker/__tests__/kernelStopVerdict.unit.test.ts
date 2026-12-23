import { afterAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { stopWarmScriptWorker } from '@sidecar/providers/mongodb/script/worker/scriptHost';
import { QueryCancelledError, STOPPED_AFTER_WRITE_TEXT } from '@sidecar/providers/run/abortReasons';

/**
 * What a Stop makes of a run, by when it lands. A run is stopped only when the stop cut something:
 * the script, a call in flight, or the reading of its result. A stop that lands once the work is
 * done changes nothing. The client is a stand-in: each case decides when its stop lands.
 */

afterAll(async () => {
  await stopWarmScriptWorker();
});

/** Resolves when `signal` aborts, rejecting as the driver does. */
function untilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

function fakeClient(
  stop: AbortController,
  behaviour: {
    /** Each `insertOne` waits for the stop instead of answering. */
    insertHangs?: boolean;
    /** The cursor's `next` waits for the stop instead of answering. */
    readHangs?: boolean;
    /** The stop lands when the cursor answers its end, after every document was read. */
    stopAtCursorEnd?: boolean;
    /** The stop lands when the cursor answers its first document, before its end. */
    stopAtFirstDocument?: boolean;
  }
) {
  const inserted: unknown[] = [];
  const docs = [{ a: 1 }, { a: 2 }];
  const cursor = () => {
    let index = 0;
    return {
      next: async (options?: { signal?: AbortSignal }) => {
        if (behaviour.readHangs) return untilAborted(options?.signal ?? stop.signal);
        if (index < docs.length) {
          if (behaviour.stopAtFirstDocument) stop.abort(new QueryCancelledError());
          return docs[index++];
        }
        if (behaviour.stopAtCursorEnd) stop.abort(new QueryCancelledError());
        return null;
      },
      toArray: async () => docs,
      close: async () => {}
    };
  };
  const collection = (name: string) => ({
    collectionName: name,
    find: () => cursor(),
    insertOne: async (doc: unknown, options?: { signal?: AbortSignal }) => {
      if (behaviour.insertHangs) return untilAborted(options?.signal ?? stop.signal);
      inserted.push(doc);
      return { acknowledged: true };
    }
  });
  const db = { databaseName: 'shop', collection };
  return { client: { db: () => db } as unknown as MongoKernelInput['client'], inserted };
}

function run(client: MongoKernelInput['client'], text: string, signal: AbortSignal) {
  return runMongoKernel({
    client,
    database: 'shop',
    text,
    signal,
    timeoutMs: 10_000,
    deadlineAt: Date.now() + 10_000,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'prod',
      writeProtection: undefined,
      bypassWriteProtection: false
    },
    resultLimit: 1000,
    autoExplain: false
  });
}

async function until(check: () => boolean): Promise<void> {
  for (let waited = 0; !check(); waited += 5) {
    if (waited > 5000) throw new Error('the case never reached its stop point');
    await Bun.sleep(5);
  }
}

describe('a stop and the verdict of a MongoDB run', () => {
  it('a stop after the write finished and the result was read keeps the success', async () => {
    const stop = new AbortController();
    const { client, inserted } = fakeClient(stop, { stopAtCursorEnd: true });
    const outcome = await run(
      client,
      'await db.orders.insertOne({ a: 3 }); return db.orders.find()',
      stop.signal
    );
    expect(stop.signal.aborted).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(outcome.status).toBe('success');
    if (outcome.status === 'success') expect(outcome.value).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('a stop after a read-only run read its result keeps the success', async () => {
    const stop = new AbortController();
    const { client } = fakeClient(stop, { stopAtCursorEnd: true });
    const outcome = await run(client, 'db.orders.find()', stop.signal);
    expect(stop.signal.aborted).toBe(true);
    expect(outcome.status).toBe('success');
  });

  it('a stop that cuts the reading of a writing run keeps the success, with what was read', async () => {
    const stop = new AbortController();
    const { client, inserted } = fakeClient(stop, { stopAtFirstDocument: true });
    const outcome = await run(
      client,
      'await db.orders.insertOne({ a: 3 }); return db.orders.find()',
      stop.signal
    );
    expect(inserted).toHaveLength(1);
    expect(outcome.status).toBe('success');
    if (outcome.status !== 'success') return;
    expect(outcome.value).toEqual([{ a: 1 }]);
    expect(outcome.hasMore).toBe(true);
  });

  it('a stop that cuts the reading of a read-only run is cancelled', async () => {
    const stop = new AbortController();
    const { client } = fakeClient(stop, { stopAtFirstDocument: true });
    const outcome = await run(client, 'db.orders.find()', stop.signal);
    expect(outcome.status).toBe('cancelled');
  });

  it('a stop that interrupts a write in flight is unknown', async () => {
    const stop = new AbortController();
    const { client } = fakeClient(stop, { insertHangs: true });
    const pending = run(client, 'await db.orders.insertOne({ a: 3 }); 1', stop.signal);
    await Bun.sleep(150);
    stop.abort(new QueryCancelledError());
    const outcome = await pending;
    expect(outcome.status).toBe('unknown');
    if (outcome.status !== 'success') {
      expect(outcome.message).toBe(`Operation cancelled. ${STOPPED_AFTER_WRITE_TEXT}`);
    }
  });

  it('a stop that interrupts a read in flight is cancelled', async () => {
    const stop = new AbortController();
    const { client } = fakeClient(stop, { readHangs: true });
    const pending = run(client, 'await db.orders.find().next()', stop.signal);
    await Bun.sleep(150);
    stop.abort(new QueryCancelledError());
    expect((await pending).status).toBe('cancelled');
  });

  it('a stop between two writes of one script is unknown, and the second write is never sent', async () => {
    const stop = new AbortController();
    const { client, inserted } = fakeClient(stop, {});
    const pending = run(
      client,
      'await db.orders.insertOne({ a: 3 }); await new Promise((r) => setTimeout(r, 2000)); await db.orders.insertOne({ a: 4 })',
      stop.signal
    );
    await until(() => inserted.length === 1);
    stop.abort(new QueryCancelledError());
    const outcome = await pending;
    expect(outcome.status).toBe('unknown');
    await Bun.sleep(50);
    expect(inserted).toHaveLength(1);
  });
});
