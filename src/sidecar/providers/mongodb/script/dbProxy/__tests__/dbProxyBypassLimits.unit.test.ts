import { describe, expect, it } from 'bun:test';
import {
  createDbProxy,
  stripPipelineLimits,
  wrapCursorBypassLimits
} from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';

describe('wrapCursorBypassLimits', () => {
  it('makes .limit() a chainable no-op (does not call through)', () => {
    let limitCalls = 0;
    const cursor = {
      _state: 'pristine',
      limit(n: number) {
        limitCalls++;
        this._state = `limit:${n}`;
        return this;
      },
      sort(s: unknown) {
        this._state = `sort:${JSON.stringify(s)}`;
        return this;
      }
    };
    const wrapped = wrapCursorBypassLimits(cursor);
    const ret = wrapped.limit(10);
    expect(limitCalls).toBe(0);
    expect(ret).toBe(wrapped);
    expect(cursor._state).toBe('pristine');
  });

  it('makes .skip() a chainable no-op', () => {
    let skipCalls = 0;
    const cursor = {
      skip(_n: number) {
        skipCalls++;
        return this;
      }
    };
    const wrapped = wrapCursorBypassLimits(cursor);
    const ret = wrapped.skip(50);
    expect(skipCalls).toBe(0);
    expect(ret).toBe(wrapped);
  });

  it('passes other methods through to the underlying cursor', async () => {
    const calls: string[] = [];
    const cursor = {
      sort(arg: unknown) {
        calls.push(`sort:${JSON.stringify(arg)}`);
        return this;
      },
      project(arg: unknown) {
        calls.push(`project:${JSON.stringify(arg)}`);
        return this;
      },
      async toArray() {
        calls.push('toArray');
        return [{ a: 1 }, { a: 2 }];
      }
    };
    const wrapped = wrapCursorBypassLimits(cursor) as typeof cursor;
    wrapped.sort({ _id: -1 });
    wrapped.project({ a: 1 });
    const result = await wrapped.toArray();
    expect(calls).toEqual(['sort:{"_id":-1}', 'project:{"a":1}', 'toArray']);
    expect(result).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('preserves .limit / .skip chaining mixed with other methods', async () => {
    const cursor = {
      _state: '',
      limit() {
        this._state += 'L';
        return this;
      },
      skip() {
        this._state += 'S';
        return this;
      },
      sort() {
        this._state += 's';
        return this;
      },
      async toArray() {
        return [{ ok: true }];
      }
    };
    const wrapped = wrapCursorBypassLimits(cursor) as typeof cursor;
    const arr = await wrapped.limit().sort().skip().toArray();
    expect(cursor._state).toBe('s'); // only sort got through
    expect(arr).toEqual([{ ok: true }]);
  });

  it('forwards async iteration to the underlying cursor', async () => {
    const cursor = {
      async *[Symbol.asyncIterator]() {
        yield { a: 1 };
        yield { a: 2 };
      },
      limit() {
        return this;
      }
    };
    const wrapped = wrapCursorBypassLimits(cursor);
    const out: unknown[] = [];
    for await (const doc of wrapped as AsyncIterable<unknown>) {
      out.push(doc);
    }
    expect(out).toEqual([{ a: 1 }, { a: 2 }]);
  });
});

describe('stripPipelineLimits', () => {
  it('removes top-level $limit stages', () => {
    const out = stripPipelineLimits([{ $match: { x: 1 } }, { $limit: 100 }, { $sort: { _id: 1 } }]);
    expect(out).toEqual([{ $match: { x: 1 } }, { $sort: { _id: 1 } }]);
  });

  it('removes top-level $skip stages', () => {
    const out = stripPipelineLimits([{ $skip: 50 }, { $match: { x: 1 } }, { $skip: 100 }]);
    expect(out).toEqual([{ $match: { x: 1 } }]);
  });

  it('preserves $limit inside $lookup sub-pipelines', () => {
    const pipeline = [
      { $match: { x: 1 } },
      {
        $lookup: {
          from: 'other',
          let: {},
          pipeline: [{ $limit: 5 }],
          as: 'joined'
        }
      },
      { $limit: 100 }
    ];
    const out = stripPipelineLimits(pipeline) as Array<Record<string, unknown>>;
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ $match: { x: 1 } });
    expect(out[1]).toEqual({
      $lookup: {
        from: 'other',
        let: {},
        pipeline: [{ $limit: 5 }],
        as: 'joined'
      }
    });
  });

  it('preserves $limit inside $facet sub-pipelines', () => {
    const pipeline = [
      {
        $facet: {
          a: [{ $limit: 10 }],
          b: [{ $skip: 5 }]
        }
      },
      { $limit: 100 }
    ];
    const out = stripPipelineLimits(pipeline) as Array<Record<string, unknown>>;
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      $facet: {
        a: [{ $limit: 10 }],
        b: [{ $skip: 5 }]
      }
    });
  });

  it('returns input unchanged when not an array', () => {
    expect(stripPipelineLimits(null)).toBe(null);
    expect(stripPipelineLimits(undefined)).toBe(undefined);
    expect(stripPipelineLimits('not pipeline')).toBe('not pipeline');
  });

  it('keeps stages with multiple keys (defensive)', () => {
    const weird = [{ $limit: 5, $extra: 1 }, { $match: { x: 1 } }];
    const out = stripPipelineLimits(weird) as unknown[];
    expect(out).toHaveLength(2);
  });

  it('handles empty pipeline', () => {
    expect(stripPipelineLimits([])).toEqual([]);
  });
});

describe('createDbProxy with bypassLimits', () => {
  it('strips $limit and $skip from aggregate pipelines via the proxy', () => {
    let receivedPipeline: unknown;
    const fakeDb = {
      collection() {
        return {
          aggregate(pipeline: unknown) {
            receivedPipeline = pipeline;
            return { _aggregateCursor: true };
          }
        };
      }
    } as any;
    const { proxy } = createDbProxy(fakeDb, undefined, { bypassLimits: true });
    proxy
      .collection('x')
      .aggregate([{ $match: { y: 1 } }, { $skip: 10 }, { $limit: 100 }, { $sort: { _id: 1 } }]);
    expect(receivedPipeline).toEqual([{ $match: { y: 1 } }, { $sort: { _id: 1 } }]);
  });

  it('wraps find cursors so .limit() and .skip() become no-ops', () => {
    let limitCalled = 0;
    const fakeCursor = {
      sort() {
        return this;
      },
      limit(_n: number) {
        limitCalled++;
        return this;
      },
      skip(_n: number) {
        return this;
      }
    };
    const fakeDb = {
      collection() {
        return {
          find() {
            return fakeCursor;
          }
        };
      }
    } as any;
    const { proxy } = createDbProxy(fakeDb, undefined, { bypassLimits: true });
    const cursor = (proxy.collection('x') as any).find({});
    cursor.limit(10);
    expect(limitCalled).toBe(0);
  });

  /**
   * An options-bag limit is the same instruction as a chained `.limit()`, so both are dropped.
   * Otherwise `find({}, { limit: 10 })` would write exactly ten documents from a menu row labelled
   * as ignoring limits. That is the worst place for a silent partial answer, because the file on
   * disk looks complete.
   */
  it('strips limit and skip from the find options bag', () => {
    let receivedOptions: unknown;
    const fakeDb = {
      collection() {
        return {
          find(_filter: unknown, options: unknown) {
            receivedOptions = options;
            return { limit: () => ({}) };
          }
        };
      }
    } as any;
    const { proxy } = createDbProxy(fakeDb, undefined, { bypassLimits: true });
    (proxy.collection('x') as any).find({}, { limit: 10, skip: 5, sort: { _id: 1 } });
    expect(receivedOptions).toEqual({ sort: { _id: 1 } });
  });

  it('does not mutate the options object the caller passed in', () => {
    const fakeDb = {
      collection() {
        return {
          find() {
            return { limit: () => ({}) };
          }
        };
      }
    } as any;
    const { proxy } = createDbProxy(fakeDb, undefined, { bypassLimits: true });
    // The bag is the user's value and their code may read it again after the call.
    const userOptions = { limit: 10, sort: { _id: 1 } };
    (proxy.collection('x') as any).find({}, userOptions);
    expect(userOptions).toEqual({ limit: 10, sort: { _id: 1 } });
  });

  it('leaves the options bag alone WITHOUT bypassLimits', () => {
    let receivedOptions: unknown;
    const fakeDb = {
      collection() {
        return {
          find(_filter: unknown, options: unknown) {
            receivedOptions = options;
            return { limit: () => ({}) };
          }
        };
      }
    } as any;
    const { proxy } = createDbProxy(fakeDb);
    (proxy.collection('x') as any).find({}, { limit: 10, skip: 5 });
    expect(receivedOptions).toEqual({ limit: 10, skip: 5 });
  });

  it('without bypassLimits, .limit() and aggregation pipelines are untouched', () => {
    let limitCalled = 0;
    let receivedPipeline: unknown;
    const fakeCursor = {
      limit(_n: number) {
        limitCalled++;
        return this;
      }
    };
    const fakeDb = {
      collection() {
        return {
          find() {
            return fakeCursor;
          },
          aggregate(pipeline: unknown) {
            receivedPipeline = pipeline;
            return { _ok: true };
          }
        };
      }
    } as any;
    const { proxy } = createDbProxy(fakeDb);
    const cursor = (proxy.collection('x') as any).find({});
    cursor.limit(10);
    expect(limitCalled).toBe(1);

    (proxy.collection('x') as any).aggregate([{ $limit: 5 }]);
    expect(receivedPipeline).toEqual([{ $limit: 5 }]);
  });

  it('still tracks called collection names when bypassLimits is on', () => {
    const fakeDb = {
      collection() {
        return {
          find() {
            return { limit: () => ({}) };
          }
        };
      }
    } as any;
    const { proxy, getCollectionName } = createDbProxy(fakeDb, undefined, { bypassLimits: true });
    (proxy.collection('users') as any).find({});
    expect(getCollectionName()).toBe('users');
  });
});

/**
 * What the query did, as opposed to what its text looks like. Scanning the raw code for
 * `/\.limit\s*\(/` is wrong: a `.limit(` inside a comment would send the cursor down the uncapped
 * branch and drain the whole collection into the sidecar's heap. A `$out`/`$merge` regex over the
 * code also cannot see a stage the pipeline is handed at runtime, which would double the write
 * when the auto-explain re-runs the query.
 */
describe('createDbProxy observations', () => {
  const fakeCursor = () => ({
    limit(_n: number) {
      return this;
    },
    skip(_n: number) {
      return this;
    },
    sort(_s: unknown) {
      return this;
    },
    clone() {
      return fakeCursor();
    },
    async explain(_v: string) {
      return { ok: 1 };
    }
  });

  const fakeDb = () =>
    ({
      databaseName: 'shop',
      collection() {
        return {
          find(_filter?: unknown, _options?: unknown) {
            return fakeCursor();
          },
          aggregate(_pipeline: unknown) {
            return fakeCursor();
          },
          async insertOne(doc: unknown) {
            return doc;
          }
        };
      }
    }) as any;

  it('reports nothing for a plain find', () => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    (proxy.collection('x') as any).find({});
    expect(getObservations()).toEqual({
      explained: false,
      hasWriteStage: false,
      mayHaveWritten: false,
      // The call itself is still recorded. It is what `query:executed` reports as `operation`.
      operations: ['find'],
      written: [],
      reshaped: false
    });
  });

  it('records the collection a document write touched, once', async () => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    await (proxy.collection('orders') as any).insertOne({ a: 1 });
    await (proxy.collection('orders') as any).insertOne({ a: 2 });
    (proxy.collection('orders') as any).find({});
    expect(getObservations().written).toEqual([{ dbName: 'shop', collectionName: 'orders' }]);
  });

  it('records the collection a $out or $merge stage writes into', () => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    (proxy.collection('orders') as any).aggregate([{ $match: {} }, { $merge: 'summary' }]);
    (proxy.collection('orders') as any).aggregate([{ $out: { db: 'archive', coll: 'old' } }]);
    expect(getObservations().written).toEqual([
      { dbName: 'shop', collectionName: 'summary' },
      { dbName: 'archive', collectionName: 'old' }
    ]);
  });

  it('records more distinct written collections than it records operations', async () => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    for (let i = 0; i < 20; i++) await (proxy.collection(`c${i}`) as any).insertOne({});
    expect(getObservations().written).toHaveLength(20);
  });

  it('marks a cursor its .limit() was called on', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    expect(isUserLimited((proxy.collection('x') as any).find({}).limit(5))).toBe(true);
  });

  it('marks a .limit() called after a .sort(), because the re-wrap keeps the chain observed', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    const cursor = (proxy.collection('x') as any).find({}).sort({ _id: 1 }).limit(10);
    expect(isUserLimited(cursor)).toBe(true);
  });

  it('does not count .skip() as a cap, because it moves the window and does not bound it', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    // Counted, `find().skip(20)` would read the whole collection less twenty documents.
    expect(isUserLimited((proxy.collection('x') as any).find({}).skip(20))).toBe(false);
  });

  it('does not count a skip-only options bag either', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    expect(isUserLimited((proxy.collection('x') as any).find({}, { skip: 20 }))).toBe(false);
  });

  it('does not count $skip alone as a bounded pipeline', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    const cursor = (proxy.collection('x') as any).aggregate([{ $match: { a: 1 } }, { $skip: 20 }]);
    expect(isUserLimited(cursor)).toBe(false);
  });

  it('marks a cursor made with a limit in the find options bag', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    expect(isUserLimited((proxy.collection('x') as any).find({}, { limit: 5 }))).toBe(true);
  });

  it('does not count a limit of 0, which the driver reads as no limit', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    const x = proxy.collection('x') as any;
    expect(isUserLimited(x.find({}, { limit: 0 }))).toBe(false);
    expect(isUserLimited(x.find({}).limit(5).limit(0))).toBe(false);
  });

  it('is not fooled by the text of the query, because only a real call counts', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    const cursor = (proxy.collection('x') as any).find({ note: 'no .limit( needed' });
    expect(isUserLimited(cursor)).toBe(false);
  });

  it('marks a cursor with $limit in its outer pipeline', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    const cursor = (proxy.collection('x') as any).aggregate([{ $match: { a: 1 } }, { $limit: 20 }]);
    expect(isUserLimited(cursor)).toBe(true);
  });

  it('marks only the cursor the limit was set on', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    const x = proxy.collection('x') as any;
    const limited = x.find({}).limit(5);
    const other = x.find({});
    const pipeline = x.aggregate([{ $limit: 2 }]);
    const plain = x.aggregate([{ $match: {} }]);
    expect([limited, other, pipeline, plain].map(isUserLimited)).toEqual([
      true,
      false,
      true,
      false
    ]);
  });

  it('carries the limit to a clone taken after it, not to one taken before', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb());
    const cursor = (proxy.collection('x') as any).find({});
    const before = cursor.clone();
    cursor.limit(5);
    expect(isUserLimited(cursor.clone())).toBe(true);
    expect(isUserLimited(before)).toBe(false);
  });

  it('reports a $out stage the pipeline was handed at runtime', () => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    const stage: Record<string, unknown> = {};
    stage[['$', 'out'].join('')] = 'archive';
    (proxy.collection('x') as any).aggregate([{ $match: { a: 1 } }, stage]);
    expect(getObservations().hasWriteStage).toBe(true);
  });

  it('reports a $merge stage', () => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    (proxy.collection('x') as any).aggregate([{ $merge: { into: 'target' } }]);
    expect(getObservations().hasWriteStage).toBe(true);
  });

  it('leaves hasWriteStage false for an ordinary pipeline', () => {
    const { proxy, getObservations, isUserLimited } = createDbProxy(fakeDb());
    const cursor = (proxy.collection('x') as any).aggregate([
      { $match: { a: 1 } },
      { $group: { _id: '$a' } }
    ]);
    expect(getObservations().hasWriteStage).toBe(false);
    expect(isUserLimited(cursor)).toBe(false);
  });

  it('reports .explain() called on a cursor', () => {
    const { proxy, getObservations, isUserLimited } = createDbProxy(fakeDb());
    const cursor = (proxy.collection('x') as any).find({});
    cursor.explain('executionStats');
    expect(getObservations().explained).toBe(true);
    // `.explain()` is not a limit. The two are separate facts.
    expect(isUserLimited(cursor)).toBe(false);
  });

  it('hands back a snapshot, not the live object', () => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    const before = getObservations();
    (proxy.collection('x') as any).find({}).explain('executionStats');
    expect(before.explained).toBe(false);
    expect(getObservations().explained).toBe(true);
  });

  it('marks no cursor when bypassLimits has turned the limit into a no-op', () => {
    const { proxy, isUserLimited } = createDbProxy(fakeDb(), undefined, { bypassLimits: true });
    expect(isUserLimited((proxy.collection('x') as any).find({}).limit(5))).toBe(false);
  });
});

/**
 * Statement mode awaits nothing for the user, so `insertOne(a)` on one line and `insertOne(b)` on
 * the next leave two operations in flight when the script resolves. Reporting the query finished
 * at that point would give a two-line paste of writes a "success" the collection does not yet
 * agree with.
 */
describe('createDbProxy settlePending', () => {
  const deferredDb = () => {
    const resolvers: Array<() => void> = [];
    const done: string[] = [];
    const db = {
      collection() {
        return {
          insertOne(doc: { which: string }) {
            return new Promise((resolve) => {
              resolvers.push(() => {
                done.push(doc.which);
                resolve({ acknowledged: true });
              });
            });
          },
          find() {
            return { next: async () => null };
          }
        };
      }
    } as any;
    return { db, resolvers, done };
  };

  it('waits for an operation the query never awaited', async () => {
    const { db, resolvers, done } = deferredDb();
    const { proxy, settlePending } = createDbProxy(db);

    (proxy.collection('x') as any).insertOne({ which: 'first' });
    (proxy.collection('x') as any).insertOne({ which: 'second' });
    expect(done).toEqual([]);

    const settled = settlePending();
    for (const resolve of resolvers) resolve();
    await settled;
    expect(done.sort()).toEqual(['first', 'second']);
  });

  it('resolves immediately when the query started nothing', async () => {
    const { db } = deferredDb();
    const { proxy, settlePending } = createDbProxy(db);
    (proxy.collection('x') as any).find({});
    await settlePending();
  });

  it('swallows a rejection nobody caught rather than letting it escape', async () => {
    const db = {
      collection() {
        return {
          insertOne() {
            return Promise.reject(new Error('duplicate key'));
          }
        };
      }
    } as any;
    const { proxy, settlePending } = createDbProxy(db);
    (proxy.collection('x') as any).insertOne({ a: 1 });
    await settlePending();
  });
});

/**
 * `find(filter, { name: 1 })` is how mongosh spells a projection, and the first thing anyone
 * arriving from the shell types. The sandbox is the driver, where that argument is an options bag
 * and an unrecognised key in it is ignored, so the query would look like it worked and quietly
 * return every field. A wrong answer that reads as a right one has to be ruled out.
 */
describe('createDbProxy — mongo shell projection syntax', () => {
  const fakeDb = () =>
    ({
      collection() {
        return {
          find(_filter?: unknown, _options?: unknown) {
            return { next: async () => null };
          },
          async findOne(_filter?: unknown, _options?: unknown) {
            return null;
          },
          async countDocuments(_filter?: unknown, _options?: unknown) {
            return 0;
          }
        };
      }
    }) as any;

  const collectionOf = (db = fakeDb()) => createDbProxy(db).proxy.collection('x') as any;

  it('refuses a projection in find, naming what to write instead', () => {
    let message = '';
    try {
      collectionOf().find({ tag: 'a' }, { name: 1, email: 1 });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('mongo shell syntax');
    expect(message).toContain('.project({ name: 1, email: 1 })');
    expect(message).toContain('{ projection: { name: 1, email: 1 } }');
  });

  it('refuses a projection in findOne, pointing at the options bag', () => {
    let message = '';
    try {
      collectionOf().findOne({ tag: 'a' }, { name: 1 });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('{ projection: { name: 1 } }');
    expect(message).not.toContain('.project(');
  });

  /** The message the refusal gives for `find(filter, second)`. */
  const refusalOf = (second: object, method: 'find' | 'findOne' = 'find'): string => {
    try {
      collectionOf()[method]({}, second);
    } catch (error) {
      return (error as Error).message;
    }
    return '';
  };

  it('keeps an exclusion in the suggested projection', () => {
    const message = refusalOf({ password: 0 });
    expect(message).toContain('.project({ password: 0 })');
    expect(message).toContain('{ projection: { password: 0 } }');
  });

  it('keeps each value of a mixed projection as the user wrote it', () => {
    const message = refusalOf({
      name: true,
      secret: false,
      'address.city': 1,
      tags: { $slice: 2 }
    });
    const written = '{ name: true, secret: false, "address.city": 1, tags: { $slice: 2 } }';
    expect(message).toContain(`.project(${written})`);
    expect(message).toContain(`{ projection: ${written} }`);
  });

  it('does not repeat the filter values of an $elemMatch', () => {
    const message = refusalOf({ items: { $elemMatch: { sku: 'secret-sku' } } }, 'findOne');
    expect(message).toContain('{ projection: { items: { $elemMatch: { … } } } }');
    expect(message).not.toContain('secret-sku');
  });

  it('refuses an exclusion projection and a projection operator too', () => {
    expect(() => collectionOf().find({}, { password: 0 })).toThrow('mongo shell syntax');
    expect(() => collectionOf().find({}, { tags: { $slice: 2 } })).toThrow('mongo shell syntax');
    expect(() => collectionOf().find({}, { name: true, secret: false })).toThrow(
      'mongo shell syntax'
    );
  });

  it('leaves a real options bag alone', () => {
    // Every one of these is the driver's own syntax and has to keep working.
    expect(() => collectionOf().find({}, { projection: { name: 1 } })).not.toThrow();
    expect(() => collectionOf().find({}, { sort: { n: 1 }, limit: 5 })).not.toThrow();
    expect(() => collectionOf().find({}, {})).not.toThrow();
    expect(() => collectionOf().find({})).not.toThrow();
  });

  /**
   * The reason this rejects rather than translating: `{ limit: 1 }` is a valid projection in the
   * shell AND a valid driver option, and the driver reading is the one that changes behaviour.
   * A field genuinely named `limit` is rarer than a query that means to limit to one document.
   */
  it('reads an ambiguous key as the driver option it also is', () => {
    let received: unknown;
    const db = {
      collection() {
        return {
          find(_filter?: unknown, options?: unknown) {
            received = options;
            return { next: async () => null };
          }
        };
      }
    } as any;

    (createDbProxy(db).proxy.collection('x') as any).find({}, { limit: 1 });

    expect(received).toEqual({ limit: 1 });
  });

  it('leaves methods other than find and findOne untouched', () => {
    expect(() => collectionOf().countDocuments({}, { name: 1 })).not.toThrow();
  });
});
