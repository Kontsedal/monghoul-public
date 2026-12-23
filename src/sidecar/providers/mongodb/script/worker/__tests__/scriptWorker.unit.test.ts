import { afterAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { stopWarmScriptWorker } from '@sidecar/providers/mongodb/script/worker/scriptHost';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';

/**
 * A script in its own worker. The sidecar's event loop stays free while a script spins, and a stop
 * ends the script wherever it is, a loop after its first `await` included.
 */

afterAll(async () => {
  await stopWarmScriptWorker();
});

function fakeClient() {
  const collection = (name: string) => ({
    collectionName: name,
    findOne: async () => ({ a: 1 }),
    insertOne: async () => ({ acknowledged: true })
  });
  const db = { databaseName: 'shop', collection };
  return { db: () => db } as unknown as MongoKernelInput['client'];
}

function input(text: string, signal: AbortSignal): MongoKernelInput {
  return {
    client: fakeClient(),
    database: 'shop',
    text,
    signal,
    timeoutMs: 60_000,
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

const SPIN = 'await db.orders.findOne(); while (true) {}';

describe('a script that loops after its first await', () => {
  for (const [label, reason] of [
    ['Stop', new QueryCancelledError('user')],
    ['a newer run', new QueryCancelledError('superseded')],
    ['the deadline', new QueryTimeoutError(1000)]
  ] as const) {
    it(`ends on ${label}, within a second, and the sidecar answers meanwhile`, async () => {
      const stop = new AbortController();
      const spinning = runMongoKernel(input(SPIN, stop.signal));
      await Bun.sleep(300);
      // The sidecar's own loop is free: another query runs to its end while the script spins.
      const other = await runMongoKernel(
        input('db.orders.findOne()', new AbortController().signal)
      );
      expect(other).toMatchObject({ status: 'success', value: { a: 1 } });

      const stoppedAt = performance.now();
      stop.abort(reason);
      const outcome = await spinning;
      expect(performance.now() - stoppedAt).toBeLessThan(1000);
      expect(outcome.status).toBe(reason instanceof QueryTimeoutError ? 'error' : 'cancelled');
    }, 15_000);
  }

  it('is unknown when it wrote before it spun', async () => {
    const stop = new AbortController();
    const spinning = runMongoKernel(
      input('await db.orders.insertOne({ a: 1 }); while (true) {}', stop.signal)
    );
    await Bun.sleep(300);
    stop.abort(new QueryCancelledError('user'));
    expect((await spinning).status).toBe('unknown');
  }, 15_000);
});
