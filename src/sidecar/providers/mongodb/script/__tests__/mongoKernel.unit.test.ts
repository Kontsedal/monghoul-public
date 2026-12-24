import { describe, expect, it } from 'bun:test';
import {
  type MongoKernelInput,
  type MongoKernelPolicy,
  runMongoKernel
} from '@sidecar/providers/mongodb/script/mongoKernel';
import {
  QueryCancelledError,
  QueryTimeoutError,
  REPLY_LOST_TEXT,
  STOPPED_AFTER_WRITE_TEXT
} from '@sidecar/providers/run/abortReasons';
import { readSource } from '@tests/helpers/sourceCode';
import { MongoNetworkError, MongoServerError } from 'mongodb';

/**
 * The MongoDB kernel: one query against a client the caller holds, with no lifecycle of its own.
 *
 * The client is a stand-in that records what the driver was asked to do, so these cases need no
 * server. The real driver paths stay in `tests/integration/routers/query/queryExecution.integration.test.ts`.
 */

interface FakeState {
  explained: number;
  clones: number;
  closedClones: number;
  /** Closes of the cursors `find` answered (not the clones). */
  closedCursors: number;
  inserted: unknown[];
  profiling: unknown;
}

function fakeClient(
  options: {
    docs?: unknown[];
    explainFails?: boolean;
    nextFails?: boolean;
    /** The error `insertOne` rejects with, after it records the document. */
    insertFails?: Error;
  } = {}
) {
  const state: FakeState = {
    explained: 0,
    clones: 0,
    closedClones: 0,
    closedCursors: 0,
    inserted: [],
    profiling: undefined
  };
  const makeCursor = (docs: unknown[]): Record<string, unknown> => {
    let index = 0;
    const cursor: Record<string, unknown> = {
      next: async () => {
        if (options.nextFails) throw new Error('cursor failed');
        return index < docs.length ? docs[index++] : null;
      },
      toArray: async () => docs.slice(index),
      closed: false,
      close: async () => {
        cursor['closed'] = true;
        state.closedCursors += 1;
      },
      clone: () => {
        state.clones += 1;
        const copy = makeCursor(docs);
        copy['explain'] = async () => {
          state.explained += 1;
          if (options.explainFails) throw new Error('explain failed');
          return { queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } };
        };
        copy['close'] = async () => {
          copy['closed'] = true;
          state.closedClones += 1;
        };
        return copy;
      }
    };
    return cursor;
  };
  const collection = (name: string) => ({
    collectionName: name,
    find: () => makeCursor(options.docs ?? []),
    insertOne: async (doc: unknown) => {
      state.inserted.push(doc);
      if (options.insertFails) throw options.insertFails;
      return { acknowledged: true };
    }
  });
  const db = {
    databaseName: 'shop',
    collection,
    setProfilingLevel: async (level: unknown) => {
      state.profiling = level;
      return level;
    }
  };
  return { client: { db: () => db } as unknown as MongoKernelInput['client'], state };
}

const USER: MongoKernelPolicy = {
  sandboxOrigin: 'user',
  connectionName: 'prod',
  writeProtection: undefined,
  bypassWriteProtection: false
};

function input(
  client: MongoKernelInput['client'],
  text: string,
  overrides: Partial<MongoKernelInput> = {}
): MongoKernelInput {
  return {
    client,
    database: 'shop',
    text,
    signal: new AbortController().signal,
    timeoutMs: 10_000,
    deadlineAt: Date.now() + 10_000,
    policy: USER,
    resultLimit: 1000,
    autoExplain: undefined,
    ...overrides
  };
}

describe('runMongoKernel', () => {
  it('returns the native result and observations and registers no operation', async () => {
    const { client } = fakeClient({ docs: [{ a: 1 }, { a: 2 }, { a: 3 }] });
    const outcome = await runMongoKernel(input(client, 'db.orders.find()', { resultLimit: 2 }));

    expect(outcome.status).toBe('success');
    if (outcome.status !== 'success') return;
    expect(outcome.value).toEqual([{ a: 1 }, { a: 2 }]);
    expect(outcome.hasMore).toBe(true);
    expect(outcome.collectionName).toBe('orders');
    // The collection's database, and a find answers stored documents.
    expect(outcome.source).toEqual({ database: 'shop', documents: true });
    expect(outcome.observations.operations).toContain('find');
  });

  it('a write followed by an error reports the written collection', async () => {
    const { client, state } = fakeClient();
    const outcome = await runMongoKernel(
      input(client, "await db.orders.insertOne({ a: 1 }); throw new Error('boom')")
    );

    expect(outcome.status).toBe('error');
    if (outcome.status === 'success') return;
    expect(outcome.message).toBe('boom');
    expect(state.inserted).toHaveLength(1);
    expect(outcome.observations.written).toEqual([{ dbName: 'shop', collectionName: 'orders' }]);
  });

  it('keeps the console output captured before a failure', async () => {
    const { client } = fakeClient();
    const outcome = await runMongoKernel(
      input(client, "console.log('before'); throw new Error('after')")
    );

    expect(outcome.status).toBe('error');
    expect(outcome.logs).toHaveLength(1);
  });

  it('explains a clone of the cursor and closes it', async () => {
    const { client, state } = fakeClient({ docs: [{ a: 1 }] });
    const outcome = await runMongoKernel(input(client, 'db.orders.find()'));

    expect(outcome.status).toBe('success');
    expect(state.clones).toBe(1);
    expect(state.explained).toBe(1);
    expect(state.closedClones).toBe(1);
  });

  it('closes a cursor the code opened and did not return', async () => {
    const { client, state } = fakeClient({ docs: [{ a: 1 }, { a: 2 }] });
    const outcome = await runMongoKernel(
      input(client, 'const c = db.orders.find(); const first = await c.next(); return first;')
    );

    expect(outcome.status).toBe('success');
    expect(state.closedCursors).toBe(1);
  });

  it('closes the cursors of a run that fails', async () => {
    const { client, state } = fakeClient({ docs: [{ a: 1 }] });
    const outcome = await runMongoKernel(
      input(client, 'db.orders.find(); db.orders.find(); throw new Error("late");')
    );

    expect(outcome.status).toBe('error');
    expect(state.closedCursors).toBe(2);
  });

  it('closes the returned cursor once its documents are read', async () => {
    const { client, state } = fakeClient({ docs: [{ a: 1 }] });
    const outcome = await runMongoKernel({
      ...input(client, 'db.orders.find()'),
      autoExplain: false
    });

    expect(outcome.status).toBe('success');
    expect(state.closedCursors).toBe(1);
  });

  it('the explain clone closes when explain fails', async () => {
    const { client, state } = fakeClient({ docs: [{ a: 1 }], explainFails: true });
    const outcome = await runMongoKernel(input(client, 'db.orders.find()'));

    expect(outcome.status).toBe('success');
    if (outcome.status !== 'success') return;
    expect(outcome.explainStats).toBeUndefined();
    expect(state.closedClones).toBe(1);
  });

  it('the explain clone closes when reading the cursor fails', async () => {
    // The cursor fails while it is read, after the kernel took the clone: no explain runs, and
    // the clone is still released.
    const { client, state } = fakeClient({ docs: [{ a: 1 }], nextFails: true });
    const outcome = await runMongoKernel(input(client, 'db.orders.find()'));

    expect(outcome.status).toBe('error');
    expect(state.clones).toBe(1);
    expect(state.explained).toBe(0);
    expect(state.closedClones).toBe(1);
  });

  it('takes no clone when auto-explain is off', async () => {
    const { client, state } = fakeClient({ docs: [{ a: 1 }] });
    const outcome = await runMongoKernel(input(client, 'db.orders.find()', { autoExplain: false }));

    expect(outcome.status).toBe('success');
    expect(state.clones).toBe(0);
  });

  it('binds `collection` to the collection a comment names', async () => {
    const { client } = fakeClient({ docs: [{ a: 1 }] });
    const outcome = await runMongoKernel(
      input(client, 'collection.find() // collection: orders', { autoExplain: false })
    );

    expect(outcome.status).toBe('success');
    if (outcome.status !== 'success') return;
    expect(outcome.value).toEqual([{ a: 1 }]);
    expect(outcome.collectionName).toBe('orders');
  });

  it('reads a value that has toArray but no next', async () => {
    const { client } = fakeClient();
    const outcome = await runMongoKernel(input(client, '({ toArray: async () => [1, 2] })'));

    expect(outcome.status).toBe('success');
    if (outcome.status === 'success') expect(outcome.value).toEqual([1, 2]);
  });

  it('a timeout and a Stop give different statuses', async () => {
    const timedOut = new AbortController();
    timedOut.abort(new QueryTimeoutError(5000));
    const stopped = new AbortController();
    stopped.abort(new QueryCancelledError());

    const { client } = fakeClient({ docs: [{ a: 1 }] });
    const timeout = await runMongoKernel(
      input(client, 'db.orders.find()', { signal: timedOut.signal })
    );
    const stop = await runMongoKernel(
      input(client, 'db.orders.find()', { signal: stopped.signal })
    );

    expect(timeout.status).toBe('error');
    if (timeout.status !== 'success') expect(timeout.message).toContain('timed out after 5s');
    expect(stop.status).toBe('cancelled');
  });

  it('a stopped run that touched no driver call reports cancelled, not success', async () => {
    const stopped = new AbortController();
    const { client } = fakeClient();
    const pending = runMongoKernel(
      input(client, 'await new Promise((resolve) => setTimeout(resolve, 30)); 1', {
        signal: stopped.signal
      })
    );
    stopped.abort(new QueryCancelledError());
    const outcome = await pending;

    expect(outcome.status).toBe('cancelled');
  });

  it('a run stopped after a write is unknown, not a clean cancel: the write happened', async () => {
    const stopped = new AbortController();
    const { client, state } = fakeClient();
    const pending = runMongoKernel(
      input(
        client,
        "await db.orders.insertOne({ a: 1 }); await new Promise((resolve) => setTimeout(resolve, 30)); 'done'",
        { signal: stopped.signal }
      )
    );
    // The script runs in a worker: stop it once its insert reached the database.
    while (state.inserted.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    stopped.abort(new QueryCancelledError());
    const outcome = await pending;

    expect(state.inserted).toHaveLength(1);
    expect(outcome.status).toBe('unknown');
    if (outcome.status === 'success') return;
    expect(outcome.message).toBe(`Operation cancelled. ${STOPPED_AFTER_WRITE_TEXT}`);
    expect(outcome.observations.written).toEqual([{ dbName: 'shop', collectionName: 'orders' }]);
  });

  it('a write whose reply was lost is unknown, and a refused write is an error', async () => {
    const lost = fakeClient({ insertFails: new MongoNetworkError('connection 3 closed') });
    const refused = fakeClient({
      insertFails: new MongoServerError({ message: 'E11000 duplicate key', code: 11000 })
    });
    const code = 'await db.orders.insertOne({ a: 1 })';
    const outcomes = [
      await runMongoKernel(input(lost.client, code)),
      await runMongoKernel(input(refused.client, code))
    ];
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['unknown', 'error']);
    const [unknown] = outcomes;
    if (unknown?.status === 'success') return;
    expect(unknown?.message).toBe(`connection 3 closed. ${REPLY_LOST_TEXT}`);
  });

  it('a read whose reply was lost is an error', async () => {
    const { client } = fakeClient({ docs: [{ a: 1 }] });
    const db = (client as unknown as { db: () => Record<string, unknown> }).db();
    db['collection'] = () => ({
      find: () => ({
        next: async () => {
          throw new MongoNetworkError('connection 4 closed');
        }
      })
    });
    const outcome = await runMongoKernel(input(client, 'await db.orders.find().next()'));
    expect(outcome.status).toBe('error');
  });

  it('a run that ends after its deadline is a timeout, not a success', async () => {
    const { client } = fakeClient({ docs: [{ a: 1 }] });
    const outcome = await runMongoKernel(
      input(client, '1 + 1', { timeoutMs: 1000, deadlineAt: Date.now() - 1 })
    );

    expect(outcome.status).toBe('error');
    if (outcome.status !== 'success') expect(outcome.message).toContain('timed out');
  });

  it('setProfilingLevel is refused under protection and passes without it', async () => {
    const guarded = fakeClient();
    const refused = await runMongoKernel(
      input(guarded.client, 'await db.setProfilingLevel(2)', {
        policy: { ...USER, writeProtection: { enabled: true } }
      })
    );
    expect(refused.status).toBe('error');
    if (refused.status !== 'success') expect(refused.message).toContain('Write protection blocked');
    expect(guarded.state.profiling).toBeUndefined();

    const confirmed = fakeClient();
    const bypassed = await runMongoKernel(
      input(confirmed.client, 'await db.setProfilingLevel(2)', {
        policy: { ...USER, writeProtection: { enabled: true }, bypassWriteProtection: true }
      })
    );
    expect(bypassed.status).toBe('success');
    expect(confirmed.state.profiling).toBe(2);

    const open = fakeClient();
    const unprotected = await runMongoKernel(input(open.client, 'await db.setProfilingLevel(1)'));
    expect(unprotected.status).toBe('success');
    expect(open.state.profiling).toBe(1);
  });

  it('withdraws the network globals only for the MCP sandbox', async () => {
    // `fetch` stays a name in the MCP sandbox, bound to a function that refuses with a reason.
    const code =
      "(() => { try { fetch('http://198.51.100.1/'); return 'reached' } catch (e) { return e.message } })()";
    const { client } = fakeClient();
    const mcp = await runMongoKernel(
      input(client, code, { policy: { ...USER, sandboxOrigin: 'mcp' } })
    );
    expect(mcp.status === 'success' && String(mcp.value)).toContain('Network access is not');

    const user = await runMongoKernel(input(client, "typeof fetch === 'function'"));
    expect(user.status === 'success' && user.value).toBe(true);
  });
});

describe('the kernel holds no lifecycle', () => {
  it('imports only its own run parts and native modules: no operation, tab, log or event owner', () => {
    // A new import is added to this list on purpose, so an owner cannot reach the kernel unseen.
    // The parsed imports count type-only, re-exported, dynamic and required modules too.
    const imported = readSource('src/sidecar/providers/mongodb/script/mongoKernel.ts')
      .imports.map((each) => each.specifier)
      .sort();
    expect(imported).toEqual([
      '../../../platform/exactTypes',
      '../../run/abortReasons',
      './dbProxy/cursorLimits',
      './dbProxy/dbProxy',
      './dbProxy/sourceDocuments',
      './dbProxy/writeGuard',
      './explainStats',
      './sandbox',
      './sandboxGlobals',
      './worker/scriptHost',
      '@shared/types',
      '@shared/writeProtection',
      'mongodb'
    ]);
  });
});
