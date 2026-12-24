import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import type { FeatureContext } from '@sidecar/operations/outerOperation';
import {
  type MongoKernelInput,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import { StreamFeature } from '@sidecar/providers/mongodb/script/streamFeature';
import { MongoClient } from 'mongodb';

/**
 * The cursors a script opens close at the end of its run, against a real MongoDB.
 *
 * A driver cursor registers itself on its client, and the app pools its clients for their whole
 * life. A script that read one document of a cursor and returned something else left the cursor
 * open with its first batch, on the client and on the server. The count below is the driver's
 * own set of open cursors (`client.s.activeCursors`, an internal of driver 7), on a client this
 * file alone uses.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_it_kernel_cursors';

let client: MongoClient;

const activeCursors = (): number =>
  (client as unknown as { s: { activeCursors: Set<unknown> } }).s.activeCursors.size;

function input(text: string, overrides: Partial<MongoKernelInput> = {}): MongoKernelInput {
  return {
    client,
    database: DB,
    text,
    signal: new AbortController().signal,
    timeoutMs: 10_000,
    deadlineAt: Date.now() + 10_000,
    resultLimit: 50,
    autoExplain: false,
    policy: {
      sandboxOrigin: 'user',
      connectionName: 'Local',
      writeProtection: undefined,
      bypassWriteProtection: false
    },
    ...overrides
  } as MongoKernelInput;
}

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  await client.connect();
  await client.db(DB).dropDatabase();
  await client
    .db(DB)
    .collection('c')
    .insertMany(Array.from({ length: 300 }, (_, i) => ({ i, j: i, k: i })));
  // Four indexes, so a `listIndexes` read one at a time leaves its cursor open on the server.
  await client
    .db(DB)
    .collection('c')
    .createIndexes([{ key: { i: 1 } }, { key: { j: 1 } }, { key: { k: 1 } }]);
});

afterAll(async () => {
  await client.db(DB).dropDatabase();
  await client.close();
});

describe('the cursors a run opens', () => {
  it('a cursor read in part and not returned is closed', async () => {
    const before = activeCursors();
    for (let run = 0; run < 3; run += 1) {
      const outcome = await runMongoKernel(
        input('const c = db.c.find(); const first = await c.next(); return first;')
      );
      expect(outcome.status).toBe('success');
    }
    expect(activeCursors()).toBe(before);
  });

  it('an aggregation cursor read in part is closed', async () => {
    const before = activeCursors();
    const outcome = await runMongoKernel(
      input('const c = db.c.aggregate([{ $match: {} }]); await c.next(); return 1;')
    );
    expect(outcome.status).toBe('success');
    expect(activeCursors()).toBe(before);
  });

  it('the returned cursor is closed when the result limit leaves documents unread', async () => {
    const before = activeCursors();
    const outcome = await runMongoKernel(input('db.c.find()', { resultLimit: 10 }));
    expect(outcome.status).toBe('success');
    if (outcome.status !== 'success') return;
    expect(outcome.hasMore).toBe(true);
    expect(activeCursors()).toBe(before);
  });

  it('a run that fails after it opened a cursor closes it', async () => {
    const before = activeCursors();
    const outcome = await runMongoKernel(
      input('const c = db.c.find(); await c.next(); throw new Error("late");')
    );
    expect(outcome.status).toBe('error');
    expect(activeCursors()).toBe(before);
  });

  it('a cursor from a method with no options bag is closed (listIndexes)', async () => {
    const before = activeCursors();
    const outcome = await runMongoKernel(
      input('const c = db.c.listIndexes({ batchSize: 1 }); await c.next(); return 1;')
    );
    expect(outcome.status).toBe('success');
    expect(activeCursors()).toBe(before);
  });

  it('a clone of such a cursor is closed too', async () => {
    const before = activeCursors();
    const outcome = await runMongoKernel(
      input('const c = db.c.listIndexes({ batchSize: 1 }).clone(); await c.next(); return 1;')
    );
    expect(outcome.status).toBe('success');
    expect(activeCursors()).toBe(before);
  });
});

describe('the cursors an export stream opens', () => {
  it('a cursor the code opened and did not return closes with the stream', async () => {
    const before = activeCursors();
    const feature = new StreamFeature({ pool: { getOrCreate: async () => client } as never });
    const stream = await feature.open(
      { id: 'c1', name: 'Local', uri: URI } as unknown as ConnectionData,
      {
        database: DB,
        code: 'const side = db.c.find(); await side.next(); return db.c.find({ i: { $lt: 5 } });'
      },
      { signal: new AbortController().signal } as unknown as FeatureContext
    );
    let read = 0;
    for await (const _doc of stream.documents as AsyncIterable<unknown>) read += 1;
    expect(read).toBe(5);
    await stream.close();
    expect(activeCursors()).toBe(before);
  });
});
