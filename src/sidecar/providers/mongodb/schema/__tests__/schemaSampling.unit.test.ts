import { describe, expect, it } from 'bun:test';
import type { SchemaField } from '@shared/connectionTypes';
import {
  analyzeDocuments,
  analyzeDocumentsWithLimit,
  collectValueSample,
  promoteDocument,
  sampleCollection
} from '@sidecar/providers/mongodb/schema/schemaSampling';
import { Binary, BSON, DBRef, Double, Int32, Long, ObjectId } from 'mongodb';

/**
 * A fake `$sample` cursor: yields the documents, and records a close. `for await` over the real
 * driver cursor behaves the same way for the parts this module uses.
 */
function fakeCollection(documents: unknown[]) {
  const calls: { pipeline: unknown; options: unknown }[] = [];
  let closed = false;
  const collection = {
    aggregate(pipeline: unknown, options: unknown) {
      calls.push({ pipeline, options });
      return {
        close() {
          closed = true;
          return Promise.resolve();
        },
        async *[Symbol.asyncIterator]() {
          for (const doc of documents) {
            if (closed) return;
            yield doc;
          }
        }
      };
    }
  };
  return { collection: collection as never, calls, isClosed: () => closed };
}

describe('sampleCollection', () => {
  it('passes no limit when the caller sets none, as Analyze Schema always has', async () => {
    const { collection, calls } = fakeCollection([{ a: 1 }]);
    await sampleCollection(collection, 5);
    expect(calls[0]).toEqual({ pipeline: [{ $sample: { size: 5 } }], options: {} });
  });

  it('sends maxTimeMS and batchSize with the command', async () => {
    const { collection, calls } = fakeCollection([{ a: 1 }]);
    await sampleCollection(collection, 5, { maxTimeMS: 3000, batchSize: 10 });
    expect(calls[0]?.options).toEqual({ maxTimeMS: 3000, batchSize: 10 });
  });

  it('asks for unpromoted values when told to, so Int32 and Double stay apart', async () => {
    const { collection, calls } = fakeCollection([{ a: 1 }]);
    await sampleCollection(collection, 5, { promoteValues: false });
    expect(calls[0]?.options).toEqual({ promoteValues: false });
  });

  it('stops at the byte budget and keeps the document that crossed it', async () => {
    const big = { blob: 'x'.repeat(1000) };
    const size = BSON.calculateObjectSize(big);
    const { collection } = fakeCollection([big, big, big, big]);
    const sample = await sampleCollection(collection, 4, { maxBytes: size * 2 - 1 });
    expect(sample.documents).toHaveLength(2);
    expect(sample.stoppedAtByteLimit).toBe(true);
    expect(sample.bytes).toBe(size * 2);
  });

  it('reports the byte limit only when it cut the sample short', async () => {
    const doc = { a: 1 };
    const { collection } = fakeCollection([doc, doc]);
    const sample = await sampleCollection(collection, 2, { maxBytes: 1 });
    expect(sample.documents).toHaveLength(1);
    expect(sample.stoppedAtByteLimit).toBe(true);
    const full = await sampleCollection(fakeCollection([doc]).collection, 1, { maxBytes: 1 });
    expect(full.stoppedAtByteLimit).toBe(false);
  });

  it('keeps cancelled live after the read ends', async () => {
    let stop: () => void = () => {};
    const { collection } = fakeCollection([{ a: 1 }]);
    const sample = await sampleCollection(collection, 1, { setStop: (fn) => (stop = fn) });
    expect(sample.cancelled).toBe(false);
    stop();
    expect(sample.cancelled).toBe(true);
  });
});

describe('analyzeDocuments', () => {
  const field = (fields: SchemaField[], ...path: string[]): SchemaField | undefined => {
    let level: SchemaField[] | undefined = fields;
    let found: SchemaField | undefined;
    for (const name of path) {
      found = level?.find((f) => f.name === name);
      level = found?.nested;
    }
    return found;
  };

  it('describes the fields the way Analyze Schema stores them', () => {
    const fields = analyzeDocuments([
      { _id: new ObjectId(), status: 'a', items: [{ qty: 1 }] },
      { _id: new ObjectId(), status: 'a' }
    ]);
    expect(fields.map((f) => f.name)).toEqual(['_id', 'items', 'status']);
    expect(field(fields, 'items')?.types).toEqual(['array<object>']);
    expect(field(fields, 'status')?.count).toBe(2);
  });

  it('names Int32 and Double apart when the sample is not promoted', () => {
    const fields = analyzeDocuments([{ qty: new Int32(2) }, { qty: new Double(2.5) }]);
    expect(field(fields, 'qty')?.types).toEqual(['Double', 'Int32']);
    expect(field(fields, 'qty')?.typeCounts).toEqual({ Double: 1, Int32: 1 });
  });

  it('does not take a document with a _bsontype or constructor key for a BSON value', () => {
    const fields = analyzeDocuments([
      { fake: { _bsontype: 'ObjectId' } },
      { other: { constructor: { name: 'ObjectId' } } }
    ]);
    expect(field(fields, 'fake')?.types).toEqual(['object']);
    expect(field(fields, 'other')?.types).toEqual(['object']);
  });

  it('types a DBRef and a subtype-4 Binary, and walks neither as a sub-document', () => {
    const fields = analyzeDocuments([
      { owner: new DBRef('users', new ObjectId()), uid: new Binary(Buffer.alloc(16), 4) }
    ]);
    expect(field(fields, 'owner')?.types).toEqual(['DBRef']);
    expect(field(fields, 'owner')?.nested).toBeUndefined();
    expect(field(fields, 'uid')?.types).toEqual(['UUID']);
  });

  it('counts a field under an array per item, and keeps the root count as well', () => {
    const fields = analyzeDocuments([
      { items: [{ sku: 'a' }, { sku: 'b' }, { name: 'no sku' }] },
      { items: [{ sku: 'c' }] }
    ]);
    const sku = field(fields, 'items', 'sku');
    expect(sku?.present).toBe(3);
    expect(sku?.eligible).toBe(4);
    expect(sku?.count).toBe(2);
    expect(field(fields, 'items')?.items).toBe(4);
  });

  it('counts each type, nulls included, so a Date that is often null shows its share', () => {
    const fields = analyzeDocuments([
      { shippedAt: new Date() },
      { shippedAt: null },
      { shippedAt: null }
    ]);
    expect(field(fields, 'shippedAt')?.typeCounts).toEqual({ Date: 1, null: 2 });
    expect(field(fields, 'shippedAt')?.present).toBe(3);
  });

  it('gives the same types whatever order an empty array comes in', () => {
    const docs = [{ tags: ['a'] }, { tags: [] }];
    const forward = field(analyzeDocuments(docs), 'tags');
    const backward = field(analyzeDocuments([...docs].reverse()), 'tags');
    expect(forward?.types).toEqual(['array<string>']);
    expect(backward?.types).toEqual(['array<string>']);
    expect(forward?.emptyArrays).toBe(1);
  });

  it('keeps 1 and "1" as two values, and marks a value found inside an array', () => {
    const fields = analyzeDocuments([{ code: 1 }, { code: '1' }, { tags: ['vip', 'vip'] }]);
    expect(field(fields, 'code')?.values).toEqual([
      { value: '1', type: 'number', count: 1 },
      { value: '1', type: 'string', count: 1 }
    ]);
    expect(field(fields, 'tags')?.values).toEqual([
      { value: 'vip', type: 'string', count: 2, item: true }
    ]);
  });

  it('gives up on values past 50 distinct or on long text, and never tracks _id', () => {
    const many = Array.from({ length: 51 }, (_, i) => ({
      _id: `id${i}`,
      email: `u${i}@example.com`
    }));
    const fields = analyzeDocuments([...many, { body: 'x'.repeat(201) }]);
    // The first 50 are kept for a field the user sets to "always"; the rules never offer them.
    expect(field(fields, 'email')?.values).toHaveLength(50);
    expect(field(fields, 'email')?.valuesOverflow).toBe(true);
    // Long text gives no values at all, so there is nothing to overflow.
    expect(field(fields, 'body')?.values).toBeUndefined();
    expect(field(fields, 'body')?.valuesOverflow).toBeUndefined();
    expect(field(fields, '_id')?.values).toBeUndefined();
    expect(field(fields, '_id')?.valuesOverflow).toBeUndefined();
  });

  it('stops following new paths at the limit, and says so', () => {
    const doc: Record<string, number> = {};
    for (let i = 0; i < 10; i++) doc[`d${i}`] = i;
    const limited = analyzeDocumentsWithLimit([doc], 4);
    expect(limited.fields).toHaveLength(4);
    expect(limited.pathLimit).toBe(4);
    expect(analyzeDocumentsWithLimit([doc]).pathLimit).toBeUndefined();
  });

  it('promotes a raw document the way the driver does by default', () => {
    const promoted = promoteDocument({ qty: new Int32(2), big: Long.fromNumber(5) }) as {
      qty: unknown;
      big: unknown;
    };
    expect(promoted.qty).toBe(2);
    expect(promoted.big).toBe(5);
  });
});

describe('collectValueSample', () => {
  it('keeps at most 32 distinct values for one path', () => {
    const docs = Array.from({ length: 50 }, (_, i) => ({ customerId: `c${i}` }));
    const path = collectValueSample(docs).find((p) => p.path === 'customerId');
    expect(path?.values).toHaveLength(32);
    expect(path?.documents).toBe(50);
    expect(path?.types).toEqual({ string: 50 });
  });

  it('counts a repeated value once', () => {
    const id = new ObjectId();
    const docs = [{ ref: id }, { ref: new ObjectId(id.toHexString()) }];
    expect(collectValueSample(docs)[0]?.values).toHaveLength(1);
  });

  it('follows every path of a wide document by default', () => {
    // No path limit by default: a reference past the 64th field of a wide document must still be
    // looked at, whatever its type.
    const doc: Record<string, unknown> = { _id: new ObjectId() };
    for (let i = 0; i < 300; i++) doc[`f${i}`] = i;
    expect(collectValueSample([doc])).toHaveLength(301);
  });

  it('follows at most maxPaths paths, says so once, and always keeps _id', () => {
    const doc: Record<string, unknown> = {};
    for (let i = 0; i < 100; i++) doc[`f${i}`] = i;
    doc['_id'] = new ObjectId();
    let told = 0;
    const paths = collectValueSample([doc, doc], {
      maxPaths: 64,
      onPathLimit: () => {
        told += 1;
      }
    });
    expect(paths).toHaveLength(64);
    expect(paths[0]?.path).toBe('_id');
    expect(told).toBe(1);
  });

  it('does not report a limit it did not reach', () => {
    let told = false;
    collectValueSample([{ a: 1, b: { c: 2 } }], {
      onPathLimit: () => {
        told = true;
      }
    });
    expect(told).toBe(false);
  });

  it('reads a path through an array like a query path, with the count per document', () => {
    const docs = [
      { items: [{ productId: 1 }, { productId: 2 }, { productId: 3 }] },
      { items: [{ productId: 4 }] }
    ];
    const path = collectValueSample(docs).find((p) => p.path === 'items.productId');
    expect(path?.inArray).toBe(true);
    expect(path?.perDocument).toEqual([3, 1]);
    expect(path?.values).toEqual([1, 2, 3, 4]);
  });

  it('counts every type a path holds, so a mixed reference shows', () => {
    const docs = [{ orderId: new ObjectId() }, { orderId: new ObjectId().toHexString() }];
    expect(collectValueSample(docs)[0]?.types).toEqual({ ObjectId: 1, string: 1 });
  });

  it('keeps no value for long text', () => {
    const path = collectValueSample([{ body: 'x'.repeat(200) }])[0];
    expect(path?.values).toHaveLength(0);
    expect(path?.types).toEqual({ string: 1 });
  });

  it('records the collection a DBRef names', () => {
    const id = new ObjectId();
    const path = collectValueSample([{ owner: new DBRef('users', id) }])[0];
    expect(path?.dbRefCollections).toEqual({ users: 1 });
    expect(path?.values).toEqual([id]);
  });
});
