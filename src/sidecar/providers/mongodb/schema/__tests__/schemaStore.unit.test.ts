import { describe, expect, it } from 'bun:test';
import type { CollectionSchema, SchemaCuration, SchemaField } from '@shared/connectionTypes';
import {
  SchemaStore,
  type SchemaStoreRepository
} from '@sidecar/providers/mongodb/schema/schemaStore';

/** An in-memory repository, so the store's rules are tested without SQLite. */
function memoryRepository(initial: CollectionSchema | null = null) {
  let stored: CollectionSchema | null = initial;
  let curation: SchemaCuration | null = null;
  let writes = 0;
  const repository: SchemaStoreRepository = {
    getCollectionSchema: async () => stored,
    updateCollectionSchema: async (_c, _d, _n, schema) => {
      // A tick between the read and the write, the gap a second writer would use.
      await Promise.resolve();
      stored = schema;
      writes += 1;
      return true;
    },
    getSchemaCuration: () => curation,
    setSchemaCuration: (_c, _d, _n, next) => {
      curation = next;
    },
    deleteSchemaCuration: () => {
      curation = null;
    }
  };
  return {
    repository,
    stored: () => stored,
    curation: () => curation,
    writes: () => writes
  };
}

const ref = { connectionId: 'c1', dbName: 'shop', collectionName: 'orders' };

const status = (count: number): SchemaField => ({
  name: 'status',
  types: ['string'],
  count,
  values: [
    { value: 'open', type: 'string', count: Math.ceil(count * 0.6) },
    { value: 'closed', type: 'string', count: count - Math.ceil(count * 0.6) }
  ]
});

function clock(start = Date.parse('2026-09-30T10:00:00.000Z')) {
  let now = start;
  return { now: () => now, tick: (ms: number) => (now += ms) };
}

describe('SchemaStore', () => {
  it('stores an analysis with its values projected, and says where it came from', async () => {
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, clock().now);
    const result = await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: '2026-09-30T09:59:00.000Z',
      origin: 'modal',
      documentCount: 480
    });
    expect(result.written).toBe(true);
    expect(memory.stored()).toMatchObject({
      version: 2,
      origin: 'modal',
      documentCount: 480,
      fields: [{ name: 'status', enumValues: ['open', 'closed'] }]
    });
  });

  it('keeps a value the user added through every later analysis', async () => {
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, clock().now);
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: 'a',
      origin: 'modal'
    });
    await store.editCuration(ref, { kind: 'addValue', path: ['status'], value: 'on-hold' });
    await store.commitAnalysis(ref, {
      fields: [status(40)],
      sampleSize: 40,
      sampledAt: 'b',
      origin: 'mcp'
    });
    expect(memory.stored()?.fields[0]?.enumValues).toEqual(['open', 'closed', 'on-hold']);
  });

  it('refuses an analysis that started before the stored one', async () => {
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, clock().now);
    await store.commitAnalysis(ref, {
      fields: [status(1000)],
      sampleSize: 1000,
      sampledAt: '2026-09-30T10:00:05.000Z',
      origin: 'modal'
    });
    const late = await store.commitAnalysis(ref, {
      fields: [status(10)],
      sampleSize: 10,
      sampledAt: '2026-09-30T10:00:00.000Z',
      origin: 'editor'
    });
    expect(late).toMatchObject({ written: false, reason: 'older' });
    expect(memory.stored()?.sampleSize).toBe(1000);
  });

  it('lets the Map write only a larger sample', async () => {
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, clock().now);
    await store.commitAnalysis(ref, {
      fields: [status(500)],
      sampleSize: 500,
      sampledAt: 'a',
      origin: 'modal'
    });
    const smaller = await store.commitAnalysis(ref, {
      fields: [status(100)],
      sampleSize: 100,
      sampledAt: 'b',
      origin: 'databaseMap',
      onlyIfLarger: true
    });
    expect(smaller).toMatchObject({ written: false, reason: 'smaller' });
  });

  it('keeps a value an old schema offered and the new sample never saw, marked for review', async () => {
    const old: CollectionSchema = {
      fields: [{ name: 'status', types: ['string'], count: 5, enumValues: ['open', 'on-hold'] }],
      sampleSize: 5,
      analyzedAt: '2026-01-01T00:00:00.000Z'
    };
    const memory = memoryRepository(old);
    const store = new SchemaStore(memory.repository, clock().now);
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: 'a',
      origin: 'modal'
    });
    expect(memory.stored()?.fields[0]?.enumValues).toEqual(['open', 'closed', 'on-hold']);
    expect(memory.curation()?.fields[0]?.edits?.[0]).toMatchObject({
      value: 'on-hold',
      legacy: true
    });
  });

  it('recomputes values on a curation edit without moving analyzedAt', async () => {
    const time = clock();
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, time.now);
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: 'a',
      origin: 'modal'
    });
    const analyzedAt = memory.stored()?.analyzedAt;
    time.tick(60_000);
    const { schema } = await store.editCuration(ref, {
      kind: 'removeValue',
      path: ['status'],
      value: 'closed'
    });
    expect(schema?.analyzedAt).toBe(analyzedAt);
    expect(schema?.fields[0]?.enumValues).toEqual(['open']);
  });

  it('keeps an edit made while an analysis is being saved', async () => {
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, clock().now);
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: 'a',
      origin: 'modal'
    });
    // Both start before either has written. The lock orders them, so neither overwrites the other.
    await Promise.all([
      store.commitAnalysis(ref, {
        fields: [status(30)],
        sampleSize: 30,
        sampledAt: 'b',
        origin: 'editor'
      }),
      store.editCuration(ref, { kind: 'addValue', path: ['status'], value: 'on-hold' })
    ]);
    expect(memory.stored()?.sampleSize).toBe(30);
    expect(memory.stored()?.fields[0]?.enumValues).toContain('on-hold');
  });

  it('marks a write from Monghoul once, and the next analysis clears it', async () => {
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, clock().now);
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: 'a',
      origin: 'modal'
    });
    await store.markChanged(ref);
    const marked = memory.stored()?.changedAt;
    const writes = memory.writes();
    await store.markChanged(ref);
    expect(memory.writes()).toBe(writes);
    expect(marked).toBeString();
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: 'b',
      origin: 'modal'
    });
    expect(memory.stored()?.changedAt).toBeUndefined();
  });

  it('keeps a second write that lands while a sample runs', async () => {
    const memory = memoryRepository();
    const time = clock();
    const store = new SchemaStore(memory.repository, time.now);
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt: new Date(time.now()).toISOString(),
      origin: 'modal'
    });
    time.tick(1000);
    await store.markChanged(ref);
    time.tick(1000);
    const sampledAt = new Date(time.now()).toISOString();
    time.tick(1000);
    await store.markChanged(ref);
    time.tick(1000);
    await store.commitAnalysis(ref, {
      fields: [status(20)],
      sampleSize: 20,
      sampledAt,
      origin: 'modal'
    });
    expect(memory.stored()?.changedAt).toBeString();
  });

  it('marks nothing on a collection that has no schema', async () => {
    const memory = memoryRepository();
    const store = new SchemaStore(memory.repository, clock().now);
    await store.markChanged(ref);
    expect(memory.writes()).toBe(0);
  });
});
