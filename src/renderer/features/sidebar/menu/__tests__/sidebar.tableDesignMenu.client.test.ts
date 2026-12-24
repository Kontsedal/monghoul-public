import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { registerRootQueries } from '@renderer/data/queries/rootQueries';
import {
  createTableDesignMenu,
  MAINTENANCE_TOAST_DELAY_MS,
  type MaintenanceVerb,
  type TableMenuTarget
} from '@renderer/features/sidebar/menu/sidebar.tableDesignMenu';
import type { ContextMenuTarget } from '@renderer/features/sidebar/sidebar.targets';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The SQL table rows of the sidebar menu: Create Table, Add Column, Create Index, Create Table
 * Like This, Copy as and the maintenance commands. Each row closes the menu, then opens its
 * dialog with the row's design target, or runs its command and says how it ended.
 */

const base = { connectionId: 'c1', configRevision: 7, rowId: 'row' };

const PG_TABLE = {
  ...base,
  type: 'postgresqlObject',
  label: 'orders',
  locator: {
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: 'shop',
    schema: 'sales',
    name: 'orders'
  }
} as TableMenuTarget;
const PG_MATVIEW = {
  ...PG_TABLE,
  locator: { ...PG_TABLE.locator, kind: 'materialized-view', name: 'totals' }
} as TableMenuTarget;
const CH_TABLE = {
  ...base,
  type: 'clickhouseObject',
  label: 'events',
  locator: { version: 1, providerId: 'clickhouse', kind: 'table', database: 'logs', name: 'events' }
} as TableMenuTarget;
const LITE_TABLE = {
  ...base,
  type: 'sqliteObject',
  label: 'notes',
  locator: { version: 1, providerId: 'sqlite', kind: 'table', name: 'notes' }
} as TableMenuTarget;
const LITE_VIEW = {
  ...LITE_TABLE,
  locator: { version: 1, providerId: 'sqlite', kind: 'view', name: 'recent' }
} as TableMenuTarget;

/** A PostgreSQL description: `id` from a sequence, `total` generated. */
const PG_DESCRIPTION = {
  columns: [
    {
      name: 'id',
      type: 'bigint',
      nullable: false,
      default: "nextval('orders_id_seq'::regclass)",
      identity: null,
      generated: null
    },
    {
      name: 'total',
      type: 'numeric',
      nullable: true,
      default: null,
      identity: null,
      generated: 'stored'
    }
  ],
  primaryKey: { columns: ['id'] }
};

const chDescription = (engine: string, engineFull: string) => ({
  engine,
  engineFull,
  comment: '',
  keys: { sorting: 'id', partition: '', primary: 'id' },
  columns: [
    {
      name: 'id',
      type: 'UInt64',
      defaultKind: '',
      defaultExpression: '',
      keys: ['primary', 'sorting'],
      codec: '',
      comment: ''
    }
  ]
});

/** A SQLite description whose columns are all generated: nothing to INSERT. */
const LITE_GENERATED_ONLY = {
  sql: 'CREATE TABLE notes (a GENERATED ALWAYS AS (1))',
  columns: [
    {
      name: 'a',
      type: 'INTEGER',
      notNull: false,
      defaultExpression: null,
      primaryKeyPosition: 0,
      storage: 'generated-virtual'
    }
  ]
};

const REVIEW = { token: 't1', text: 'VACUUM', reasons: [], writeProtected: false };

function setup() {
  const trpc = createFakeTrpc();
  trpc.answers.set('providerCatalog.describe', (input: { providerId: string }) =>
    input.providerId === 'postgresql'
      ? PG_DESCRIPTION
      : chDescription('ReplicatedMergeTree', "ReplicatedMergeTree('/ch/{shard}', '{replica}', ver)")
  );
  trpc.answers.set('providerActions.prepareDesign', REVIEW);
  trpc.answers.set('providerActions.executeDesign', { status: 'success', operationId: 'op' });
  trpc.answers.set('providerActions.stopDesign', { stopped: true });
  const toast = {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn()
  };
  const openRegistry = vi.fn();
  const writeText = vi.fn(async (_text: string) => {});
  const ask = vi.fn(async () => true);
  const closeMenu = vi.fn();
  const deps = {
    trpc: trpc.client,
    toast,
    modals: { openRegistry },
    clipboard: { writeText },
    confirm: { ask }
  } as never;
  const def = defineController((ctx) =>
    createTableDesignMenu(ctx, {
      profileName: (connectionId) => `Profile ${connectionId}`,
      closeMenu
    })
  );
  const root = createTestController(def, { deps, props: undefined as never });
  // The table reads go through the root's query cache, as in the app.
  registerRootQueries(trpc.client, root);
  const menu = root.api;
  /** The `designs` the run sent to the review, in order. */
  const designs = () =>
    trpc.calls
      .filter((call) => call.path === 'providerActions.prepareDesign')
      .map((call) => (call.input as { design: unknown }).design);
  return { menu, trpc, toast, openRegistry, writeText, ask, closeMenu, designs };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Create Table', () => {
  it.each([
    [
      'a PostgreSQL schema puts the table in that schema',
      { type: 'postgresqlSchema', locator: { kind: 'schema', database: 'shop', schema: 'sales' } },
      { providerId: 'postgresql', database: 'shop', schema: 'sales' }
    ],
    [
      'a PostgreSQL database starts in public',
      { type: 'postgresqlDatabase', locator: { kind: 'database', database: 'shop' } },
      { providerId: 'postgresql', database: 'shop', schema: 'public' }
    ],
    [
      'a ClickHouse database names the database',
      { type: 'clickhouseDatabase', locator: { kind: 'database', database: 'logs' } },
      { providerId: 'clickhouse', database: 'logs' }
    ],
    ['a SQLite file names nothing more', { type: 'sqliteRoot' }, { providerId: 'sqlite' }]
  ])('%s', (_name, row, target) => {
    const { menu, openRegistry, closeMenu } = setup();
    menu.createTable({ ...base, ...row } as never);
    expect(closeMenu).toHaveBeenCalledOnce();
    expect(openRegistry).toHaveBeenCalledWith('sql-create-table', {
      connectionId: 'c1',
      connectionName: 'Profile c1',
      target
    });
  });
});

describe('Add Column and Create Index', () => {
  it.each([
    [PG_TABLE, { providerId: 'postgresql', database: 'shop', schema: 'sales', table: 'orders' }],
    [CH_TABLE, { providerId: 'clickhouse', database: 'logs', table: 'events' }],
    [LITE_TABLE, { providerId: 'sqlite', table: 'notes' }]
  ])('Add Column opens on the table %#, with the revision the row was read at', (row, target) => {
    const { menu, openRegistry, closeMenu } = setup();
    menu.addColumn(row);
    expect(closeMenu).toHaveBeenCalledOnce();
    expect(openRegistry).toHaveBeenCalledWith('sql-add-column', {
      connectionId: 'c1',
      connectionName: 'Profile c1',
      configRevision: 7,
      target
    });
  });

  it('Create Index names the database, main for SQLite, and a materialized view as one', () => {
    const { menu, openRegistry } = setup();
    menu.createIndex(LITE_TABLE);
    menu.createIndex(PG_MATVIEW);
    menu.createIndex(CH_TABLE);
    const opened = openRegistry.mock.calls.map(([id, props]) => [
      id,
      props.dbName,
      props.collectionName,
      props.sql.relation
    ]);
    expect(opened).toEqual([
      ['create-index', 'main', 'notes', 'table'],
      ['create-index', 'shop', 'totals', 'materialized-view'],
      ['create-index', 'logs', 'events', 'table']
    ]);
    expect(openRegistry.mock.calls[1]?.[1].sql.target).toEqual({
      providerId: 'postgresql',
      database: 'shop',
      schema: 'sales',
      table: 'totals'
    });
  });
});

describe('Create Table Like This', () => {
  it('copies a PostgreSQL table beside it, and says what the copy leaves out', async () => {
    const { menu, openRegistry } = setup();
    menu.createTableLike(PG_TABLE);
    await vi.waitFor(() => expect(openRegistry).toHaveBeenCalled());
    const [id, props] = openRegistry.mock.calls[0]!;
    expect(id).toBe('sql-create-table');
    expect(props.target).toEqual({ providerId: 'postgresql', database: 'shop', schema: 'sales' });
    expect(props.like.sourceName).toBe('sales.orders');
    expect(props.like.notCopied).toBe('the rows, indexes, foreign keys, checks and triggers');
    // The sequence default becomes identity, and the generated column a plain one.
    expect(props.like.generated).toEqual(['total']);
    expect(props.like.columns.map((c: { identity: string }) => c.identity)).toEqual([
      'by-default',
      'none'
    ]);
  });

  it('a copy of a replicated ClickHouse table says it is not replicated, and the engine it takes', async () => {
    const { menu, openRegistry } = setup();
    menu.createTableLike(CH_TABLE);
    await vi.waitFor(() => expect(openRegistry).toHaveBeenCalled());
    const props = openRegistry.mock.calls[0]![1];
    expect(props.target).toEqual({ providerId: 'clickhouse', database: 'logs' });
    expect(props.like.notCopied).toBe(
      'the rows, skip indexes, projections, TTL, the sampling key and the settings. The copy is not replicated: it takes MergeTree'
    );
  });

  it('a copy of a plain ClickHouse table names only what it leaves out', async () => {
    const { menu, trpc, openRegistry } = setup();
    trpc.answers.set('providerCatalog.describe', chDescription('MergeTree', 'MergeTree'));
    menu.createTableLike(CH_TABLE);
    await vi.waitFor(() => expect(openRegistry).toHaveBeenCalled());
    expect(openRegistry.mock.calls[0]![1].like.notCopied).toBe(
      'the rows, skip indexes, projections, TTL, the sampling key and the settings'
    );
  });

  it('a table that cannot be read opens nothing and says why', async () => {
    const { menu, trpc, toast, openRegistry } = setup();
    trpc.answers.set('providerCatalog.sqliteDescribe', async () => {
      throw new Error('no such table: notes');
    });
    menu.createTableLike(LITE_TABLE);
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith('Could not read notes', {
      detail: 'no such table: notes'
    });
    expect(openRegistry).not.toHaveBeenCalled();
  });
});

describe('the maintenance commands', () => {
  it.each<[MaintenanceVerb, TableMenuTarget, object, string]>([
    ['analyze', LITE_TABLE, { action: 'analyze' }, 'Analyzed notes'],
    ['vacuum', PG_TABLE, { action: 'vacuum' }, 'Vacuumed sales.orders'],
    ['vacuum-analyze', PG_TABLE, { action: 'vacuum', analyze: true }, 'Vacuumed sales.orders'],
    ['optimize', CH_TABLE, { action: 'optimize' }, 'Optimized logs.events'],
    ['optimize-final', CH_TABLE, { action: 'optimize', final: true }, 'Optimized logs.events'],
    [
      'optimize-deduplicate',
      CH_TABLE,
      { action: 'optimize', final: true, deduplicate: true },
      'Optimized logs.events'
    ]
  ])('%s runs its command and says how long it took', async (verb, row, design, done) => {
    const { menu, toast, designs, closeMenu } = setup();
    menu.maintenance(row, verb);
    expect(closeMenu).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(designs()).toEqual([expect.objectContaining(design)]);
    expect(Object.keys(designs()[0] as object).sort()).toEqual(
      ['target', ...Object.keys(design)].sort()
    );
    const [message, options] = toast.success.mock.calls[0]!;
    expect(message).toMatch(new RegExp(`^${done.replace('.', '\\.')} in \\d+ ms$`));
    expect(options.key).toMatch(/^table-maintenance-/);
    // A run under a second shows no start toast.
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('a run past a second shows its start toast with Stop, and its end takes that toast', async () => {
    vi.useFakeTimers();
    const { menu, trpc, toast } = setup();
    let finish: (value: unknown) => void = () => {};
    trpc.answers.set(
      'providerActions.executeDesign',
      () => new Promise((resolve) => (finish = resolve))
    );
    menu.maintenance(PG_TABLE, 'vacuum');
    await vi.advanceTimersByTimeAsync(MAINTENANCE_TOAST_DELAY_MS - 1);
    expect(toast.info).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const [message, options] = toast.info.mock.calls[0]!;
    expect(message).toBe('Vacuuming sales.orders');
    expect(options.action.label).toBe('Stop');

    options.action.onClick();
    await vi.advanceTimersByTimeAsync(0);
    const executed = trpc.calls.find((call) => call.path === 'providerActions.executeDesign');
    const stop = trpc.calls.find((call) => call.path === 'providerActions.stopDesign');
    expect(stop?.input).toEqual({
      operationId: (executed!.input as { operationId: string }).operationId
    });

    await vi.advanceTimersByTimeAsync(1400);
    finish({ status: 'success', operationId: 'op' });
    await vi.advanceTimersByTimeAsync(0);
    expect(toast.success).toHaveBeenCalledWith('Vacuumed sales.orders in 2.4 s', {
      key: options.key
    });
  });

  it('a No in the review takes the start toast away and says nothing more', async () => {
    const { menu, trpc, toast, ask } = setup();
    trpc.answers.set('providerActions.prepareDesign', { ...REVIEW, writeProtected: true });
    ask.mockResolvedValue(false);
    menu.maintenance(PG_TABLE, 'analyze');
    await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalled());
    expect(toast.dismiss.mock.calls[0]![0]).toMatch(/^table-maintenance-/);
    expect(trpc.calls.some((call) => call.path === 'providerActions.executeDesign')).toBe(false);
    expect([toast.success, toast.error, toast.warning].map((f) => f.mock.calls.length)).toEqual([
      0, 0, 0
    ]);
  });

  it('a refusal is an error, and an unknown end a warning to check the database', async () => {
    const { menu, trpc, toast } = setup();
    trpc.answers.set('providerActions.prepareDesign', async () => {
      throw new Error('permission denied for table orders');
    });
    menu.maintenance(PG_TABLE, 'vacuum');
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0]).toEqual([
      'Vacuum of sales.orders did not finish',
      {
        key: expect.stringMatching(/^table-maintenance-/),
        detail: 'permission denied for table orders'
      }
    ]);

    trpc.answers.set('providerActions.prepareDesign', REVIEW);
    trpc.answers.set('providerActions.executeDesign', {
      status: 'unknown',
      operationId: 'op',
      message: 'The connection closed.'
    });
    menu.maintenance(CH_TABLE, 'optimize-final');
    await vi.waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(toast.warning.mock.calls[0]).toEqual([
      'Optimize Table of logs.events did not finish',
      {
        key: expect.stringMatching(/^table-maintenance-/),
        detail: 'The connection closed. Check the database before you run it again.'
      }
    ]);
  });
});

describe('Copy as', () => {
  it('copies the statement of the row’s columns and says so', async () => {
    const { menu, writeText, toast } = setup();
    menu.copyAs(PG_TABLE, 'insert');
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
    // The generated column takes no value.
    expect(writeText.mock.calls[0]![0]).toMatch(/^INSERT INTO "sales"\."orders" \(\n\s+"id"\n\)/);
    expect(toast.success).toHaveBeenCalledWith('Copied the INSERT statement');
  });

  it('a view is read as a view, and a SELECT of it copies', async () => {
    const { menu, trpc, toast } = setup();
    trpc.answers.set('providerCatalog.sqliteDescribe', {
      ...LITE_GENERATED_ONLY,
      sql: 'CREATE VIEW recent AS SELECT 1 AS a'
    });
    menu.copyAs(LITE_VIEW, 'select');
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
    const read = trpc.calls.find((call) => call.path === 'providerCatalog.sqliteDescribe');
    expect((read!.input as { locator: { kind: string } }).locator.kind).toBe('view');
  });

  it('a table with no column to write says so and copies nothing', async () => {
    const { menu, trpc, toast, writeText } = setup();
    trpc.answers.set('providerCatalog.sqliteDescribe', LITE_GENERATED_ONLY);
    menu.copyAs(LITE_TABLE, 'insert');
    await vi.waitFor(() => expect(toast.info).toHaveBeenCalled());
    expect(toast.info).toHaveBeenCalledWith('notes has no column to put in an INSERT');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('a clipboard that refuses, and a table that cannot be read, each say so', async () => {
    const { menu, trpc, toast, writeText } = setup();
    writeText.mockRejectedValueOnce(new Error('denied'));
    menu.copyAs(PG_TABLE, 'select');
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard'));

    // A name the tree describes as something with no columns.
    trpc.answers.set('providerCatalog.describe', { kind: 'function', signature: '' });
    const area = { ...PG_TABLE, locator: { ...PG_TABLE.locator, name: 'area' } } as TableMenuTarget;
    menu.copyAs(area, 'update');
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not read area', {
        detail: 'area is not a table.'
      })
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});

it('each row closes the menu before it acts', () => {
  const { menu, closeMenu } = setup();
  const rows: Array<() => void> = [
    () => menu.copyAs(PG_TABLE, 'select'),
    () => menu.createTable({ ...base, type: 'sqliteRoot' } as ContextMenuTarget as never),
    () => menu.addColumn(PG_TABLE),
    () => menu.createIndex(PG_TABLE),
    () => menu.createTableLike(PG_TABLE),
    () => menu.maintenance(PG_TABLE, 'analyze')
  ];
  rows.forEach((row, index) => {
    row();
    expect(closeMenu).toHaveBeenCalledTimes(index + 1);
  });
});
