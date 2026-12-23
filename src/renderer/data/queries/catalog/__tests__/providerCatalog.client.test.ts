/**
 * The providerCatalog reads. `cachedResourcesQuery` holds EVERY cached row in one entry, so its
 * fetcher follows the route's cursor to the last page: a reader that got the first 500 rows only
 * would lose every database past them in the palette, the sidebar's closed lists and the MCP modal.
 */
import { createQuery, createRoot, defineController, queryEngine } from '@kontsedal/olas-core';
import { cachedResourcesQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { describe, expect, it, vi } from 'vitest';

const row = (i: number) => ({
  connectionId: 'c1',
  listing: { state: 'complete', listedAt: 1 },
  item: { kind: 'database', name: `db${i}` }
});

const reader = defineController((ctx) => ({
  rows: createQuery(ctx, cachedResourcesQuery, { key: () => [] as [] })
}));

describe('cachedResourcesQuery', () => {
  it('reads every page, following the cursor until the route says there is none', async () => {
    const query = vi.fn(async (input: { cursor?: string; pageSize: number }) => {
      const start = input.cursor ? Number(input.cursor) : 0;
      const items = Array.from({ length: Math.min(input.pageSize, 1200 - start) }, (_, i) =>
        row(start + i)
      );
      const end = start + items.length;
      return { items, nextCursor: end < 1200 ? String(end) : null };
    });
    const root = createRoot(reader, {
      deps: { trpc: { providerCatalog: { listCachedResources: { query } } } } as never,
      queries: queryEngine()
    });

    const rows = await root.api.rows.firstValue();
    expect(rows).toHaveLength(1200);
    expect(rows[1199]?.item.name).toBe('db1199');
    expect(query.mock.calls.map(([input]) => input.cursor)).toEqual([undefined, '500', '1000']);
    root.dispose();
  });
});
