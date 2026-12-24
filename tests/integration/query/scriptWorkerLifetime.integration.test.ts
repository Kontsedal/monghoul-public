import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import type { FeatureContext } from '@sidecar/operations/outerOperation';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { StreamFeature } from '@sidecar/providers/mongodb/script/streamFeature';
import {
  endScriptWorkers,
  liveScriptWorkers,
  waitingScriptWorkers
} from '@sidecar/providers/mongodb/script/worker/scriptPool';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import { MongoClient } from 'mongodb';

/**
 * Stop, the time limit and a worker that ends by itself end a run whose returned cursor has a `map`
 * that never returns, against a real MongoDB. The `map` runs in the worker after the script ended,
 * while the sidecar reads the cursor. Each case bounds its own wait and ends every worker after it.
 * A cursor left on the server shows in `$currentOp` with `idleCursors`, found by its comment.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_it_worker_lifetime';
const SETTLE_MS = 3000;

let client: MongoClient;

const activeCursors = (): number =>
  (client as unknown as { s: { activeCursors: Set<unknown> } }).s.activeCursors.size;

/** The cursors still open on the server for a find that carried `tag` as its comment. */
async function serverCursors(tag: string): Promise<number> {
  const ops = await client
    .db('admin')
    .aggregate([
      { $currentOp: { idleCursors: true, allUsers: true } },
      { $match: { 'cursor.originatingCommand.comment': tag } }
    ])
    .toArray();
  return ops.length;
}

/**
 * The cursors left for `tag` once the driver's kill had time to land: it sends `killCursors` on
 * its own when the signal aborts, and nothing awaits it.
 */
async function serverCursorsAfterKill(tag: string): Promise<number> {
  for (let waited = 0; waited < 2000; waited += 50) {
    if ((await serverCursors(tag)) === 0) return 0;
    await Bun.sleep(50);
  }
  return serverCursors(tag);
}

/** The driver's own open cursors, once they are back at `count`: it drops one after its kill. */
async function activeCursorsAfterKill(count: number): Promise<number> {
  for (let waited = 0; waited < 2000 && activeCursors() !== count; waited += 20) {
    await Bun.sleep(20);
  }
  return activeCursors();
}

async function within<T>(promise: Promise<T>, ms: number): Promise<T | 'unsettled'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'unsettled'>((resolve) => {
    timer = setTimeout(() => resolve('unsettled'), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function noRunningWorker(): Promise<number> {
  for (let waited = 0; waited < 2000; waited += 20) {
    if (liveScriptWorkers() === waitingScriptWorkers()) return 0;
    await Bun.sleep(20);
  }
  return liveScriptWorkers() - waitingScriptWorkers();
}

function input(text: string, signal: AbortSignal, timeoutMs = 60_000): MongoKernelInput {
  return {
    client,
    database: DB,
    text,
    signal,
    timeoutMs,
    deadlineAt: Date.now() + timeoutMs,
    resultLimit: 20,
    autoExplain: false,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'Local',
      writeProtection: undefined,
      bypassWriteProtection: false
    }
  };
}

/**
 * A side cursor read in part, so it stays open on the server until the run closes it, then the
 * returned cursor. The run reads the returned one to its cap and closes it before the `map`.
 */
const findTagged = (tag: string) =>
  `const side = db.c.find({}, { comment: '${tag}', batchSize: 5 }); await side.next(); return db.c.find()`;

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('c')
    .insertMany(Array.from({ length: 200 }, (_, i) => ({ i })));
});

afterEach(async () => {
  await endScriptWorkers();
});

afterAll(async () => {
  await client.db(DB).dropDatabase();
  await client.close();
});

describe('a returned cursor whose map never returns, on a real server', () => {
  for (const [label, abort, status] of [
    ['Stop', (stop: AbortController) => stop.abort(new QueryCancelledError('user')), 'cancelled'],
    ['the time limit', (stop: AbortController) => stop.abort(new QueryTimeoutError(1000)), 'error']
  ] as const) {
    it(`ends on ${label}, ends its worker and frees its cursor`, async () => {
      const tag = `lifetime-${label}-${Date.now()}`;
      const before = activeCursors();
      const stop = new AbortController();
      const running = runMongoKernel(
        input(`${findTagged(tag)}.map(() => { while (true) {} })`, stop.signal)
      );
      await Bun.sleep(500);
      expect(await serverCursors(tag)).toBe(1);
      abort(stop);
      const outcome = await within(running, SETTLE_MS);
      if (outcome === 'unsettled') throw new Error(`the run did not settle on ${label}`);
      expect(outcome.status).toBe(status);
      if (outcome.status !== 'success') {
        expect(outcome.message).toBe((stop.signal.reason as Error).message);
      }
      expect(await serverCursorsAfterKill(tag)).toBe(0);
      expect(await activeCursorsAfterKill(before)).toBe(before);
      expect(await noRunningWorker()).toBe(0);
    }, 20_000);
  }

  it('ends at the deadline the run was given, with the time-limit text', async () => {
    const tag = `lifetime-deadline-${Date.now()}`;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new QueryTimeoutError(1000)), 1000);
    const startedAt = Date.now();
    const outcome = await within(
      runMongoKernel(input(`${findTagged(tag)}.map(() => { while (true) {} })`, stop.signal, 1000)),
      1000 + SETTLE_MS
    );
    clearTimeout(timer);
    if (outcome === 'unsettled') throw new Error('the run did not settle at its deadline');
    expect(Date.now() - startedAt).toBeLessThan(1000 + SETTLE_MS);
    expect(outcome).toMatchObject({
      status: 'error',
      message: new QueryTimeoutError(1000).message
    });
    expect(await serverCursorsAfterKill(tag)).toBe(0);
  }, 20_000);

  it('is unknown on Stop when the script wrote first', async () => {
    const tag = `lifetime-write-${Date.now()}`;
    const stop = new AbortController();
    const running = runMongoKernel(
      input(
        `await db.written.insertOne({ tag: '${tag}' }); ${findTagged(tag)}.map(() => { while (true) {} })`,
        stop.signal
      )
    );
    // Stop only once the write is on the server: a busy machine starts the script late.
    const written = client.db(DB).collection('written');
    const writtenBy = Date.now() + SETTLE_MS;
    while ((await written.countDocuments({ tag })) === 0 && Date.now() < writtenBy) {
      await Bun.sleep(50);
    }
    await Bun.sleep(500);
    stop.abort(new QueryCancelledError('user'));
    const outcome = await within(running, SETTLE_MS);
    if (outcome === 'unsettled') throw new Error('the run did not settle on Stop');
    expect(outcome.status).toBe('unknown');
    expect(await written.countDocuments({ tag })).toBe(1);
    expect(await serverCursorsAfterKill(tag)).toBe(0);
  }, 20_000);

  it('fails, and frees its cursor, when the worker exits inside the map', async () => {
    const tag = `lifetime-exit-${Date.now()}`;
    const before = activeCursors();
    const outcome = await within(
      runMongoKernel(
        input(
          `${findTagged(tag)}.map(() => ObjectId.isValid.constructor('return process')().exit(1))`,
          new AbortController().signal
        )
      ),
      SETTLE_MS
    );
    if (outcome === 'unsettled') throw new Error('the run did not settle when its worker exited');
    expect(outcome.status).toBe('error');
    expect(await serverCursorsAfterKill(tag)).toBe(0);
    expect(await activeCursorsAfterKill(before)).toBe(before);
  }, 20_000);
});

describe('a stopped run and the cursors it left open on the server', () => {
  /** The cursors and operations still on the server for `tag`, once the driver's kill landed. */
  async function leftOnServer(tag: string): Promise<{ cursors: number; operations: number }> {
    const cursors = await serverCursorsAfterKill(tag);
    const operations = await client
      .db('admin')
      .aggregate([{ $currentOp: { allUsers: true } }, { $match: { 'command.comment': tag } }])
      .toArray();
    return { cursors, operations: operations.length };
  }

  it('frees a side cursor of a script stopped while it spins', async () => {
    const tag = `lifetime-spin-${Date.now()}`;
    const stop = new AbortController();
    const running = runMongoKernel(
      input(
        `const side = db.c.find({}, { comment: '${tag}', batchSize: 5 }); await side.next(); while (true) {}`,
        stop.signal
      )
    );
    await Bun.sleep(500);
    expect(await serverCursors(tag)).toBe(1);
    stop.abort(new QueryCancelledError('user'));
    const outcome = await within(running, SETTLE_MS);
    if (outcome === 'unsettled') throw new Error('the run did not settle on Stop');
    expect(outcome.status).toBe('cancelled');
    expect(await leftOnServer(tag)).toEqual({ cursors: 0, operations: 0 });
  }, 20_000);

  it('frees the returned cursor when the stop cuts its read', async () => {
    const tag = `lifetime-read-${Date.now()}`;
    const stop = new AbortController();
    const running = runMongoKernel(
      input(
        `db.c.find({ $where: 'sleep(40) || true' }, { comment: '${tag}', batchSize: 2 })`,
        stop.signal
      )
    );
    await Bun.sleep(400);
    expect(await serverCursors(tag)).toBe(1);
    stop.abort(new QueryCancelledError('user'));
    const outcome = await within(running, SETTLE_MS);
    if (outcome === 'unsettled') throw new Error('the run did not settle on Stop');
    expect(outcome.status).toBe('cancelled');
    expect(await leftOnServer(tag)).toEqual({ cursors: 0, operations: 0 });
  }, 20_000);
});

describe('an export whose map never returns', () => {
  it('ends on Stop, ends its worker and frees its cursor', async () => {
    const tag = `lifetime-export-${Date.now()}`;
    const stop = new AbortController();
    const feature = new StreamFeature({ pool: { getOrCreate: async () => client } as never });
    const stream = await feature.open(
      { id: 'c1', name: 'Local', uri: URI } as unknown as ConnectionData,
      {
        database: DB,
        code: `db.c.find({}, { comment: '${tag}', batchSize: 5 }).map(() => { while (true) {} })`
      },
      { signal: stop.signal } as unknown as FeatureContext
    );
    const reading = (async () => {
      for await (const _doc of stream.documents as AsyncIterable<unknown>) {
        // The first document never comes: the map spins on it.
      }
    })();
    await Bun.sleep(500);
    stop.abort(new Error('Operation cancelled'));
    const outcome = await within(
      reading.then(
        () => 'read',
        (error: Error) => error.message
      ),
      SETTLE_MS
    );
    await stream.close();
    expect(outcome).not.toBe('unsettled');
    expect(outcome).not.toBe('read');
    expect(await serverCursorsAfterKill(tag)).toBe(0);
    expect(await noRunningWorker()).toBe(0);
  }, 20_000);
});
