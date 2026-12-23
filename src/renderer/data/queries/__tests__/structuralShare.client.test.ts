/**
 * `structuralShare: true` on the three queries that declare it, asserted as the property their
 * consumers actually depend on: **an equal refetch must hand back the SAME reference.**
 *
 * Deleting the field breaks nothing that reports as a failure, which is why it needs a test:
 *
 * - `queryTab.controller.ts` has a bare identity guard: `void dbSchemas.value`, then two writes.
 *   Its whole re-run gate is `Object.is` on the array. A `dbSchemasQuery` without
 *   `structuralShare` mints a new array on every refetch of an unchanged schema, so the guard
 *   re-runs and `emptyCollections.set(new Set())` writes a never-equal value behind it.
 * - `profilesQuery` is invalidated constantly (every database/collection/index sync, every
 *   MCP-originated change, every connect/disconnect) with many readers deriving off it.
 *
 * None of that is an assertion failure. It is a render loop or a heap exhaustion.
 *
 * Each `describe` holds a PAIR: an equal refetch keeps the reference, and a genuinely different
 * payload does not. The pair matters: a query that simply stopped updating would pass the first
 * case on its own.
 *
 * The fetchers all return a fresh deep copy, which is what the wire does: superjson allocates a
 * new object every time, so the query layer is the only thing that can restore identity.
 */
import { createQuery, createRoot, defineController, queryEngine } from '@kontsedal/olas-core';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** A fetcher handing back a FRESH deep copy of whatever the box currently holds. */
function freshEach<T>(initial: T) {
  const box = { payload: initial };
  const query = vi.fn(async () => JSON.parse(JSON.stringify(box.payload)) as T);
  return { box, query };
}

const SCHEMAS: DbSchema[] = [
  { collectionName: 'orders', schema: { fields: {}, sampleSize: 10 } as never }
];

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
});

/**
 * One subscription plus an effect over its `data`. `runs` is the number the consumers care
 * about: an identity guard re-runs exactly this often, so a stable reference must hold it
 * flat across an equal refetch.
 */
function watch<T>(
  subscribe: (ctx: Parameters<Parameters<typeof defineController>[0]>[0]) => { data: { value: T } },
  deps: unknown
) {
  let runs = 0;
  let last: T | undefined;
  const controller = defineController((ctx) => {
    const sub = subscribe(ctx);
    ctx.effect(() => {
      last = sub.data.value;
      runs += 1;
    });
    return {};
  });
  const root = createRoot(controller, { deps: deps as never, queries: queryEngine() });
  dispose = () => root.dispose();
  return { seen: () => last, runs: () => runs };
}

describe('dbSchemasQuery — structuralShare', () => {
  const mount = (query: unknown) =>
    watch<DbSchema[] | undefined>(
      (ctx) =>
        createQuery(ctx, dbSchemasQuery, { key: () => ['conn-1', 'testdb'] as [string, string] }),
      { trpc: { connectionTree: { getDbSchemas: { query } } } }
    );

  it('hands back the SAME array when a refetch brings an equal payload', async () => {
    const { query } = freshEach(SCHEMAS);
    const w = mount(query);

    await vi.waitFor(() => expect(w.seen()).toBeDefined());
    const first = w.seen();
    const runsAfterFirst = w.runs();

    await dbSchemasQuery.invalidate('conn-1', 'testdb');

    // The fetcher really did allocate a second array; the query layer is what collapses it.
    expect(query).toHaveBeenCalledTimes(2);
    // Asserted FIRST because it is the damage: this count IS how often `queryTab`'s identity guard
    // re-runs.
    expect(w.runs()).toBe(runsAfterFirst);
    expect(w.seen()).toBe(first);
  });

  it('mints a new identity when the schemas genuinely change', async () => {
    const { box, query } = freshEach(SCHEMAS);
    const w = mount(query);

    await vi.waitFor(() => expect(w.seen()).toBeDefined());
    const first = w.seen();

    box.payload = [
      ...SCHEMAS,
      { collectionName: 'customers', schema: { fields: {}, sampleSize: 10 } as never }
    ];
    await dbSchemasQuery.invalidate('conn-1', 'testdb');

    await vi.waitFor(() => expect(w.seen()).toHaveLength(2));
    expect(w.seen()).not.toBe(first);
  });
});

describe('profilesQuery — structuralShare', () => {
  // The profiles, with no database tree.
  const TREE = [{ id: 'conn-1', name: 'Local', color: '#336699' }];
  const mount = (box: { payload: typeof TREE }) => {
    const providerProfiles = fakeProfileRoutes(() => box.payload);
    const w = watch<unknown[] | undefined>(
      (ctx) => createQuery(ctx, profilesQuery, { key: () => [] as [] }) as never,
      { trpc: { providerProfiles } }
    );
    return { ...w, list: providerProfiles.list.query };
  };

  it('hands back the SAME tree when a refetch brings an equal payload', async () => {
    const w = mount({ payload: TREE });

    await vi.waitFor(() => expect(w.seen()).toBeDefined());
    const first = w.seen();
    const runsAfterFirst = w.runs();

    await profilesQuery.invalidate();

    expect(w.list).toHaveBeenCalledTimes(2);
    expect(w.runs()).toBe(runsAfterFirst);
    expect(w.seen()).toBe(first);
  });

  it('mints a new identity when a profile changes', async () => {
    const box = { payload: TREE };
    const w = mount(box);

    await vi.waitFor(() => expect(w.seen()).toBeDefined());
    const first = w.seen();

    box.payload = [{ id: 'conn-1', name: 'Renamed', color: '#336699' }];
    await profilesQuery.invalidate();

    await vi.waitFor(() => expect((w.seen()?.[0] as { name: string })?.name).toBe('Renamed'));
    expect(w.seen()).not.toBe(first);
  });
});

describe('catalogDescriptionsQuery — structuralShare', () => {
  const PAGE = {
    listing: { state: 'complete', listedAt: 1 },
    items: [
      {
        locator: { providerId: 'mongodb', version: 1, kind: 'database', database: 'testdb' },
        kind: 'database',
        listing: { state: 'complete', listedAt: 1 },
        stats: null,
        collectionCount: 2
      }
    ]
  };
  const mount = (query: unknown) =>
    watch<typeof PAGE | undefined>(
      (ctx) =>
        createQuery(ctx, catalogDescriptionsQuery, {
          key: () => ['conn-1', null] as [string, string | null]
        }) as never,
      { trpc: { providerCatalog: { describeChildren: { query } } } }
    );

  it('hands back the SAME page when a refetch brings an equal payload', async () => {
    const { query } = freshEach(PAGE);
    const w = mount(query);

    await vi.waitFor(() => expect(w.seen()).toBeDefined());
    const first = w.seen();
    const runsAfterFirst = w.runs();

    await catalogDescriptionsQuery.invalidate('conn-1', null);

    expect(query).toHaveBeenCalledTimes(2);
    expect(w.runs()).toBe(runsAfterFirst);
    expect(w.seen()).toBe(first);
  });
});
