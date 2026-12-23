import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { endScriptWorkers } from '@sidecar/providers/mongodb/script/worker/scriptPool';
import { MongoClient } from 'mongodb';

/**
 * The `db.admin()` helpers of a script, against a real MongoDB. Each answers what the driver's own
 * helper answers, and a Stop during a slow one settles the run at once. Every helper but
 * `validateCollection` takes the stop signal. `validateCollection` cannot, so the run lets it go.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_it_admin_helpers';
/** Enough documents that a full `validate` runs for seconds on the fixture. */
const BIG_COUNT = 600_000;

let client: MongoClient;

function input(text: string, signal: AbortSignal): MongoKernelInput {
  return {
    client,
    database: DB,
    text,
    signal,
    timeoutMs: 30_000,
    deadlineAt: Date.now() + 30_000,
    resultLimit: 50,
    autoExplain: false,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'Local',
      writeProtection: undefined,
      bypassWriteProtection: false
    }
  };
}

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  await client.db(DB).dropDatabase();
  const big = client.db(DB).collection('big');
  for (let start = 0; start < BIG_COUNT; start += 10_000) {
    await big.insertMany(
      Array.from({ length: 10_000 }, (_, i) => ({ n: start + i, s: 'x'.repeat(50), t: [1, 2] }))
    );
  }
  await big.createIndexes([{ key: { n: 1 } }, { key: { s: 1 } }, { key: { t: 1 } }]);
}, 180_000);

afterEach(async () => {
  await endScriptWorkers();
});

afterAll(async () => {
  await client.db(DB).dropDatabase();
  await client.close();
});

describe('db.admin() helpers in a script', () => {
  it('answer what the driver answers', async () => {
    const outcome = await runMongoKernel(
      input(
        `const a = db.admin();
        const [ping, build, info, status, list, valid] = await Promise.all([
          a.ping(),
          a.buildInfo(),
          a.serverInfo(),
          a.serverStatus(),
          a.listDatabases({ nameOnly: true }),
          a.validateCollection('big')
        ]);
        const replSet = await a.replSetGetStatus().then(() => 'ok', (e) => e.codeName);
        return {
          ping: ping.ok,
          version: build.version,
          sameInfo: info.version === build.version,
          host: typeof status.host,
          listed: list.databases.some((d) => d.name === '${DB}'),
          validated: valid != null,
          replSet
        };`,
        new AbortController().signal
      )
    );
    const driverVersion = (await client.db().admin().buildInfo())['version'];
    const replSet = await client
      .db()
      .admin()
      .replSetGetStatus()
      .then(
        () => 'ok',
        (error: { codeName?: string }) => error.codeName
      );
    expect(outcome.status).toBe('success');
    expect(outcome.status === 'success' ? outcome.value : undefined).toEqual({
      ping: 1,
      version: driverVersion,
      sameInfo: true,
      host: 'string',
      listed: true,
      validated: true,
      replSet
    });
  }, 60_000);

  it('a Stop during validateCollection settles the run at once', async () => {
    const controller = new AbortController();
    const running = runMongoKernel(
      input(`return await db.admin().validateCollection('big', { full: true });`, controller.signal)
    );
    // Stop only once the server runs the validate, so the run has a call in flight.
    const inFlight = async (): Promise<boolean> => {
      const ops = await client
        .db('admin')
        .aggregate([{ $currentOp: { allUsers: true } }, { $match: { 'command.validate': 'big' } }])
        .toArray();
      return ops.length > 0;
    };
    const waitUntil = Date.now() + 10_000;
    while (!(await inFlight())) {
      if (Date.now() > waitUntil) {
        const done = await Promise.race([running, Bun.sleep(10).then(() => 'running')]);
        throw new Error(
          `the validate never reached the server: ${JSON.stringify(done).slice(0, 400)}`
        );
      }
      await Bun.sleep(20);
    }
    controller.abort();
    const stoppedAt = Date.now();
    const outcome = await Promise.race([
      running,
      Bun.sleep(10_000).then(() => ({ status: 'still running' }) as const)
    ]);
    const settledIn = Date.now() - stoppedAt;
    expect(outcome.status).toBe('cancelled');
    // The validate runs on for seconds; the run does not wait for it.
    expect(settledIn).toBeLessThan(500);
  }, 60_000);
});
