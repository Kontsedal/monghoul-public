import { computed, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createProviderReferences } from '@renderer/features/sqlQuery/providerQuery.references';
import { sqlKeyText } from '@renderer/results/resultViewer.references';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { SqlCell, SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * A SQL result's lookups: MongoDB's links module with the SQL adapter. A column links when a
 * declared key starts with it and the result holds the key's other columns one time each; the value
 * is each key column's text; Open and Find references write a SQL draft that runs nothing.
 */

const HINTS: RelationshipHint[] = [
  {
    id: 'catalog:sales.orders:orders_customer_fk',
    source: { collection: 'sales.orders', path: 'customer_id', columns: ['customer_id', 'region'] },
    target: { collection: 'sales.customers', path: 'id', columns: ['id', 'region'] },
    shown: 'verified',
    summary: 'Declared foreign key orders_customer_fk.',
    many: false,
    as: 'customers'
  },
  {
    id: 'catalog:sales.customers:customers_region_fk',
    source: { collection: 'sales.customers', path: 'region_code' },
    target: { collection: 'sales.regions', path: 'code', columns: ['code'] },
    shown: 'verified',
    summary: 'Declared foreign key customers_region_fk.',
    many: false,
    as: 'regions'
  }
];

const ANCHOR = { left: 10, top: 20, bottom: 40 };

const resultOf = (operationId: string, sourced = true): SqlResult =>
  ({
    operationId,
    payload: {
      kind: 'tabular',
      columns: [
        { id: 'c0', ordinal: 0, name: 'id', ...(sourced ? { source: { relationOid: '1' } } : {}) },
        { id: 'c1', ordinal: 1, name: 'customer_id' },
        { id: 'c2', ordinal: 2, name: 'region' }
      ],
      rows: []
    }
  }) as unknown as SqlResult;

type Sources = Record<string, { collection: string; column: string; repeated?: true }>;

const ORDER_SOURCES: Sources = {
  c0: { collection: 'sales.orders', column: 'id' },
  c1: { collection: 'sales.orders', column: 'customer_id' },
  c2: { collection: 'sales.orders', column: 'region' }
};

function setup(
  options: {
    sources?: (operationId: string) => Promise<Sources>;
    document?: Record<string, unknown> | null;
    /** The draft's engine and the map's lines: PostgreSQL's when absent. */
    providerId?: string;
    hints?: RelationshipHint[];
    result?: SqlResult;
  } = {}
) {
  const result = signal<SqlResult | null>(options.result ?? resultOf('op-1'));
  const previous = signal(false);
  const resultSources = vi.fn(async ({ operationId }: { operationId: string }) =>
    options.sources ? options.sources(operationId) : ORDER_SOURCES
  );
  const follow = vi.fn(async () => ({
    document: options.document === undefined ? { id: 7, region: 'eu' } : options.document,
    ms: 3
  }));
  const create = vi.fn(async (_input: unknown) => ({ id: 'new-tab' }));
  const requestFocus = vi.fn();
  const c = createTestController(
    defineController((ctx) =>
      createProviderReferences(ctx, {
        tabId: 'tab-1',
        connectionId: signal<string | undefined>('pg-1'),
        database: computed(() => 'shop'),
        result,
        previous,
        ...(options.providerId
          ? { providerId: signal<string | undefined>(options.providerId) }
          : {})
      })
    ),
    {
      deps: {
        trpc: {
          databaseMap: {
            getHints: { query: async () => ({ relationships: options.hints ?? HINTS }) },
            followReference: { query: follow }
          },
          providerTabs: { resultSources: { query: resultSources }, create: { mutate: create } }
        },
        editorBuffer: { requestFocus },
        toast: { error: vi.fn(), success: vi.fn() }
      } as never,
      props: undefined
    }
  );
  return { c, result, previous, resultSources, follow, create, requestFocus };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('the lookups of a SQL result', () => {
  it("links a key's first column by the text of every key column, in key order", async () => {
    const { c, resultSources } = setup();
    await flush();
    expect(resultSources).toHaveBeenCalledTimes(1);
    expect(resultSources).toHaveBeenCalledWith({ tabId: 'tab-1', operationId: 'op-1' });
    expect([...c.api.references.value]).toEqual([['c1', HINTS[0]]]);
    expect(c.api.noun).toBe('row');
    expect(c.api.likely.value.size).toBe(0);
    // A sourced column can become a relationship by hand.
    expect(c.api.canAddRelationship.value).toBe(true);
    const cells: Record<string, SqlCell> = { c0: '1', c1: '7', c2: 'eu' };
    const keyValue = c.api.keyValueOf.value;
    expect(keyValue('c1', (id) => cells[id])).toEqual(['7', 'eu']);
    // A NULL or a cut key column names no row; a column that starts no key has no value.
    expect(keyValue('c1', (id) => (id === 'c2' ? null : cells[id]))).toBeUndefined();
    expect(
      keyValue('c1', (id) =>
        id === 'c2' ? { kind: 'truncated', prefix: 'e', originalBytes: 9000 } : cells[id]
      )
    ).toBeUndefined();
    expect(keyValue('c0', (id) => cells[id])).toBeUndefined();
    c.dispose();
  });

  it('a key whose other column is missing, or in the result two times, does not link', async () => {
    for (const sources of [
      { c1: ORDER_SOURCES['c1']! },
      { ...ORDER_SOURCES, c3: { collection: 'sales.orders', column: 'region' } }
    ] as Sources[]) {
      const { c } = setup({ sources: async () => sources });
      await flush();
      expect(c.api.references.value.size).toBe(0);
      c.dispose();
    }
    // A single-column key links on its own column.
    const { c } = setup({
      sources: async () => ({ c4: { collection: 'sales.customers', column: 'region_code' } })
    });
    await flush();
    expect([...c.api.references.value.keys()]).toEqual(['c4']);
    expect(c.api.keyValueOf.value('c4', () => 'n')).toBe('n');
    c.dispose();
  });

  it('a composite key of a table the result reads two times does not link', async () => {
    // `SELECT a.customer_id, a.region, b.customer_id FROM orders a JOIN orders b ...`: the server
    // names one table and column for both aliases, so `b.customer_id` could pair with `a.region`.
    for (const sources of [
      { ...ORDER_SOURCES, c3: { collection: 'sales.orders', column: 'customer_id' } },
      { ...ORDER_SOURCES, c3: { collection: 'sales.orders', column: 'id' } }
    ] as Sources[]) {
      const { c } = setup({ sources: async () => sources });
      await flush();
      expect(c.api.references.value.size).toBe(0);
      c.dispose();
    }
    // A single-column key links in a self-join: each value is one row's key.
    const { c } = setup({
      sources: async () => ({
        c4: { collection: 'sales.customers', column: 'region_code' },
        c5: { collection: 'sales.customers', column: 'region_code' }
      })
    });
    await flush();
    expect([...c.api.references.value.keys()]).toEqual(['c4', 'c5']);
    c.dispose();
  });

  it('a composite key of a table the statement reads two times does not link', async () => {
    // `SELECT a.id, a.customer_id, b.region FROM orders a JOIN orders b ...` shows each column one
    // time; the sidecar reads the statement and marks the table's columns `repeated`.
    const repeated = Object.fromEntries(
      Object.entries(ORDER_SOURCES).map(([id, source]) => [id, { ...source, repeated: true }])
    ) as Sources;
    const { c } = setup({ sources: async () => repeated });
    await flush();
    expect(c.api.references.value.size).toBe(0);
    expect(c.api.keyValueOf.value('c1', () => '7')).toBeUndefined();
    c.dispose();
    // A single-column key still links: each value is one row's key.
    const single = setup({
      sources: async () => ({
        c4: { collection: 'sales.customers', column: 'region_code', repeated: true }
      })
    });
    await flush();
    expect([...single.c.api.references.value.keys()]).toEqual(['c4']);
    single.c.dispose();
  });

  it('peeks at the row by its key columns, and goes deeper by the texts of the peeked row', async () => {
    const { c, follow } = setup({ document: { id: 7, region: 'eu', region_code: 5 } });
    await flush();
    c.api.followReference('c1', ['7', 'eu'], ANCHOR, false);
    await flush();
    expect(follow).toHaveBeenLastCalledWith({
      connectionId: 'pg-1',
      dbName: 'shop',
      collection: 'sales.customers',
      path: 'id',
      columns: ['id', 'region'],
      value: ['7', 'eu']
    });
    expect(c.api.peek.value).toMatchObject({ status: 'found', ms: 3 });
    c.api.followInPeek(0, 'region_code', 5, ANCHOR, false);
    await flush();
    expect(follow).toHaveBeenLastCalledWith(
      expect.objectContaining({ collection: 'sales.regions', columns: ['code'], value: '5' })
    );
    expect(c.api.peeks.value).toHaveLength(2);
    c.dispose();
  });

  it('a deeper peek never takes a value the peek cut as a key', async () => {
    const { c, follow } = setup({ document: { id: 7, region: 'eu', region_code: 'x'.repeat(10) } });
    follow.mockImplementation(async () => ({
      document: { id: 7, region: 'eu', region_code: 'xxx… (cut: 2,000 characters)' },
      ms: 3,
      cut: ['region_code']
    }));
    await flush();
    c.api.followReference('c1', ['7', 'eu'], ANCHOR, false);
    await flush();
    expect(c.api.peek.value).toMatchObject({ status: 'found', cut: ['region_code'] });
    c.api.followInPeek(0, 'region_code', 'xxx', ANCHOR, false);
    await flush();
    expect(follow).toHaveBeenCalledTimes(1);
    expect(c.api.peeks.value).toHaveLength(1);
    c.dispose();
  });

  it("a peek draws its JSON columns as nested values; copy and keys keep the server's text", async () => {
    const { c, follow } = setup();
    follow.mockImplementation(async () => ({
      document: { id: 7, region: 'eu', profile: '{"tier": "gold"}' },
      ms: 3,
      json: ['profile']
    }));
    await flush();
    c.api.followReference('c1', ['7', 'eu'], ANCHOR, false);
    await flush();
    expect(c.api.peek.value).toMatchObject({
      status: 'found',
      document: { profile: '{"tier": "gold"}' },
      tree: { id: 7, region: 'eu', profile: { tier: 'gold' } }
    });
    // A row with no JSON column that reads has no second document.
    follow.mockImplementation(async () => ({
      document: { id: 7, region: 'eu', profile: '{"k": 1, "k": 2}' },
      ms: 3,
      json: ['profile']
    }));
    c.api.followReference('c1', ['7', 'eu'], ANCHOR, false);
    await flush();
    expect(c.api.peek.value).toMatchObject({ status: 'found' });
    expect(c.api.peek.value).not.toHaveProperty('tree');
    c.dispose();
  });

  it('Open and Find references write SQL drafts that run nothing', async () => {
    const { c, create, requestFocus } = setup();
    await flush();
    c.api.followReference('c1', ['7', "it's"], ANCHOR, true);
    await flush();
    expect(create).toHaveBeenLastCalledWith({
      connectionId: 'pg-1',
      format: true,
      title: 'customers',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: 'sales',
        text: [
          'SELECT *',
          'FROM "sales"."customers"',
          `WHERE "id" = E'7'`,
          `  AND "region" = E'it''s'`,
          'LIMIT 100'
        ].join('\n'),
        parameters: []
      }
    });
    expect(requestFocus).toHaveBeenCalledWith('new-tab');
    c.api.followReference('c1', ['7', 'eu'], ANCHOR, false);
    await flush();
    c.api.filterPeekedSource();
    await flush();
    expect(create.mock.lastCall?.[0]).toMatchObject({
      title: 'orders',
      request: {
        schema: 'sales',
        text: [
          'SELECT *',
          'FROM "sales"."orders"',
          `WHERE "customer_id" = E'7'`,
          `  AND "region" = E'eu'`,
          'LIMIT 100'
        ].join('\n')
      }
    });
    expect(c.api.peek.value).toBeNull();
    c.dispose();
  });

  it('a new run asks again and drops the older answer; a result with no source asks nothing', async () => {
    const answers: ((value: Sources) => void)[] = [];
    const { c, result, resultSources } = setup({
      sources: () => new Promise<Sources>((resolve) => answers.push(resolve))
    });
    await flush();
    result.set(resultOf('op-2'));
    await flush();
    answers[1]?.({ c1: ORDER_SOURCES['c1']!, c2: ORDER_SOURCES['c2']! });
    // The older run's answer would link another column.
    answers[0]?.({ c4: { collection: 'sales.customers', column: 'region_code' } });
    await flush();
    expect(resultSources.mock.calls.map(([input]) => input.operationId)).toEqual(['op-1', 'op-2']);
    expect([...c.api.references.value.keys()]).toEqual(['c1']);
    result.set(resultOf('op-3', false));
    await flush();
    expect(resultSources).toHaveBeenCalledTimes(2);
    expect(c.api.references.value.size).toBe(0);
    c.dispose();
  });

  it('a refused sources read leaves the result with no links', async () => {
    const { c } = setup({
      sources: async () => {
        throw new Error('The result changed');
      }
    });
    await flush();
    expect(c.api.references.value.size).toBe(0);
    c.dispose();
  });
});

describe('a peeked value as key text', () => {
  it('reads back the text the peek was made from', () => {
    expect(sqlKeyText('eu')).toBe('eu');
    expect(sqlKeyText(7)).toBe('7');
    expect(sqlKeyText(true)).toBe('true');
    expect(sqlKeyText({ $numberLong: '9007199254740993' })).toBe('9007199254740993');
    expect(sqlKeyText({ $numberDecimal: '12.50' })).toBe('12.50');
    expect(sqlKeyText(null)).toBeUndefined();
    expect(sqlKeyText(['a'])).toBeUndefined();
    expect(sqlKeyText({ a: 1 })).toBeUndefined();
  });
});

describe('Confirm Reference and Add Relationship on a SQL result', () => {
  const LIKELY: RelationshipHint = {
    id: 'rel-likely',
    source: { collection: 'sales.orders', path: 'region_id', columns: ['region_id'] },
    target: { collection: 'sales.regions', path: 'id', columns: ['id'] },
    shown: 'likely',
    summary: 'x',
    many: false,
    as: 'regions'
  };

  function fixSetup() {
    const setVerdict = vi.fn(async () => ({}));
    const openRegistry = vi.fn();
    const c = createTestController(
      defineController((ctx) =>
        createProviderReferences(ctx, {
          tabId: 'tab-1',
          connectionId: signal<string | undefined>('pg-1'),
          database: computed(() => 'shop'),
          result: signal<SqlResult | null>(resultOf('op-1'))
        })
      ),
      {
        deps: {
          trpc: {
            databaseMap: {
              getHints: { query: async () => ({ relationships: [...HINTS, LIKELY] }) },
              followReference: { query: vi.fn() },
              setVerdict: { mutate: setVerdict },
              get: {
                query: async () => ({
                  collections: [{ name: 'sales.regions', fields: [{ path: 'id' }] }]
                })
              }
            },
            providerTabs: {
              resultSources: {
                query: async () => ({
                  ...ORDER_SOURCES,
                  c3: { collection: 'sales.orders', column: 'region_id' },
                  c4: { collection: 'sales.orders', column: 'note' }
                })
              }
            }
          },
          modals: { openRegistry },
          toast: { error: vi.fn(), success: vi.fn() }
        } as never,
        props: undefined
      }
    );
    return { c, setVerdict, openRegistry };
  }

  it('a column a Likely line starts with offers Confirm, which sets the verdict', async () => {
    const { c, setVerdict } = fixSetup();
    await flush();
    expect([...c.api.likely.value]).toEqual([['c3', LIKELY]]);
    await c.api.confirmReference('c3');
    expect(setVerdict).toHaveBeenCalledWith({
      connectionId: 'pg-1',
      dbName: 'shop',
      relationshipId: 'rel-likely',
      verdict: 'confirmed'
    });
    c.dispose();
  });

  it('Add Relationship names the column by its table and column; only reference names offer it', async () => {
    const { c, openRegistry } = fixSetup();
    await flush();
    expect(c.api.canAddRelationship.value).toBe(true);
    expect(c.api.mayAddSql('c3', '7')).toBe(true);
    expect(c.api.mayAddSql('c4', 'a note')).toBe(false);
    expect(c.api.mayAddSql('c9', '7')).toBe(false);
    await c.api.addRelationship('c3');
    expect(openRegistry).toHaveBeenCalledWith('add-relationship', {
      connectionId: 'pg-1',
      dbName: 'shop',
      collections: [{ name: 'sales.regions', fields: ['id'] }],
      source: { collection: 'sales.orders', path: 'region_id' },
      catalog: true
    });
    c.dispose();
  });
});

describe('the lookups of a ClickHouse result', () => {
  const CH_HINTS: RelationshipHint[] = [
    {
      id: 'likely:events:user_id:users:id',
      source: { collection: 'events', path: 'user_id', columns: ['user_id'] },
      target: { collection: 'users', path: 'id', columns: ['id'] },
      shown: 'confirmed',
      summary: 'Confirmed.',
      many: false,
      as: 'users'
    },
    {
      id: 'likely:events:country:countries:code',
      source: { collection: 'events', path: 'country', columns: ['country'] },
      target: { collection: 'countries', path: 'code', columns: ['code'] },
      shown: 'likely',
      summary: 'Likely.',
      many: false,
      as: 'countries'
    }
  ];
  const chResult = {
    operationId: 'op-ch',
    payload: {
      kind: 'tabular',
      columns: [
        { id: 'c0', ordinal: 0, name: 'user_id' },
        { id: 'c1', ordinal: 1, name: 'country' }
      ],
      rows: []
    }
  } as unknown as SqlResult;
  const chSources: Sources = {
    c0: { collection: 'events', column: 'user_id' },
    c1: { collection: 'events', column: 'country' }
  };

  it('asks for sources with no server source; a confirmed line links, a Likely one offers Confirm', async () => {
    const { c, resultSources, create } = setup({
      providerId: 'clickhouse',
      hints: CH_HINTS,
      result: chResult,
      sources: async () => chSources
    });
    await flush();
    expect(resultSources).toHaveBeenCalledWith({ tabId: 'tab-1', operationId: 'op-ch' });
    expect([...c.api.references.value.keys()]).toEqual(['c0']);
    expect([...c.api.likely.value.keys()]).toEqual(['c1']);
    // Open writes a ClickHouse draft: backticks, a string literal, no schema; it runs nothing.
    c.api.followReference('c0', "18446744073709551615'\\", ANCHOR, true);
    await flush();
    expect(create).toHaveBeenLastCalledWith({
      connectionId: 'pg-1',
      format: true,
      title: 'users',
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: [
          'SELECT *',
          'FROM `shop`.`users`',
          "WHERE `id` = '18446744073709551615\\'\\\\'",
          'LIMIT 100'
        ].join('\n'),
        parameters: []
      }
    });
    c.dispose();
  });

  it('an edit of the text drops the links, and an answer on the way is dropped too', async () => {
    let answer: ((value: Sources) => void) | undefined;
    const { c, previous, resultSources } = setup({
      providerId: 'clickhouse',
      hints: CH_HINTS,
      result: chResult,
      sources: async () => chSources
    });
    await flush();
    expect([...c.api.references.value.keys()]).toEqual(['c0']);
    // The text changed: the result is a previous one, and its links go.
    previous.set(true);
    await flush();
    expect(c.api.references.value.size).toBe(0);
    expect(c.api.likely.value.size).toBe(0);
    expect(resultSources).toHaveBeenCalledTimes(1);
    c.dispose();

    // An answer that comes after the edit links nothing.
    const late = setup({
      providerId: 'clickhouse',
      hints: CH_HINTS,
      result: chResult,
      sources: () =>
        new Promise<Sources>((resolve) => {
          answer = resolve;
        })
    });
    await flush();
    late.previous.set(true);
    await flush();
    answer?.(chSources);
    await flush();
    expect(late.c.api.references.value.size).toBe(0);
    late.c.dispose();
  });

  it('a SQLite result asks for its sources and writes a SQLite draft (no schema, quotes doubled)', async () => {
    const { c, resultSources, create } = setup({
      providerId: 'sqlite',
      hints: CH_HINTS,
      result: chResult,
      sources: async () => chSources
    });
    await flush();
    expect(resultSources).toHaveBeenCalledWith({ tabId: 'tab-1', operationId: 'op-ch' });
    expect([...c.api.references.value.keys()]).toEqual(['c0']);
    c.api.followReference('c0', "7'", ANCHOR, true);
    await flush();
    expect(create).toHaveBeenLastCalledWith({
      connectionId: 'pg-1',
      format: true,
      title: 'users',
      request: {
        version: 1,
        providerId: 'sqlite',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: ['SELECT *', 'FROM "users"', `WHERE "id" = '7'''`, 'LIMIT 100'].join('\n'),
        parameters: []
      }
    });
    c.dispose();
  });

  it('a PostgreSQL result keeps its links after an edit: the server named its sources', async () => {
    const { c, previous } = setup();
    await flush();
    previous.set(true);
    await flush();
    expect([...c.api.references.value.keys()]).toEqual(['c1']);
    c.dispose();
  });
});
