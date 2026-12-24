import { afterEach, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import {
  endScriptWorkers,
  liveScriptWorkers,
  waitingScriptWorkers
} from '@sidecar/providers/mongodb/script/worker/scriptPool';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';

/**
 * Stop and the time limit cover the whole life of a script's worker, not only the script's first
 * run. A cursor the script returned can still run the script's code: its `map` functions run in the
 * worker while the sidecar reads the result. Each case bounds its own wait, so a run that never
 * settles fails the case instead of hanging the suite, and every worker ends after each case.
 */

afterEach(async () => {
  await endScriptWorkers();
});

/** The bound each case gives a run to settle once it is stopped or its worker ends. */
const SETTLE_MS = 3000;

/** The run's outcome, or `'unsettled'` when it did not settle within `ms`. */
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

/** Waits until no worker runs a script: every live worker is a waiting one. */
async function noRunningWorker(): Promise<number> {
  for (let waited = 0; waited < 2000; waited += 20) {
    if (liveScriptWorkers() === waitingScriptWorkers()) return 0;
    await Bun.sleep(20);
  }
  return liveScriptWorkers() - waitingScriptWorkers();
}

function fakeClient(options: { readDelayMs?: number } = {}) {
  const state = { open: 0, inserted: 0, reads: 0 };
  const cursor = () => {
    state.open++;
    const docs = [{ a: 1 }, { a: 2 }];
    let index = 0;
    let closed = false;
    const fake = {
      // The sidecar applies an identity map to learn that the rows change shape.
      map: () => fake,
      next: async () => {
        state.reads++;
        if (options.readDelayMs) await Bun.sleep(options.readDelayMs);
        return index < docs.length ? docs[index++] : null;
      },
      get closed() {
        return closed;
      },
      close: async () => {
        if (!closed) state.open--;
        closed = true;
      }
    };
    return fake;
  };
  const collection = (name: string) => ({
    collectionName: name,
    find: () => cursor(),
    insertOne: async () => {
      state.inserted++;
      return { acknowledged: true };
    }
  });
  const db = { databaseName: 'shop', collection };
  return { client: { db: () => db } as unknown as MongoKernelInput['client'], state };
}

function input(
  client: MongoKernelInput['client'],
  text: string,
  signal: AbortSignal
): MongoKernelInput {
  return {
    client,
    database: 'shop',
    text,
    signal,
    timeoutMs: 1000,
    deadlineAt: Date.now() + 60_000,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'prod',
      writeProtection: undefined,
      bypassWriteProtection: false
    },
    resultLimit: 1000,
    autoExplain: false
  };
}

/** A host function's constructor reaches the worker's `process` (`sandboxHostRealm.unit.test.ts`). */
const EXIT = `ObjectId.isValid.constructor('return process')().exit(1)`;

const MAP_SPINS = 'db.orders.find().map(() => { while (true) {} })';

describe('a returned cursor whose map never returns', () => {
  for (const [label, reason, status] of [
    ['Stop', new QueryCancelledError('user'), 'cancelled'],
    ['a newer run', new QueryCancelledError('superseded'), 'cancelled'],
    ['the time limit', new QueryTimeoutError(1000), 'error']
  ] as const) {
    it(`ends on ${label}, ends its worker and closes its cursor`, async () => {
      const { client, state } = fakeClient();
      const stop = new AbortController();
      const running = runMongoKernel(input(client, MAP_SPINS, stop.signal));
      // The script ended long before this; its map spins while the sidecar reads the result.
      await Bun.sleep(400);
      expect(state.reads).toBeGreaterThan(0);
      stop.abort(reason);
      const outcome = await within(running, SETTLE_MS);
      if (outcome === 'unsettled') throw new Error(`the run did not settle on ${label}`);
      expect(outcome.status).toBe(status);
      if (outcome.status !== 'success') expect(outcome.message).toBe(reason.message);
      expect(state.open).toBe(0);
      expect(await noRunningWorker()).toBe(0);
    }, 15_000);
  }

  it('is unknown when the script wrote first', async () => {
    const { client, state } = fakeClient();
    const stop = new AbortController();
    const running = runMongoKernel(
      input(client, `await db.orders.insertOne({ a: 3 }); return ${MAP_SPINS}`, stop.signal)
    );
    await Bun.sleep(400);
    stop.abort(new QueryCancelledError('user'));
    const outcome = await within(running, SETTLE_MS);
    if (outcome === 'unsettled') throw new Error('the run did not settle on Stop');
    expect(state.inserted).toBe(1);
    expect(outcome.status).toBe('unknown');
    expect(await noRunningWorker()).toBe(0);
  }, 15_000);
});

describe('a worker that ends by itself', () => {
  it('fails the run when it exits inside the map', async () => {
    const { client, state } = fakeClient();
    const outcome = await within(
      runMongoKernel(
        input(client, `db.orders.find().map(() => ${EXIT})`, new AbortController().signal)
      ),
      SETTLE_MS
    );
    if (outcome === 'unsettled') throw new Error('the run did not settle when its worker exited');
    expect(outcome.status).toBe('error');
    expect(state.open).toBe(0);
  }, 15_000);

  it('fails the run when it exits after the script ended and before the map was asked', async () => {
    // The read is slow, so the timer ends the worker before the sidecar asks it to map.
    const { client, state } = fakeClient({ readDelayMs: 150 });
    const outcome = await within(
      runMongoKernel(
        input(
          client,
          `setTimeout(() => ${EXIT}, 50); return db.orders.find().map((d) => d)`,
          new AbortController().signal
        )
      ),
      SETTLE_MS
    );
    if (outcome === 'unsettled') throw new Error('the run asked a dead worker and waited');
    expect(outcome.status).toBe('error');
    expect(state.open).toBe(0);
  }, 15_000);
});

describe('user code that runs while the worker sends the value', () => {
  it('a getter that loops ends on Stop', async () => {
    const { client } = fakeClient();
    const stop = new AbortController();
    const running = runMongoKernel(
      input(client, 'await 1; return { get x() { while (true) {} } }', stop.signal)
    );
    await Bun.sleep(400);
    stop.abort(new QueryCancelledError('user'));
    const outcome = await within(running, SETTLE_MS);
    if (outcome === 'unsettled') throw new Error('the run did not settle on Stop');
    expect(outcome.status).toBe('cancelled');
    expect(await noRunningWorker()).toBe(0);
  }, 15_000);

  it('a toJSON, a toBSON or a toArray that loops never runs in the sidecar', async () => {
    const { client } = fakeClient();
    const outcome = await within(
      runMongoKernel(
        input(
          client,
          'return { a: 1, toJSON() { while (true) {} }, toBSON() { while (true) {} } }',
          new AbortController().signal
        )
      ),
      SETTLE_MS
    );
    expect(outcome).toMatchObject({ status: 'success', value: { a: 1 } });
  }, 15_000);
});

describe('two runs, one after the other and side by side', () => {
  /** The worker's own global object, past the `vm` context (`sandboxHostRealm.unit.test.ts`). */
  const WORKER_GLOBAL = `ObjectId.isValid.constructor('return globalThis')()`;
  const LEAVE = `
    globalThis.leftBehind = 'secret of run one';
    ${WORKER_GLOBAL}.leftBehind = 'secret of run one';
    Object.prototype.leftOnPrototype = 'secret of run one';
    ${WORKER_GLOBAL}.Object.prototype.leftOnPrototype = 'secret of run one';
    setTimeout(() => print('a timer of run one'), 200);
  `;
  const READ = `return [
    typeof leftBehind,
    typeof ${WORKER_GLOBAL}.leftBehind,
    typeof ({}).leftOnPrototype,
    typeof ${WORKER_GLOBAL}.Object.prototype.leftOnPrototype
  ]`;
  const NOTHING = ['undefined', 'undefined', 'undefined', 'undefined'];

  it('a later run sees nothing an earlier run left, not even a timer', async () => {
    const { client } = fakeClient();
    const first = await runMongoKernel(
      input(client, `${LEAVE} return 1`, new AbortController().signal)
    );
    expect(first.status).toBe('success');
    const second = await runMongoKernel(
      input(
        client,
        `const seen = (() => { ${READ} })(); await new Promise((r) => setTimeout(r, 400)); return seen`,
        new AbortController().signal
      )
    );
    expect(second).toMatchObject({ status: 'success', value: NOTHING, logs: [] });
  }, 15_000);

  it('two runs at once never share a worker', async () => {
    const { client } = fakeClient();
    const leaving = runMongoKernel(
      input(
        client,
        `${LEAVE} await new Promise((r) => setTimeout(r, 400)); return 1`,
        new AbortController().signal
      )
    );
    await Bun.sleep(100);
    const reading = await runMongoKernel(input(client, READ, new AbortController().signal));
    expect(reading).toMatchObject({ status: 'success', value: NOTHING });
    expect((await leaving).status).toBe('success');
  }, 15_000);
});
