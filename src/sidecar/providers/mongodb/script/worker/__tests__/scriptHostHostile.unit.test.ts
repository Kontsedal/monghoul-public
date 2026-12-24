import { afterAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import {
  liveScriptWorkers,
  runScript,
  type ScriptWorkerLike,
  stopWarmScriptWorker
} from '@sidecar/providers/mongodb/script/worker/scriptHost';
import { IDLE_AT_MOST } from '@sidecar/providers/mongodb/script/worker/scriptPool';
import { rejection } from '@tests/helpers/rejection';

/**
 * The sidecar treats a script's worker as hostile. A fake worker here sends what a compromised
 * realm could: forged handles, names outside the script API, malformed messages, a flood and a
 * large payload, and messages after it was ended. Nothing it sends reaches a driver object outside
 * the run's guarded proxy.
 */

afterAll(async () => {
  await stopWarmScriptWorker();
});

/** A worker the test drives: `send` delivers a message to the host, `sent` holds the replies. */
function hostileWorker() {
  const listeners = new Map<string, Array<(value: unknown) => void>>();
  const sent: Array<Record<string, unknown>> = [];
  let terminated = false;
  const worker: ScriptWorkerLike = {
    postMessage: (message: unknown) => {
      sent.push(message as Record<string, unknown>);
    },
    on: ((event: string, listener: (value: unknown) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return worker;
    }) as ScriptWorkerLike['on'],
    terminate: async () => {
      terminated = true;
      return 0;
    }
  };
  const send = (message: unknown) => {
    for (const listener of listeners.get('message') ?? []) listener(message);
  };
  return { worker, send, sent, isTerminated: () => terminated };
}

/** A db whose every call is recorded, so the test sees what reached it. */
function recordingDb() {
  const calls: string[] = [];
  const collection = (name: string) => ({
    collectionName: name,
    findOne: async () => {
      calls.push(`${name}.findOne`);
      return { a: 1 };
    },
    s: { db: 'the raw handle' }
  });
  const db: Record<string, unknown> = {
    databaseName: 'shop',
    collection,
    getSiblingDB: () => db,
    admin: () => ({ command: async () => ({ ok: 1 }) }),
    client: 'the client'
  };
  return { db, calls };
}

async function started(db: object) {
  const fake = hostileWorker();
  const run = runScript({
    db,
    database: 'shop',
    onLog: () => {},
    data: { code: '1', database: 'shop', origin: 'user', timeoutMs: 1000 },
    worker: async () => fake.worker
  });
  run.ended.catch(() => {});
  await Bun.sleep(5);
  return { ...fake, run };
}

const replies = (sent: Array<Record<string, unknown>>) => sent.filter((m) => m['t'] === 'reply');
const errorOf = (reply: Record<string, unknown> | undefined) =>
  (reply?.['error'] as { message?: string } | undefined)?.message;

describe('a hostile worker', () => {
  it('cannot name a handle the run did not open', async () => {
    const { send, sent } = await started(recordingDb().db);
    send({ t: 'call', seq: 1, target: { kind: 'handle', id: 999 }, method: 'next', args: [] });
    send({ t: 'batch', seq: 2, id: 999, max: 10 });
    send({ t: 'bulk', seq: 3, id: 999, steps: [], options: {} });
    await Bun.sleep(5);
    expect(replies(sent).map(errorOf)).toEqual([
      'The query named a cursor it did not open.',
      'The query named a cursor it did not open.',
      'The query named a bulk builder it did not open.'
    ]);
  });

  it('cannot call a name outside the script API, an escape included', async () => {
    const { db, calls } = recordingDb();
    const { send, sent } = await started(db);
    const collection = { kind: 'collection', db: 'shop', collection: 'orders' };
    for (const [seq, method] of [
      [1, 's'],
      [2, 'constructor'],
      [3, '__proto__'],
      [4, 'notAMethod']
    ] as const) {
      send({ t: 'call', seq, target: collection, method, args: [] });
    }
    send({ t: 'call', seq: 5, target: { kind: 'db', db: 'shop' }, method: 'client', args: [] });
    send({ t: 'call', seq: 6, target: collection, method: 'findOne', args: [] });
    await Bun.sleep(5);
    expect(replies(sent).map((r) => (r['ok'] ? 'ok' : errorOf(r)))).toEqual([
      's is not a function',
      'constructor is not a function',
      '__proto__ is not a function',
      'notAMethod is not a function',
      'client is not a function',
      'ok'
    ]);
    expect(calls).toEqual(['orders.findOne']);
  });

  it('cannot open a cursor with a method that opens none, or call a factory for a value', async () => {
    const { send, sent } = await started(recordingDb().db);
    const collection = { kind: 'collection', db: 'shop', collection: 'orders' };
    send({ t: 'open', id: 1, target: collection, method: 'deleteMany', args: [{}] });
    send({ t: 'call', seq: 1, target: { kind: 'handle', id: 1 }, method: 'next', args: [] });
    send({ t: 'call', seq: 2, target: collection, method: 'find', args: [] });
    await Bun.sleep(5);
    expect(replies(sent).map(errorOf)).toEqual([
      'deleteMany does not open a cursor',
      'find answers a cursor, not a value'
    ]);
  });

  it('ends the run on a malformed message', async () => {
    for (const malformed of [
      null,
      'text',
      { t: 'call', seq: -1, target: { kind: 'db', db: 'shop' }, method: 'stats', args: [] },
      { t: 'call', seq: 1, target: { kind: 'nowhere' }, method: 'stats', args: [] },
      { t: 'batch', seq: 1, id: 1, max: 1_000_000 },
      { t: 'eval', code: 'process.exit()' }
    ]) {
      const { send, run, isTerminated } = await started(recordingDb().db);
      send(malformed);
      expect((await rejection(run.ended)).message).toContain('a message the app does not take');
      expect(isTerminated()).toBe(true);
    }
  });

  it('is refused past the calls it may have in flight, and ended past the handles', async () => {
    const { db } = recordingDb();
    (db['collection'] as unknown) = (name: string) => ({
      collectionName: name,
      findOne: () => new Promise(() => {}),
      find: () => ({ next: async () => null })
    });
    const { send, sent, run, isTerminated } = await started(db);
    const collection = { kind: 'collection', db: 'shop', collection: 'orders' };
    for (let seq = 1; seq <= 1_001; seq++) {
      send({ t: 'call', seq, target: collection, method: 'findOne', args: [] });
    }
    await Bun.sleep(5);
    expect(replies(sent).map(errorOf)).toEqual(['The query has too many calls in flight.']);
    for (let id = 1; id <= 10_001; id++) {
      send({ t: 'open', id, target: collection, method: 'find', args: [] });
    }
    expect((await rejection(run.ended)).message).toBe(
      'The query opened too many cursors, or named one twice.'
    );
    expect(isTerminated()).toBe(true);
  });

  it('crosses a large payload as data, and no message acts after the worker ended', async () => {
    const { db, calls } = recordingDb();
    const { send, sent, run } = await started(db);
    const collection = { kind: 'collection', db: 'shop', collection: 'orders' };
    send({
      t: 'call',
      seq: 1,
      target: collection,
      method: 'findOne',
      args: [{ big: 'x'.repeat(5_000_000) }]
    });
    await Bun.sleep(5);
    expect(replies(sent)).toHaveLength(1);
    run.terminate();
    send({ t: 'call', seq: 2, target: collection, method: 'findOne', args: [] });
    send({ t: 'done', answer: false, value: 1 });
    await Bun.sleep(5);
    expect(calls).toEqual(['orders.findOne', 'orders.findOne']);
    expect(replies(sent)).toHaveLength(1);
  });
});

/** How `promise` settled within a second: its value, its error, or `'pending'`. */
async function settledWithin(promise: Promise<unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve('pending'), 1000);
  });
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ resolved: value }),
        (error: Error) => ({ rejected: error.message })
      ),
      late
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe('a value the host cannot read or cannot send', () => {
  const unreadable = new Map([['oid', 'not hex']]);

  it("settles the run once with the decode's error when the script's value cannot be read", async () => {
    const { send, run, isTerminated } = await started(recordingDb().db);
    send({ t: 'done', answer: false, value: { a: unreadable } });
    expect(await settledWithin(run.ended)).toEqual({ rejected: expect.any(String) });
    expect(isTerminated()).toBe(true);
    // A second end changes nothing.
    send({ t: 'done', answer: false, value: 1 });
    expect(await settledWithin(run.ended)).toEqual({ rejected: expect.any(String) });
  });

  it('rejects the mapped documents when they cannot be read', async () => {
    const { send, run } = await started(recordingDb().db);
    send({ t: 'done', answer: false, value: 1 });
    expect(await settledWithin(run.ended)).toMatchObject({ resolved: { value: 1 } });
    const mapping = run.mapDocs(1, [{ a: 1 }]);
    send({ t: 'mapped', docs: [unreadable] });
    expect(await settledWithin(mapping)).toEqual({ rejected: expect.any(String) });
  });

  it('settles the run when an error the worker sends cannot be read', async () => {
    const { send, run } = await started(recordingDb().db);
    send({ t: 'failed', error: { name: 'Error', message: 'x', fields: { code: unreadable } } });
    expect(await settledWithin(run.ended)).toEqual({ rejected: expect.any(String) });
  });

  it('answers a call whose answer cannot be sent with an error, not silence', async () => {
    const { db } = recordingDb();
    const throwing = {};
    Object.defineProperty(throwing, 'field', {
      enumerable: true,
      get() {
        throw new Error('this value cannot be read');
      }
    });
    (db['collection'] as unknown) = () => ({ findOne: async () => throwing });
    const { send, sent } = await started(db);
    send({
      t: 'call',
      seq: 1,
      target: { kind: 'collection', db: 'shop', collection: 'orders' },
      method: 'findOne',
      args: []
    });
    await Bun.sleep(20);
    expect(replies(sent).map(errorOf)).toEqual(['this value cannot be read']);
  });
});

describe('two hundred runs', () => {
  it('leave no worker, warm ones aside, and no cursor open', async () => {
    let open = 0;
    const cursor = () => {
      open++;
      return { next: async () => null, close: async () => void open--, closed: false };
    };
    const db = {
      databaseName: 'shop',
      collection: (name: string) => ({
        collectionName: name,
        find: cursor,
        findOne: async () => ({})
      })
    };
    const input = (text: string, signal: AbortSignal): MongoKernelInput => ({
      client: { db: () => db } as unknown as MongoKernelInput['client'],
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
      resultLimit: 10,
      autoExplain: false
    });
    for (let i = 0; i < 200; i++) {
      const stop = new AbortController();
      const text =
        i % 4 === 0
          ? 'await db.orders.findOne(); while (true) {}'
          : 'const c = db.orders.find(); await c.next(); db.orders.find()';
      const run = runMongoKernel(input(text, stop.signal));
      if (i % 4 === 0) setTimeout(() => stop.abort(new Error('stopped')), 20);
      await run;
    }
    await Bun.sleep(200);
    // Runs back to back are a burst: the pool keeps its most waiting workers, and only those.
    expect({ workers: liveScriptWorkers(), open }).toEqual({ workers: IDLE_AT_MOST, open: 0 });
    await stopWarmScriptWorker();
    await Bun.sleep(200);
    expect(liveScriptWorkers()).toBe(0);
  }, 120_000);
});
