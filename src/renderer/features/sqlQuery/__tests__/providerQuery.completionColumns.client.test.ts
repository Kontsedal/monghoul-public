import {
  type ColumnLoaderContext,
  createColumnLoader,
  LOAD_DELAY_MS
} from '@renderer/features/sqlQuery/providerQuery.completionColumns';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The column facts the SQL editor completes with, from each relation's description: a default,
 * an identity, a generated column, the rights of the role, enum values and comments. The
 * completion's details show them, and an INSERT completes only the columns the role may write.
 */

afterEach(() => {
  vi.useRealTimers();
});

const PG: ColumnLoaderContext = {
  catalog: 'postgresql',
  connectionId: 'c1',
  revision: 1,
  database: 'shop',
  defaultSchema: 'public'
};
const CH: ColumnLoaderContext = {
  catalog: 'clickhouse',
  connectionId: 'c2',
  revision: 1,
  database: 'logs',
  defaultSchema: null
};

const page = (items: { name: string; kind: string }[]) => ({
  items,
  nextToken: null,
  coverage: 'complete',
  listedAt: 1
});

const privileges = (patch: Record<string, boolean | null> = {}) => ({
  select: true,
  insert: true,
  update: true,
  ...patch
});

const pgColumn = (name: string, patch: Record<string, unknown> = {}) => ({
  name,
  type: 'integer',
  nullable: true,
  default: null,
  identity: null,
  generated: null,
  privileges: privileges(),
  ...patch
});

async function loaded(context: ColumnLoaderContext, listing: unknown, description: unknown) {
  vi.useFakeTimers();
  const trpc = createFakeTrpc();
  trpc.answers.set('providerCatalog.listChildren', listing);
  trpc.answers.set('providerCatalog.describe', description);
  const loader = createColumnLoader(trpc.client, () => context);
  return { trpc, loader };
}

async function settle() {
  await vi.advanceTimersByTimeAsync(LOAD_DELAY_MS);
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
}

describe('PostgreSQL column facts', () => {
  const description = {
    comment: 'every order',
    primaryKey: { columns: ['id'] },
    foreignKeys: [
      {
        name: 'orders_customer_fk',
        columns: ['customer_id'],
        references: { schema: 'public', name: 'customers', columns: ['id'] }
      }
    ],
    columns: [
      pgColumn('id', { nullable: false, identity: 'by-default' }),
      pgColumn('customer_id', { default: '0', comment: 'who ordered' }),
      pgColumn('status', { type: 'order_status', enumLabels: ['new', 'paid'] }),
      pgColumn('total', { type: 'numeric', generated: 'stored' }),
      pgColumn('audit', { privileges: privileges({ insert: false, update: false }) }),
      // Writable but not readable: completed in an INSERT only.
      pgColumn('secret', { privileges: privileges({ select: false }) }),
      // Neither readable nor writable: no completion at all.
      pgColumn('hidden', {
        privileges: privileges({ select: false, insert: false, update: false })
      })
    ]
  };

  it('each readable column carries its key, default, identity, generation, values, rights and comment', async () => {
    const { loader } = await loaded(PG, page([{ name: 'orders', kind: 'table' }]), description);
    expect(loader.columnsOf({ name: 'orders' })).toBeUndefined();
    loader.load([{ name: 'orders' }]);
    await settle();
    expect(loader.columnsOf({ name: 'orders' })).toEqual([
      {
        name: 'id',
        type: 'integer',
        primaryKey: true,
        notNull: true,
        hasDefault: true,
        identity: 'by-default'
      },
      {
        name: 'customer_id',
        type: 'integer',
        foreignKey: true,
        default: '0',
        hasDefault: true,
        comment: 'who ordered'
      },
      { name: 'status', type: 'order_status', values: ['new', 'paid'] },
      { name: 'total', type: 'numeric', generated: true },
      { name: 'audit', type: 'integer', canInsert: false, canUpdate: false }
    ]);
    // An INSERT also completes the column the role may write but not read.
    expect(
      loader.writeColumnsOf({ schema: 'public', name: 'orders' })?.map((column) => column.name)
    ).toEqual(['id', 'customer_id', 'status', 'total', 'audit', 'secret']);
    expect(loader.commentOf({ name: 'orders' })).toBe('every order');
    expect(loader.linksOf({ name: 'orders' })).toEqual([
      expect.objectContaining({
        columns: ['customer_id'],
        other: { schema: 'public', name: 'customers' },
        kind: 'foreign-key'
      })
    ]);
    loader.dispose();
  });

  it('a relation whose role reads every column writes the columns it reads', async () => {
    const { loader } = await loaded(PG, page([{ name: 'plain', kind: 'table' }]), {
      primaryKey: null,
      foreignKeys: [],
      columns: [pgColumn('a')]
    });
    loader.load([{ name: 'plain' }]);
    await settle();
    expect(loader.columnsOf({ name: 'plain' })).toEqual([{ name: 'a', type: 'integer' }]);
    expect(loader.writeColumnsOf({ name: 'plain' })).toBe(loader.columnsOf({ name: 'plain' }));
    expect(loader.commentOf({ name: 'plain' })).toBeUndefined();
    loader.dispose();
  });

  it('a name the complete listing lacks has no columns, and is not described', async () => {
    const { loader, trpc } = await loaded(
      PG,
      page([{ name: 'orders', kind: 'table' }]),
      description
    );
    loader.load([{ name: 'nothing' }]);
    await settle();
    expect(loader.columnsOf({ name: 'nothing' })).toEqual([]);
    expect(trpc.calls.some((call) => call.path === 'providerCatalog.describe')).toBe(false);
    loader.dispose();
  });
});

describe('ClickHouse column facts', () => {
  it('a key column, a DEFAULT, a computed column and enum values', async () => {
    const { loader, trpc } = await loaded(CH, page([{ name: 'events', kind: 'table' }]), {
      comment: '',
      columns: [
        {
          name: 'id',
          type: 'UInt64',
          keys: ['primary', 'sorting'],
          defaultKind: '',
          defaultExpression: '',
          comment: ''
        },
        {
          name: 'day',
          type: 'Date',
          keys: ['partition'],
          defaultKind: 'MATERIALIZED',
          defaultExpression: 'toDate(at)',
          comment: 'from at'
        },
        {
          name: 'at',
          type: 'DateTime',
          keys: [],
          defaultKind: 'DEFAULT',
          defaultExpression: 'now()',
          comment: ''
        },
        {
          name: 'level',
          type: "Enum8('info' = 1, 'error' = 2)",
          keys: [],
          defaultKind: 'ALIAS',
          defaultExpression: "'info'",
          comment: ''
        }
      ]
    });
    loader.load([{ name: 'events' }]);
    await settle();
    expect(loader.columnsOf({ name: 'events' })).toEqual([
      { name: 'id', type: 'UInt64', primaryKey: true, tableKey: true },
      {
        name: 'day',
        type: 'Date',
        tableKey: true,
        generated: true,
        canInsert: false,
        comment: 'from at'
      },
      { name: 'at', type: 'DateTime', default: 'now()', hasDefault: true },
      {
        name: 'level',
        type: "Enum8('info' = 1, 'error' = 2)",
        values: ['info', 'error'],
        generated: true,
        canInsert: false
      }
    ]);
    // The draft's database is the schema of a name with none.
    const described = trpc.calls.find((call) => call.path === 'providerCatalog.describe');
    expect((described!.input as { locator: unknown }).locator).toEqual({
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: 'logs',
      name: 'events'
    });
    loader.dispose();
  });
});
