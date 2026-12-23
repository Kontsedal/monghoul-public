/**
 * The option-carrying half of a collection copy.
 *
 * `createCollectionOptionsFrom` is an allowlist over what `listCollections()` reports, because
 * that report includes fields `createCollection` rejects (`uuid`, `info`, `idIndex`, and a
 * `collation.version` the server filled in). Getting it wrong is silent and expensive: a copy
 * that drops `validator` accepts the writes the original refused, and one that drops `capped`
 * grows without bound.
 */
import { describe, expect, it } from 'bun:test';
import {
  COPY_BATCH_SIZE,
  copyDocuments,
  copyIndexes,
  createCollectionOptionsFrom,
  createIndexOptionsFrom,
  createTargetCollection,
  viewDefinitionFrom
} from '@sidecar/providers/mongodb/catalog/collectionCopy';
import { rejection } from '@tests/helpers/rejection';
import type { Collection, Db, Document } from 'mongodb';

describe('createCollectionOptionsFrom', () => {
  it('returns an empty bag for a collection with no options', () => {
    expect(createCollectionOptionsFrom(undefined)).toEqual({});
    expect(createCollectionOptionsFrom({})).toEqual({});
  });

  it('carries the settings whose loss is silent', () => {
    expect(
      createCollectionOptionsFrom({
        capped: true,
        size: 1024,
        max: 10,
        validator: { $jsonSchema: { required: ['name'] } },
        validationLevel: 'strict',
        validationAction: 'error',
        expireAfterSeconds: 3600
      })
    ).toEqual({
      capped: true,
      size: 1024,
      max: 10,
      validator: { $jsonSchema: { required: ['name'] } },
      validationLevel: 'strict',
      validationAction: 'error',
      expireAfterSeconds: 3600
    });
  });

  it('drops the server-owned fields listCollections reports back', () => {
    const carried = createCollectionOptionsFrom({
      capped: true,
      uuid: 'not-accepted',
      info: { readOnly: false },
      idIndex: { key: { _id: 1 } }
    } as never);
    expect(carried).toEqual({ capped: true });
  });

  it('strips the collation version the server resolved, which createCollection rejects', () => {
    const carried = createCollectionOptionsFrom({
      collation: { locale: 'en', strength: 2, version: '57.1' }
    });
    const collation = carried.collation as unknown as Record<string, unknown>;
    expect(collation).toEqual({ locale: 'en', strength: 2 });
    expect('version' in collation).toBe(false);
  });
});

describe('viewDefinitionFrom', () => {
  it('reads a view definition', () => {
    expect(
      viewDefinitionFrom({ options: { viewOn: 'orders', pipeline: [{ $match: {} }] } })
    ).toEqual({ viewOn: 'orders', pipeline: [{ $match: {} }] });
  });

  it('defaults a missing pipeline to empty, and is undefined for a plain collection', () => {
    expect(viewDefinitionFrom({ options: { viewOn: 'orders' } })).toEqual({
      viewOn: 'orders',
      pipeline: []
    });
    expect(viewDefinitionFrom({ options: { capped: true } })).toBeUndefined();
    expect(viewDefinitionFrom({})).toBeUndefined();
  });
});

describe('createIndexOptionsFrom', () => {
  it('drops v and ns rather than setting them undefined', () => {
    const carried = createIndexOptionsFrom({
      name: 'total_-1',
      unique: true,
      v: 2,
      ns: 'shop.orders'
    });
    // Present-but-undefined would serialise as null, which the server rejects.
    expect(Object.keys(carried).sort()).toEqual(['name', 'unique']);
  });

  it('strips the collation version here too', () => {
    const carried = createIndexOptionsFrom({
      name: 'name_1',
      collation: { locale: 'en', version: '57.1' }
    }) as { collation: Record<string, unknown> };
    expect(carried.collation).toEqual({ locale: 'en' });
  });
});

describe('createTargetCollection', () => {
  const fakeDb = (onCreate: (name: string, options: unknown) => void, error?: unknown) =>
    ({
      async createCollection(name: string, options: unknown) {
        onCreate(name, options);
        if (error) throw error;
        return {};
      }
    }) as unknown as Db;

  it('creates the target carrying the source options, and reports that it did', async () => {
    const calls: Array<[string, unknown]> = [];
    const created = await createTargetCollection(
      fakeDb((name, options) => calls.push([name, options])),
      'orders_copy',
      { capped: true, size: 4096, uuid: 'ignored' } as never
    );
    expect(created).toBe(true);
    expect(calls).toEqual([['orders_copy', { capped: true, size: 4096 }]]);
  });

  /**
   * Copying INTO an existing collection is a supported write mode, so `NamespaceExists` is a
   * normal outcome and not a failure. The target keeps its own options — changing them under a
   * copy would be a surprise, and that is `collMod`.
   */
  it('treats an existing target as a non-event', async () => {
    const created = await createTargetCollection(
      fakeDb(() => {}, Object.assign(new Error('collection already exists'), { code: 48 })),
      'orders',
      { capped: true }
    );
    expect(created).toBe(false);
  });

  it('rethrows anything that is not NamespaceExists', async () => {
    const boom = Object.assign(new Error('not authorized'), { code: 13 });
    // `rejection()` rather than the `.rejects` matcher — banned in the bun suites, see
    // `tests/rules/suites/rejectsMatcherBan.unit.test.ts`.
    const error = await rejection(
      createTargetCollection(
        fakeDb(() => {}, boom),
        'orders',
        {}
      )
    );
    expect(error.message).toBe('not authorized');
  });

  // An empty options bag still creates the collection, which is how an EMPTY source
  // collection reaches the target at all — a document copy alone never produced one.
  it('creates a collection with no options to carry', async () => {
    const calls: Array<[string, unknown]> = [];
    const created = await createTargetCollection(
      fakeDb((name, options) => calls.push([name, options])),
      'empty',
      undefined
    );
    expect(created).toBe(true);
    expect(calls).toEqual([['empty', {}]]);
  });
});

/**
 * The copying half: the batching loop and the index recreation.
 *
 * These carry the same kind of silent cost as the option allowlist above. A batch boundary off by
 * one loses documents without an error, and `ordered: false` keeps one duplicate key from
 * abandoning the other 999 documents in its batch. The cases run against fake `Collection`s
 * rather than a server, because the loop is under test and a real 2,500-document copy would say
 * nothing more.
 */

/** A cursor that yields `docs`, and records that it was closed. */
function fakeCursor(docs: Document[], onBatchSize: (size: number) => void) {
  const state = { closed: 0, delivered: 0 };
  const cursor = {
    batchSize(size: number) {
      onBatchSize(size);
      return cursor;
    },
    async close() {
      state.closed += 1;
    },
    async *[Symbol.asyncIterator]() {
      for (const doc of docs) {
        state.delivered += 1;
        yield doc;
      }
    }
  };
  return { cursor, state };
}

function fakeSource(docs: Document[]) {
  const seen = { batchSizes: [] as number[] };
  const made = fakeCursor(docs, (size) => seen.batchSizes.push(size));
  return {
    seen,
    cursorState: made.state,
    collection: {
      find(_filter: Document) {
        return made.cursor;
      }
    } as unknown as Collection
  };
}

function fakeTarget(options?: { failOn?: number }) {
  const inserts: { count: number; ordered: unknown }[] = [];
  return {
    inserts,
    collection: {
      async insertMany(batch: Document[], opts: { ordered?: boolean }) {
        inserts.push({ count: batch.length, ordered: opts.ordered });
        if (options?.failOn !== undefined && inserts.length === options.failOn) {
          throw new Error('E11000 duplicate key');
        }
        return { insertedCount: batch.length };
      }
    } as unknown as Collection
  };
}

const docs = (n: number): Document[] => Array.from({ length: n }, (_, i) => ({ _id: i }));

describe('copyDocuments', () => {
  it('copies nothing, and inserts nothing, for an empty collection', async () => {
    const source = fakeSource([]);
    const target = fakeTarget();
    expect(await copyDocuments(source.collection, target.collection)).toBe(0);
    expect(target.inserts).toEqual([]);
    expect(source.cursorState.closed).toBe(1);
  });

  it('sends one batch for a collection smaller than the batch size', async () => {
    const source = fakeSource(docs(10));
    const target = fakeTarget();
    expect(await copyDocuments(source.collection, target.collection)).toBe(10);
    expect(target.inserts).toEqual([{ count: 10, ordered: false }]);
  });

  it('asks the cursor for the batch size it inserts at', async () => {
    const source = fakeSource(docs(1));
    await copyDocuments(source.collection, fakeTarget().collection);
    expect(source.seen.batchSizes).toEqual([COPY_BATCH_SIZE]);
  });

  it('sends exactly one batch at the boundary, with no trailing empty insert', async () => {
    const source = fakeSource(docs(COPY_BATCH_SIZE));
    const target = fakeTarget();
    expect(await copyDocuments(source.collection, target.collection)).toBe(COPY_BATCH_SIZE);
    expect(target.inserts).toEqual([{ count: COPY_BATCH_SIZE, ordered: false }]);
  });

  it('flushes the remainder past a boundary', async () => {
    const source = fakeSource(docs(COPY_BATCH_SIZE + 1));
    const target = fakeTarget();
    expect(await copyDocuments(source.collection, target.collection)).toBe(COPY_BATCH_SIZE + 1);
    expect(target.inserts.map((i) => i.count)).toEqual([COPY_BATCH_SIZE, 1]);
  });

  it('splits a large collection into whole batches plus a remainder', async () => {
    const source = fakeSource(docs(2 * COPY_BATCH_SIZE + 250));
    const target = fakeTarget();
    const copied = await copyDocuments(source.collection, target.collection);
    expect(copied).toBe(2 * COPY_BATCH_SIZE + 250);
    expect(target.inserts.map((i) => i.count)).toEqual([COPY_BATCH_SIZE, COPY_BATCH_SIZE, 250]);
    // Unordered on every batch: one duplicate key must not abandon the rest of its batch.
    expect(target.inserts.every((i) => i.ordered === false)).toBe(true);
  });

  it('closes the cursor even when an insert fails', async () => {
    // Without the `finally`, a failed copy leaves a server-side cursor open until it times out.
    const source = fakeSource(docs(COPY_BATCH_SIZE + 5));
    const target = fakeTarget({ failOn: 1 });
    const error = await rejection(copyDocuments(source.collection, target.collection));
    expect(error.message).toContain('duplicate key');
    expect(source.cursorState.closed).toBe(1);
  });

  it('stops reading once the signal aborts', async () => {
    const source = fakeSource(docs(3 * COPY_BATCH_SIZE));
    const target = fakeTarget();
    const controller = new AbortController();
    controller.abort();

    const copied = await copyDocuments(source.collection, target.collection, {
      signal: controller.signal
    });

    expect(copied).toBe(0);
    expect(target.inserts).toEqual([]);
    // One document is pulled before the check, which is what makes the abort observable at all.
    expect(source.cursorState.delivered).toBe(1);
    expect(source.cursorState.closed).toBe(1);
  });
});

describe('copyIndexes', () => {
  const fakeIndexSource = (indexes: Document[]) =>
    ({
      async indexes() {
        return indexes;
      }
    }) as unknown as Collection;

  const fakeIndexTarget = () => {
    const created: Array<[unknown, unknown]> = [];
    return {
      created,
      collection: {
        async createIndex(key: unknown, options: unknown) {
          created.push([key, options]);
          return 'ok';
        }
      } as unknown as Collection
    };
  };

  it('skips the _id_ index the server makes for itself', async () => {
    const target = fakeIndexTarget();
    const created = await copyIndexes(
      fakeIndexSource([{ name: '_id_', key: { _id: 1 }, v: 2 }]),
      target.collection
    );
    expect(created).toBe(0);
    expect(target.created).toEqual([]);
  });

  it('recreates each index with its key and the options that survive the trip', async () => {
    const target = fakeIndexTarget();
    const created = await copyIndexes(
      fakeIndexSource([
        { name: '_id_', key: { _id: 1 }, v: 2 },
        { name: 'email_1', key: { email: 1 }, unique: true, v: 2, ns: 'shop.users' },
        {
          name: 'ttl',
          key: { createdAt: 1 },
          expireAfterSeconds: 3600,
          collation: { locale: 'en', version: '57.1' }
        }
      ]),
      target.collection
    );

    expect(created).toBe(2);
    expect(target.created[0]).toEqual([{ email: 1 }, { name: 'email_1', unique: true }]);
    expect(target.created[1]).toEqual([
      { createdAt: 1 },
      { name: 'ttl', expireAfterSeconds: 3600, collation: { locale: 'en' } }
    ]);
  });

  it('reports zero for a collection with no indexes at all', async () => {
    const target = fakeIndexTarget();
    expect(await copyIndexes(fakeIndexSource([]), target.collection)).toBe(0);
  });

  it('lets a rejected index surface rather than counting it as created', async () => {
    const source = fakeIndexSource([{ name: 'bad', key: { a: 1 } }]);
    const target = {
      async createIndex() {
        throw new Error('Index build failed');
      }
    } as unknown as Collection;
    const error = await rejection(copyIndexes(source, target));
    expect(error.message).toBe('Index build failed');
  });
});
