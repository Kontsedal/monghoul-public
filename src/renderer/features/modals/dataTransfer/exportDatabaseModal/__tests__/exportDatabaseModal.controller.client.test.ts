/**
 * Controller tests for the export-database modal.
 *
 * The collection list is a `computed` over the database's cached listing (`catalogListQuery`;
 * olas-owned, not a signal the bridge pushes), so the tests drive it by seeding a tree that the
 * fake catalog routes answer from, and that shared cache. The selection model is what is under
 * test, including a collection appearing *after* the user has already unchecked something, which
 * is "the tree gains a collection".
 *
 * Covered elsewhere: `connectionName` / `connectionOptions` come off the same seeded tree;
 * polling and close-on-completion live in `longTask.client.test.ts`.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import {
  type ExportDatabaseControllerProps,
  exportDatabaseController
} from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { describe, expect, it, vi } from 'vitest';
import { listingFrom } from '../../../../../../../.storybook/fixtures/catalogFromTree';

/** The nested tree the catalog routes answer from. */
let tree: unknown = [];

const SQL_TABLES = [
  { schema: 'sales', name: 'orders', kind: 'table' },
  { schema: 'sales', name: 'open_orders', kind: 'view' },
  { schema: 'stats', name: 'daily', kind: 'materialized-view' }
];
/** The tables `sqlExport.listTables` answers. */
let sqlTables: { schema: string | null; name: string; kind: string }[] = SQL_TABLES;

type Call = { procedure: string; input: Record<string, unknown> };

function makeDeps(opts?: {
  openDirectory?: () => Promise<string | null>;
  fail?: boolean;
  /** What the write-protection dialog answers. */
  confirm?: boolean;
}) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const dialog = {
    openFile: vi.fn(async (_type: string) => null),
    // The grant method answers the path the test names, with a grant named after it.
    openDirectoryGrant: vi.fn(async () => {
      const path = opts?.openDirectory ? await opts.openDirectory() : null;
      return path === null ? null : { path, grant: `grant:${path}` };
    })
  };
  const record = (procedure: string) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      if (opts?.fail) throw new Error('Target unreachable');
      return { ok: true };
    }
  });

  const confirmAsk = vi.fn(async (_input: unknown) => opts?.confirm ?? true);

  const deps = {
    trpc: {
      connectionTree: {
        exportDatabase: record('exportDatabase'),
        duplicateDatabase: record('duplicateDatabase')
      },
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      },
      providerCatalog: fakeCatalogRoutes(() => tree),
      sqlExport: {
        listTables: { query: async () => ({ tables: sqlTables, capped: false }) },
        exportDatabase: record('sqlExport.exportDatabase')
      }
    },
    queryClient: {} as never,
    events: {} as never,
    confirm: { ask: confirmAsk },
    toast,
    modals,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog,
    log,
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals, log, dialog, confirmAsk };
}

const baseProps: ExportDatabaseControllerProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
  modalId: 'modal-1'
};

const COLLECTIONS = ['carts', 'orders', 'users'];

/** Picks `path` through the directory dialog, so the controller holds the grant for it. */
async function pickDirectory(
  c: { api: { browseDirectory: () => Promise<void> } },
  dialog: ReturnType<typeof makeDeps>['dialog'],
  path: string
): Promise<void> {
  dialog.openDirectoryGrant.mockResolvedValueOnce({ path, grant: `grant:${path}` });
  await c.api.browseDirectory();
}

/**
 * Seed `connectionTree.get` and the cached listing of `shop` from one tree. `setData` is
 * synchronous and fans out to bound clients, so it must run AFTER `createTestController` — the
 * same ordering the Sidebar test's olas seeds use.
 */
function seed(next: unknown[]) {
  tree = next;
  profilesQuery.setData(() => next as never);
  catalogListQuery.setData(
    'conn-1',
    'shop',
    () => listingFrom(next, { connectionId: 'conn-1', parent: { database: 'shop' } }) as never
  );
}

function seedTree(collections: string[], connectionName = 'Local') {
  seed([
    {
      id: 'conn-1',
      name: connectionName,
      databases: [{ name: 'shop', collections: collections.map((name) => ({ name })) }]
    }
  ]);
}

/** The same seed plus a second, write-protected connection to copy INTO. */
function seedTreeWithProtectedTarget() {
  seed([
    {
      id: 'conn-1',
      name: 'Local',
      databases: [{ name: 'shop', collections: COLLECTIONS.map((name) => ({ name })) }]
    },
    {
      id: 'conn-2',
      name: 'Prod-EU',
      writeProtection: { enabled: true },
      databases: [{ name: 'shop', collections: [] }]
    }
  ]);
}

function make(
  deps: Record<string, unknown>,
  extra?: Partial<ExportDatabaseControllerProps>,
  collections: string[] = COLLECTIONS
) {
  const c = createTestController(exportDatabaseController, {
    deps: deps as never,
    props: { ...baseProps, ...extra }
  });
  seedTree(collections);
  return c;
}

describe('exportDatabaseController — initial state', () => {
  it('starts in file mode, writing JSON, with no directory chosen', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.mode.value).toBe('files');
    expect(c.api.format.value).toBe('json');
    expect(c.api.dirPath.value).toBe('');
    expect(c.api.isExporting.value).toBe(false);
    expect(c.api.exportProgress.value).toBe(null);
    c.dispose();
  });

  it('defaults the copy target to the same connection and a _copy suffix', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.targetConnectionId.value).toBe('conn-1');
    expect(c.api.targetDbName.value).toBe('shop_copy');
    c.dispose();
  });

  it('opens straight into database mode when a target was prefilled', () => {
    const { deps } = makeDeps();
    const c = make(deps, {
      prefillTarget: { connectionId: 'conn-2', dbName: 'shop_restored' }
    });
    expect(c.api.mode.value).toBe('database');
    expect(c.api.targetConnectionId.value).toBe('conn-2');
    expect(c.api.targetDbName.value).toBe('shop_restored');
    c.dispose();
  });

  it('a prefilled target without a name still gets the _copy default', () => {
    const { deps } = makeDeps();
    const c = make(deps, { prefillTarget: { connectionId: 'conn-2' } });
    expect(c.api.mode.value).toBe('database');
    expect(c.api.targetDbName.value).toBe('shop_copy');
    c.dispose();
  });
});

describe('exportDatabaseController — collection selection', () => {
  it('selects everything as soon as the list arrives, with no seeding step', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect([...c.api.selectedCollections.value]).toEqual(COLLECTIONS);
    expect(c.api.allSelected.value).toBe(true);
    c.dispose();
  });

  it('is not "all selected" while the list is still empty', () => {
    const { deps } = makeDeps();
    const c = make(deps, undefined, []);
    expect(c.api.allSelected.value).toBe(false);
    expect(c.api.selectedCollections.value.size).toBe(0);
    c.dispose();
  });

  it('toggle removes then restores a collection', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.toggleCollection('orders');
    expect(c.api.selectedCollections.value.has('orders')).toBe(false);
    expect(c.api.allSelected.value).toBe(false);

    c.api.toggleCollection('orders');
    expect(c.api.selectedCollections.value.has('orders')).toBe(true);
    expect(c.api.allSelected.value).toBe(true);
    c.dispose();
  });

  it('deselectAll empties the selection, selectAll restores it', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.deselectAll();
    expect(c.api.selectedCollections.value.size).toBe(0);
    expect(c.api.allSelected.value).toBe(false);

    c.api.selectAll();
    expect([...c.api.selectedCollections.value]).toEqual(COLLECTIONS);
    expect(c.api.allSelected.value).toBe(true);
    c.dispose();
  });

  it('a collection that appears later is included, without disturbing exclusions', () => {
    // Tracking exclusions rather than selections is what makes this work. "Appears later" is a
    // fresh tree landing in the shared cache (a sync finishing, an MCP change).
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.toggleCollection('carts');

    seedTree([...COLLECTIONS, 'invoices']);

    // Sorted, because the list is derived through the same `.sort()` the bridge applies —
    // pushing an already-built array straight into the signal would show insertion order,
    // which production never shows.
    expect([...c.api.selectedCollections.value]).toEqual(['invoices', 'orders', 'users']);
    expect(c.api.allSelected.value).toBe(false);
    c.dispose();
  });

  it('filters by search, case-insensitively, and shows everything when cleared', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.collectionSearch.set('OR');
    expect(c.api.filteredCollections.value).toEqual(['orders']);

    c.api.collectionSearch.set('s');
    expect(c.api.filteredCollections.value).toEqual(COLLECTIONS);

    c.api.collectionSearch.set('   ');
    expect(c.api.filteredCollections.value).toEqual(COLLECTIONS);
    c.dispose();
  });

  it('search narrows what is listed, not what is selected', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.collectionSearch.set('orders');
    expect(c.api.filteredCollections.value).toEqual(['orders']);
    expect(c.api.selectedCollections.value.size).toBe(3);
    c.dispose();
  });
});

describe('exportDatabaseController — canExport', () => {
  it('file mode needs a directory and at least one collection', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.canExport.value).toBe(false);

    c.api.dirPath.set('/tmp/out');
    expect(c.api.canExport.value).toBe(true);

    c.api.deselectAll();
    expect(c.api.canExport.value).toBe(false);
    c.dispose();
  });

  it('database mode needs a target name instead of a directory', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.mode.set('database');
    expect(c.api.canExport.value).toBe(true);

    c.api.targetDbName.set('');
    expect(c.api.canExport.value).toBe(false);
    c.dispose();
  });
});

describe('exportDatabaseController — browseDirectory', () => {
  it('fills the path, and a cancelled dialog leaves it alone', async () => {
    const { deps, dialog } = makeDeps({ openDirectory: async () => '/picked' });
    const c = make(deps);

    await c.api.browseDirectory();
    expect(dialog.openDirectoryGrant).toHaveBeenCalledTimes(1);
    expect(c.api.dirPath.value).toBe('/picked');

    dialog.openDirectoryGrant.mockImplementationOnce(async () => null);
    await c.api.browseDirectory();
    expect(c.api.dirPath.value).toBe('/picked');
    c.dispose();
  });
});

describe('exportDatabaseController — exporting to files', () => {
  it('refuses without a directory', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);

    await c.api.handleExport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a directory to export to');
    c.dispose();
  });

  it('refuses a directory that has no grant', async () => {
    // A path set outside the directory dialog has no grant behind it, and the route takes only a
    // grant.
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.dirPath.set('/tmp/out');

    await c.api.handleExport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please select a directory to export to');
    c.dispose();
  });

  it('omits the collections filter when everything is selected', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/out');

    await c.api.handleExport();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.procedure).toBe('exportDatabase');
    expect(calls[0]?.input).toMatchObject({
      connectionId: 'conn-1',
      dbName: 'shop',
      grant: 'grant:/tmp/out',
      format: 'json',
      collections: undefined
    });
    expect(typeof calls[0]?.input['operationId']).toBe('string');
    expect(c.api.isExporting.value).toBe(true);
    c.dispose();
  });

  it('sends the explicit list once something is unchecked', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/out');
    c.api.toggleCollection('carts');

    await c.api.handleExport();

    expect(calls[0]?.input['collections']).toEqual(['orders', 'users']);
    c.dispose();
  });

  it('carries the chosen format', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/out');
    c.api.format.set('csv');

    await c.api.handleExport();

    expect(calls[0]?.input['format']).toBe('csv');
    c.dispose();
  });
});

describe('exportDatabaseController — copying into another database', () => {
  it('refuses without a target name', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.mode.set('database');
    c.api.targetDbName.set('');

    await c.api.handleExport();

    expect(calls).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Please enter a target database name');
    c.dispose();
  });

  it('sends source and target, honouring an edited target', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.mode.set('database');
    c.api.targetConnectionId.set('conn-2');
    c.api.targetDbName.set('shop_backup');

    await c.api.handleExport();

    expect(calls[0]?.procedure).toBe('duplicateDatabase');
    expect(calls[0]?.input).toMatchObject({
      sourceConnectionId: 'conn-1',
      sourceDbName: 'shop',
      targetConnectionId: 'conn-2',
      targetDbName: 'shop_backup',
      collections: undefined
    });
    c.dispose();
  });

  it('sends the explicit list once something is unchecked', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.mode.set('database');
    c.api.toggleCollection('users');

    await c.api.handleExport();

    expect(calls[0]?.input['collections']).toEqual(['carts', 'orders']);
    c.dispose();
  });
});

describe('exportDatabaseController — failures', () => {
  it('logs, toasts, abandons tracking, and keeps the modal open', async () => {
    const { deps, toast, modals, log, dialog } = makeDeps({ fail: true });
    const c = make(deps);
    await pickDirectory(c, dialog, '/tmp/out');

    await c.api.handleExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Target unreachable' });
    expect(log.error).toHaveBeenCalled();
    expect(c.api.isExporting.value).toBe(false);
    expect(c.api.exportProgress.value).toBe(null);
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('reports a duplication failure the same way', async () => {
    const { deps, toast } = makeDeps({ fail: true });
    const c = make(deps);
    c.api.mode.set('database');

    await c.api.handleExport();

    expect(toast.error).toHaveBeenCalledWith('Export failed', { detail: 'Target unreachable' });
    expect(c.api.isExporting.value).toBe(false);
    c.dispose();
  });

  it('closeModal closes whatever id the view passes', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.closeModal('modal-1');
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });
});

/**
 * Duplicating a database WRITES the target. The duplicate runs on the raw driver, so the query
 * sandbox's write guard never sees it. The sidecar refuses a write into a write-protected
 * database, and this confirm is what makes the refusal a question rather than an error toast.
 */
describe('exportDatabaseController — a write-protected copy target', () => {
  const armed = (confirm: boolean) => {
    const harness = makeDeps({ confirm });
    const c = make(harness.deps);
    seedTreeWithProtectedTarget();
    c.api.mode.set('database');
    c.api.targetConnectionId.set('conn-2');
    c.api.targetDbName.set('shop');
    return { ...harness, c };
  };

  it('asks before writing, naming the connection and what protection covers', async () => {
    const { c, confirmAsk, calls } = armed(true);

    await c.api.handleExport();

    expect(confirmAsk).toHaveBeenCalledOnce();
    const asked = confirmAsk.mock.calls[0]?.[0] as {
      message: string;
      variant?: string;
      protection?: { connectionName: string; dbName: string; collectionName?: string };
    };
    // The scope is STRUCTURED, not a sentence. See `ConfirmProtection`.
    expect(asked.protection).toMatchObject({ connectionName: 'Prod-EU' });
    expect(asked.variant).toBe('danger');
    expect(calls.at(-1)?.procedure).toBe('duplicateDatabase');
    expect(calls.at(-1)?.input['bypassWriteProtection']).toBe(true);

    c.dispose();
  });

  it('copies nothing when the dialog is declined', async () => {
    const { c, calls } = armed(false);

    await c.api.handleExport();

    expect(calls.some((call) => call.procedure === 'duplicateDatabase')).toBe(false);
    expect(c.api.isExporting.value).toBe(false);

    c.dispose();
  });

  it('asks nothing, and sends no flag, when the target is unprotected', async () => {
    const harness = makeDeps();
    const c = make(harness.deps);
    c.api.mode.set('database');
    c.api.targetDbName.set('shop_copy');

    await c.api.handleExport();

    expect(harness.confirmAsk).not.toHaveBeenCalled();
    expect(harness.calls.at(-1)?.input).not.toHaveProperty('bypassWriteProtection');

    c.dispose();
  });

  /** A FILE export writes no database, so target protection has nothing to say about it. */
  it('does not ask in file mode', async () => {
    const { deps, confirmAsk, calls } = makeDeps({ openDirectory: async () => '/tmp/out' });
    const c = make(deps);
    seedTreeWithProtectedTarget();
    c.api.targetConnectionId.set('conn-2');
    await c.api.browseDirectory();

    await c.api.handleExport();

    expect(confirmAsk).not.toHaveBeenCalled();
    expect(calls.at(-1)?.procedure).toBe('exportDatabase');

    c.dispose();
  });
});

describe('exportDatabaseController — a SQL database', () => {
  it('lists the tables by schema, starts with the views unchecked, and sends the chosen ones', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = createTestController(exportDatabaseController, {
      deps: deps as never,
      props: { ...baseProps, sql: { providerId: 'postgresql' } }
    });
    await vi.waitFor(() => expect(c.api.availableCollections.value).toHaveLength(3));
    expect(c.api.sqlEngine).toBe('postgresql');
    expect([...c.api.sqlKinds.value]).toEqual([
      ['sales.open_orders', 'view'],
      ['stats.daily', 'materialized view']
    ]);
    expect([...c.api.selectedCollections.value]).toEqual(['sales.orders']);
    c.api.toggleCollection('stats.daily');
    expect(c.api.selectedCollections.value.has('stats.daily')).toBe(true);
    c.api.selectAll();
    expect(c.api.allSelected.value).toBe(true);
    c.api.deselectAll();
    expect(c.api.selectedCollections.value.size).toBe(0);
    c.api.toggleCollection('sales.orders');
    c.api.toggleCollection('stats.daily');
    await pickDirectory(c, dialog, '/tmp/out');

    await c.api.handleExport();

    expect(calls.at(-1)).toMatchObject({
      procedure: 'sqlExport.exportDatabase',
      input: {
        connectionId: 'conn-1',
        database: 'shop',
        grant: 'grant:/tmp/out',
        format: 'json',
        tables: [
          { schema: 'sales', name: 'orders' },
          { schema: 'stats', name: 'daily' }
        ]
      }
    });
    c.dispose();
  });
});

describe('exportDatabaseController', () => {
  it('two tables whose names join to one text stay two rows, and Select All sends both', async () => {
    sqlTables = [
      { schema: 'a.b', name: 'c', kind: 'table' },
      { schema: 'a', name: 'b.c', kind: 'table' }
    ];
    try {
      const { deps, calls, dialog } = makeDeps();
      const c = createTestController(exportDatabaseController, {
        deps: deps as never,
        props: { ...baseProps, sql: { providerId: 'postgresql' } }
      });
      await vi.waitFor(() => expect(c.api.availableCollections.value).toHaveLength(2));
      expect(c.api.availableCollections.value).toEqual(['"a.b".c', 'a."b.c"']);
      await pickDirectory(c, dialog, '/tmp/out');
      await c.api.handleExport();
      expect(calls.at(-1)?.input['tables']).toEqual([
        { schema: 'a.b', name: 'c' },
        { schema: 'a', name: 'b.c' }
      ]);
      c.dispose();
    } finally {
      sqlTables = SQL_TABLES;
    }
  });

  it('a SQL database exports to Excel', async () => {
    const { deps, calls, dialog } = makeDeps();
    const c = createTestController(exportDatabaseController, {
      deps: deps as never,
      props: { ...baseProps, sql: { providerId: 'postgresql' } }
    });
    await vi.waitFor(() => expect(c.api.availableCollections.value).toHaveLength(3));
    c.api.chooseFormat('xlsx');
    expect(c.api.format.value).toBe('xlsx');
    await pickDirectory(c, dialog, '/tmp/out');
    await c.api.handleExport();
    expect(calls.at(-1)?.input['format']).toBe('xlsx');
    c.dispose();
  });
});
