import {
  fetchSqlCachedObjects,
  MAX_INDEX_BYTES,
  MAX_SQL_OBJECTS,
  PALETTE_KINDS
} from '@renderer/data/queries/catalog/sqlCachedObjects';
import { describe, expect, it, vi } from 'vitest';

/**
 * The palette's shared local index: every page of each engine's cache through the one route, the
 * palette's kinds, the coverage, the bound, and one restart on a stale cursor.
 */

const pg = (kind: string, name: string, extra: Record<string, unknown> = {}) => ({
  connectionId: 'pg1',
  cachedAt: 5,
  item: {
    locator: {
      version: 1,
      providerId: 'postgresql',
      kind,
      database: 'warehouse',
      schema: 'sales',
      name,
      ...extra
    },
    parentKey: 'sales-key',
    metadata:
      kind === 'function'
        ? { kind, signature: 'integer' }
        : kind === 'table'
          ? { kind, estimatedRows: 40, partitioned: false, canSelectTable: true }
          : { kind }
  }
});
const ch = (kind: string, name: string, database = 'events') => ({
  connectionId: 'ch1',
  cachedAt: 5,
  item: {
    locator: { version: 1, providerId: 'clickhouse', kind, database, name },
    parentKey: `db:${database}`,
    metadata: { kind }
  }
});
const sq = (kind: string, name: string) => ({
  connectionId: 'sq1',
  cachedAt: 5,
  item: {
    locator: { version: 1, providerId: 'sqlite', kind, name },
    parentKey: 'root',
    metadata: { kind }
  }
});

type Input = { providerId: string; cursor?: string; kinds?: string[]; pageSize?: number };
const page = (
  providerId: string,
  items: unknown[],
  nextCursor: string | null = null,
  extra = {}
) => ({
  providerId,
  items,
  nextCursor,
  snapshot: 's1',
  ...extra
});
const trpcOf = (query: (input: Input) => Promise<unknown>) => ({
  providerCatalog: { listCachedResources: { query: vi.fn(query) } }
});
/** The wire error of a stale cursor, as the client sees it. */
const stale = () =>
  Object.assign(new Error('The cached catalog changed. Read it again.'), {
    data: { code: 'BAD_REQUEST', appCode: 'CATALOG_TOKEN_INVALID' }
  });

describe('the shared local index of Ctrl+K', () => {
  it("reads every engine through listCachedResources, every page, with the engine's kinds", async () => {
    const trpc = trpcOf(async (input) => {
      if (input.providerId === 'postgresql') {
        return input.cursor === undefined
          ? page('postgresql', [pg('table', 'orders'), pg('sequence', 'ids')], 'c2', {
              coverage: [
                { connectionId: 'pg1', parentKey: 'sales-key', state: 'complete', listedAt: 5 }
              ]
            })
          : page('postgresql', [pg('function', 'total', { inputTypes: [] }), pg('type', 'mood')]);
      }
      if (input.providerId === 'clickhouse')
        return page('clickhouse', [ch('dictionary', 'countries')]);
      return page('sqlite', [
        sq('table', 'items'),
        sq('index', 'items_by_n'),
        sq('view', 'recent')
      ]);
    });
    const index = await fetchSqlCachedObjects(trpc as never, undefined);
    expect(index.objects.map((o) => [o.providerId, o.kind, o.name, o.database, o.schema])).toEqual([
      ['postgresql', 'table', 'orders', 'warehouse', 'sales'],
      ['postgresql', 'sequence', 'ids', 'warehouse', 'sales'],
      ['postgresql', 'function', 'total', 'warehouse', 'sales'],
      ['postgresql', 'type', 'mood', 'warehouse', 'sales'],
      ['clickhouse', 'dictionary', 'countries', 'events', null],
      ['sqlite', 'table', 'items', 'main', null],
      ['sqlite', 'view', 'recent', 'main', null]
    ]);
    expect(index.objects[0]).toMatchObject({
      estimatedRows: 40,
      parentKey: 'sales-key',
      cachedAt: 5
    });
    expect(index.objects[2]?.signature).toBe('integer');
    expect(index.objects[0]?.locatorKey).toBe(
      JSON.stringify([1, 'postgresql', 'table', 'warehouse', 'sales', 'orders'])
    );
    expect(index.coverage).toEqual([
      { connectionId: 'pg1', parentKey: 'sales-key', state: 'complete', listedAt: 5 }
    ]);
    expect(index.truncated).toBe(false);
    const calls = trpc.providerCatalog.listCachedResources.query.mock.calls.map(([input]) => input);
    expect(calls.map((input) => [input.providerId, input.cursor])).toEqual([
      ['postgresql', undefined],
      ['postgresql', 'c2'],
      ['clickhouse', undefined],
      ['sqlite', undefined]
    ]);
    // The kinds go in the request, so no database or schema row is sent.
    expect(calls[0]?.kinds).toEqual([...PALETTE_KINDS.postgresql]);
    expect(calls[3]?.kinds).toEqual(['table', 'view']);
  });

  it('stops at 10,000 objects and says the index is cut', async () => {
    const many = Array.from({ length: MAX_SQL_OBJECTS + 10 }, (_, i) => ch('table', `t${i}`));
    const trpc = trpcOf(async (input) =>
      input.providerId === 'clickhouse'
        ? page('clickhouse', many, 'more')
        : page(input.providerId, [])
    );
    const index = await fetchSqlCachedObjects(trpc as never, undefined);
    expect(index.objects).toHaveLength(MAX_SQL_OBJECTS);
    expect(index.truncated).toBe(true);
    // The full index asks for no further ClickHouse page; SQLite still reads one row for its
    // coverage.
    const calls = trpc.providerCatalog.listCachedResources.query.mock.calls.map(([input]) => input);
    expect(calls.map((input) => [input.providerId, input.cursor, input.pageSize])).toEqual([
      ['postgresql', undefined, 500],
      ['clickhouse', undefined, 500],
      ['sqlite', undefined, 1]
    ]);
  });

  it("keeps a later engine's coverage when an earlier one fills the bound", async () => {
    const many = Array.from({ length: MAX_SQL_OBJECTS + 1 }, (_, i) => pg('table', `t${i}`));
    const trpc = trpcOf(async (input) =>
      input.providerId === 'postgresql'
        ? page('postgresql', many, 'more')
        : page(
            input.providerId,
            input.providerId === 'sqlite' ? [sq('table', 'items')] : [],
            null,
            {
              coverage: [
                {
                  connectionId: input.providerId === 'sqlite' ? 'sq1' : 'ch1',
                  parentKey: 'root',
                  state: 'complete',
                  listedAt: 1
                }
              ]
            }
          )
    );
    const index = await fetchSqlCachedObjects(trpc as never, undefined);
    expect(index.truncated).toBe(true);
    expect(index.objects.filter((o) => o.providerId === 'sqlite')).toEqual([]);
    expect(index.coverage.map((entry) => entry.connectionId).sort()).toEqual(['ch1', 'sq1']);
  });

  it('stops at 4 MiB of row text, long names first', async () => {
    const long = 'n'.repeat(64 * 1024);
    const rows = Array.from({ length: 80 }, (_, i) => pg('table', `${long}${i}`));
    const trpc = trpcOf(async (input) =>
      page(input.providerId, input.providerId === 'postgresql' ? rows : [])
    );
    const index = await fetchSqlCachedObjects(trpc as never, undefined);
    expect(index.objects.length).toBeLessThan(80);
    expect(index.objects.length).toBeGreaterThan(20);
    const bytes = index.objects.reduce((sum, o) => sum + o.name.length, 0);
    expect(bytes).toBeLessThanOrEqual(MAX_INDEX_BYTES);
    expect(index.truncated).toBe(true);
  });

  it('reads an engine again from its first page once after a stale cursor', async () => {
    let pages = 0;
    const trpc = trpcOf(async (input) => {
      if (input.providerId !== 'postgresql') return page(input.providerId, []);
      pages += 1;
      // The second page of the first read meets a listing that wrote.
      if (pages === 2) throw stale();
      return input.cursor === undefined
        ? page('postgresql', [pg('table', 'a')], 'c2')
        : page('postgresql', [pg('table', 'b')]);
    });
    const index = await fetchSqlCachedObjects(trpc as never, undefined);
    expect(index.objects.map((o) => o.name)).toEqual(['a', 'b']);
    expect(index.truncated).toBe(false);
  });

  it('keeps what it has and says it is cut after a second stale cursor', async () => {
    const trpc = trpcOf(async (input) => {
      if (input.providerId !== 'postgresql') {
        return page(input.providerId, input.providerId === 'sqlite' ? [sq('table', 'kept')] : []);
      }
      if (input.cursor !== undefined) throw stale();
      return page('postgresql', [pg('table', 'a')], 'c2');
    });
    const index = await fetchSqlCachedObjects(trpc as never, undefined);
    expect(index.objects.map((o) => o.name)).toEqual(['a', 'kept']);
    expect(index.truncated).toBe(true);
    // Two reads of PostgreSQL, each of two pages; then the other engines read on.
    const pgCalls = trpc.providerCatalog.listCachedResources.query.mock.calls.filter(
      ([input]) => input.providerId === 'postgresql'
    );
    expect(pgCalls).toHaveLength(4);
  });

  it('lets any other error through, so the query shows it', async () => {
    const trpc = trpcOf(async () => {
      throw new Error('the store is locked');
    });
    await expect(fetchSqlCachedObjects(trpc as never, undefined)).rejects.toThrow(
      'the store is locked'
    );
  });

  it('marks the index cut when the coverage list was cut', async () => {
    const trpc = trpcOf(async (input) =>
      page(
        input.providerId,
        [],
        null,
        input.providerId === 'sqlite' ? { coverageTruncated: true } : {}
      )
    );
    expect((await fetchSqlCachedObjects(trpc as never, undefined)).truncated).toBe(true);
  });
});
