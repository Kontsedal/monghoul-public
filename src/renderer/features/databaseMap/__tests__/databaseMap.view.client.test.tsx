import { createTestController } from '@kontsedal/olas-core/testing';
import { useDatabaseMapBridge } from '@renderer/features/databaseMap/databaseMap.bridge';
import {
  type DatabaseMapApi,
  databaseMapController
} from '@renderer/features/databaseMap/databaseMap.controller';
import { DatabaseMapView } from '@renderer/features/databaseMap/databaseMap.view';
import { createAppEvents } from '@renderer/platform/events';
import type { DatabaseMap, DatabaseMapFinding } from '@shared/databaseMap/databaseMap';
import type { DatabaseMapTab } from '@shared/types';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CLICKHOUSE_MAP } from '../../../../../.storybook/fixtures/databaseMapClickhouse';
import {
  POSTGRESQL_MAP,
  POSTGRESQL_MAP_SCANNING
} from '../../../../../.storybook/fixtures/databaseMapPostgresql';

/**
 * The Database Map tab as a user sees it: the real controller and bridge over a PostgreSQL map and
 * a MongoDB one, through the map, the relations or collections list, the findings and the
 * inspector. Each surface is MongoDB's, with the catalog's words.
 */

vi.mock('@renderer/hooks/useContainerWidth', () => ({
  useContainerWidth: () => ({ isSmall: false, width: 1600, containerRef: () => {} })
}));

const TAB: DatabaseMapTab = {
  id: 'tab-1',
  type: 'database-map',
  title: 'Map: warehouse',
  order: 0,
  active: true,
  connectionId: 'conn-analytics',
  dbName: 'warehouse'
};

const NO_INDEX: DatabaseMapFinding = {
  id: 'no-index:orders:customerId',
  kind: 'no-index',
  collection: 'orders',
  path: 'customerId',
  relationshipId: 'r1',
  target: 'customers',
  hidden: false
};

const MONGO_MAP: DatabaseMap = {
  connectionId: 'conn-analytics',
  dbName: 'warehouse',
  collections: [
    {
      name: 'orders',
      kind: 'collection',
      status: 'done',
      documents: 1200,
      sampled: 100,
      fields: [{ path: 'customerId', depth: 0, type: 'ObjectId', optional: false }]
    },
    { name: 'customers', kind: 'collection', status: 'done', documents: 40, fields: [] }
  ],
  relationships: [
    {
      id: 'r1',
      source: { collection: 'orders', path: 'customerId' },
      target: { collection: 'customers', path: '_id' },
      tier: 'likely',
      score: 70,
      evidence: null,
      verdict: null,
      origin: 'scan',
      updatedAt: 'x'
    }
  ],
  findings: [NO_INDEX],
  scan: {
    id: 's1',
    status: 'finished',
    options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
    startedAt: '2026-10-22T10:00:00.000Z',
    finishedAt: '2026-10-22T10:00:05.000Z',
    elapsedMs: 5000,
    progress: { collectionsDone: 2, collectionsTotal: 2 },
    budget: { valuesChecked: 32, valuesBudget: 2000, commands: 9 },
    found: { verified: 0, likely: 1 },
    gaps: [],
    remaining: 0
  },
  scannedAt: '2026-10-22T10:00:05.000Z'
};

// The layout and the canvas are chunks the tab loads with `import()`. Loaded here once, each test
// draws the same map: else a chunk that lands after a test's last await, which a busy machine
// makes likely, leaves that test, or the whole file, with no canvas.
beforeAll(async () => {
  await import('@renderer/features/databaseMap/canvas/mapLayout');
  await import('@renderer/features/databaseMap/canvas/mapCanvas');
});

function mount(map: DatabaseMap) {
  const mutation = () => ({ mutate: vi.fn(async () => ({})) });
  const deps = {
    trpc: {
      tab: { get: { query: async () => TAB }, addQuery: mutation() },
      databaseMap: {
        get: { query: async () => map },
        startScan: mutation(),
        stopScan: mutation(),
        setVerdict: mutation(),
        removeRelationship: mutation(),
        addRelationship: mutation(),
        setFindingHidden: mutation(),
        compare: { query: async () => ({ history: { snapshots: [] }, findings: [] }) }
      },
      system: { writeFile: mutation() },
      providerTabs: { create: { mutate: vi.fn(async () => ({ id: 'draft-1' })) } },
      workspace: { get: { query: async () => ({ tabs: {}, windows: [] }) } },
      providerProfiles: fakeProfileRoutes(() => [{ id: 'conn-analytics', name: 'Analytics' }]),
      providerCatalog: {
        listChildren: {
          query: async () => ({
            items: [],
            nextToken: null,
            observedAt: 0,
            complete: true,
            listing: { state: 'complete', listedAt: 0 }
          })
        }
      }
    },
    queryClient: {} as never,
    events: createAppEvents(),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    clipboard: { writeText: vi.fn(async () => {}) },
    dialog: { saveFileGrant: vi.fn(async () => null) },
    editorBuffer: { requestFocus: vi.fn() },
    platform: { focusWindow: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => Date.parse('2026-10-22T12:00:00.000Z')
  };
  const c = createTestController(databaseMapController, {
    deps: deps as never,
    props: { tabId: 'tab-1', initialActive: true }
  });
  function Host({ api }: { api: DatabaseMapApi }) {
    const bridge = useDatabaseMapBridge(api, { isActive: true });
    return <DatabaseMapView controller={bridge} />;
  }
  render(<Host api={c.api} />);
  return { c, deps };
}

const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
};

/**
 * Mounts the tab and waits until its map is drawn: the canvas is there and its first fit, which
 * waits for an animation frame, has run. A map with no line draws no canvas.
 */
async function mountDrawn(map: DatabaseMap) {
  const mounted = mount(map);
  await settle();
  if (map.relationships.length > 0) {
    await screen.findByTestId('map-canvas', undefined, { timeout: 10_000 });
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
  return mounted;
}

const tab = (name: RegExp) => screen.getByRole('radio', { name });

describe('the map tab on a PostgreSQL map', () => {
  it('draws the tables by schema, the declared and Likely lines, and selects them', async () => {
    const { c } = await mountDrawn(POSTGRESQL_MAP);
    expect(screen.getByText(/6 relations · 4 foreign keys · 1 more line/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scan' })).toBeInTheDocument();
    // happy-dom lays nothing out, so the canvas draws no edge: select the line as a click does.
    act(() =>
      c.api.select({
        kind: 'relationship',
        id: 'likely:sales.events:product_id:sales.products:id'
      })
    );
    await settle();
    expect(screen.getByTestId('map-confirm')).toBeInTheDocument();
    expect(screen.getByText('As a join')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('map-confirm'));
    await settle();
    expect(c.api.selection.value).toMatchObject({ kind: 'relationship' });
    act(() => c.api.select({ kind: 'collection', name: 'sales.orders' }));
    await settle();
    expect(screen.getByRole('button', { name: 'Open in a SQL query' })).toBeInTheDocument();
    c.dispose();
  });

  it('lists the relations and the catalog findings, each with its SQL action', async () => {
    const { c, deps } = await mountDrawn(POSTGRESQL_MAP);
    fireEvent.click(tab(/Relations/));
    await settle();
    const list = screen.getByTestId('map-collections');
    expect(within(list).getByText('sales.orders')).toBeInTheDocument();
    expect(within(list).getByText('"Reporting"."Monthly Sales"')).toBeInTheDocument();
    fireEvent.click(tab(/Findings/));
    await settle();
    expect(screen.getByText('Foreign key without an index')).toBeInTheDocument();
    expect(screen.getByText('Table without a primary key')).toBeInTheDocument();
    expect(screen.queryByText(/Newly seen/)).toBeNull();
    const row = screen.getByTestId(
      'finding-foreign-key-no-index:sales.order_items:order_items_product_fk'
    );
    // The first button is the finding's action: its SQL in a draft that runs nothing.
    fireEvent.click(within(row).getAllByRole('button')[0]!);
    await settle();
    expect(deps.trpc.providerTabs.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          text: 'CREATE INDEX ON "sales"."order_items" ("product_id");'
        })
      })
    );
    fireEvent.click(within(row).getByRole('button', { name: /^Hide:/ }));
    await settle();
    expect(deps.trpc.databaseMap.setFindingHidden.mutate).toHaveBeenCalled();
    c.dispose();
  });

  it('a running Scan shows its band and counts lines', async () => {
    const { c } = await mountDrawn(POSTGRESQL_MAP_SCANNING);
    expect(screen.getByTestId('map-scan-band')).toHaveTextContent('Scanning · 0 of 1 lines');
    expect(screen.getByRole('button', { name: 'Stop the scan' })).toBeInTheDocument();
    c.dispose();
  });
});

describe('the map tab on a SQLite map', () => {
  it("states a SQL map's Scan settings in its own words", async () => {
    const { c } = await mountDrawn(POSTGRESQL_MAP);
    const button = screen.getByTestId('map-scan-settings');
    expect(button).toHaveTextContent(/, 100 values$/);
    fireEvent.click(button);
    await settle();
    expect(screen.getByRole('group', { name: 'Values per line' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemcheckbox')).toBeNull();
    c.dispose();
  });

  it('counts tables and views apart', async () => {
    const collections = POSTGRESQL_MAP.collections.map((node, i) =>
      i === POSTGRESQL_MAP.collections.length - 1 ? { ...node, kind: 'view' as const } : node
    );
    const { c } = await mountDrawn({ ...POSTGRESQL_MAP, providerId: 'sqlite', collections });
    expect(
      screen.getByText(/5 tables · 1 view · 4 foreign keys · 1 more line/)
    ).toBeInTheDocument();
    c.dispose();
  });
});

describe("MongoDB's map tab is as before", () => {
  it('shows the scan status, the collections list with sizes, and the findings', async () => {
    const { c } = await mountDrawn(MONGO_MAP);
    expect(screen.getByText(/2 collections · 1 relationship/)).toBeInTheDocument();
    fireEvent.click(tab(/Collections/));
    await settle();
    expect(within(screen.getByTestId('map-collections')).getByText('orders')).toBeInTheDocument();
    fireEvent.click(tab(/Findings/));
    await settle();
    expect(screen.getByText('Reference without an index')).toBeInTheDocument();
    c.dispose();
  });

  it('states the scan settings beside Scan and changes them after the first scan', async () => {
    const options = { sampleSize: 250, deadlineSeconds: 0, verify: true };
    const { c, deps } = await mountDrawn({ ...MONGO_MAP, scan: { ...MONGO_MAP.scan!, options } });
    const button = screen.getByRole('button', { name: 'Scan settings: No limit, 250 documents' });
    expect(button).toHaveTextContent('No limit, 250 documents');
    fireEvent.click(button);
    await settle();
    expect(screen.getByRole('menuitemradio', { name: 'No limit' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    // Every sample size is on offer. The digits group by the locale.
    expect(screen.getByRole('menuitemradio', { name: /^1.000$/ })).not.toHaveAttribute(
      'aria-disabled',
      'true'
    );
    fireEvent.click(screen.getByRole('menuitemradio', { name: '5 min' }));
    await settle();
    expect(c.api.scanOptions.value).toEqual({ ...options, deadlineSeconds: 300 });
    expect(screen.getByTestId('map-scan-settings')).toHaveTextContent('5 min, 250 documents');
    // The check against the data, which the seed can keep off, turns back on here.
    fireEvent.click(screen.getByTestId('map-scan-settings'));
    await settle();
    const check = screen.getByRole('menuitemcheckbox', {
      name: 'Check references against the data'
    });
    expect(check).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(check);
    await settle();
    expect(c.api.scanOptions.value.verify).toBe(false);
    expect(screen.getByTestId('map-scan-settings')).toHaveTextContent(
      '5 min, 250 documents, no data check'
    );
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
    await settle();
    expect(deps.trpc.databaseMap.startScan.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ sampleSize: 250, deadlineSeconds: 300, verify: false })
    );
    c.dispose();
  });

  it("a collection's inspector: its references, its neighbours, a query, its schema and a scan", async () => {
    const { c, deps } = await mountDrawn(MONGO_MAP);
    act(() => c.api.select({ kind: 'collection', name: 'orders' }));
    await settle();
    const inspector = screen.getByTestId('map-inspector-collection');
    fireEvent.click(within(inspector).getByRole('button', { name: 'Show only its neighbours' }));
    await settle();
    expect(c.api.focus.value).toBe('orders');
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole map' }));
    await settle();
    expect(c.api.focus.value).toBeNull();
    fireEvent.click(within(inspector).getByRole('button', { name: 'Query this collection' }));
    fireEvent.click(within(inspector).getByRole('button', { name: /^Schema/ }));
    fireEvent.click(within(inspector).getByRole('button', { name: 'Scan this collection' }));
    await settle();
    expect(deps.trpc.databaseMap.startScan.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ only: ['orders'] })
    );
    // The rail filters and locates.
    fireEvent.change(screen.getByLabelText('Filter collections'), { target: { value: 'cust' } });
    await settle();
    expect(c.api.railFilter.value).toBe('cust');
    c.dispose();
  });
});

describe('the status line, the Scan button and the toolbar of each map', () => {
  it('a ClickHouse map counts its tables and its lines, with no foreign keys', async () => {
    const { c } = await mountDrawn(CLICKHOUSE_MAP);
    const tables = CLICKHOUSE_MAP.collections.length;
    const lines = CLICKHOUSE_MAP.relationships.length;
    const line = screen.getByText(new RegExp(`^${tables} tables · ${lines} lines?`));
    expect(line.textContent).not.toMatch(/foreign key/);
    // A catalog map's Scan checks the likely lines.
    expect(screen.getByRole('button', { name: 'Scan' })).toHaveAttribute(
      'title',
      'Check the likely lines against their values'
    );
    c.dispose();
  });

  it('a MongoDB map not scanned yet says so', async () => {
    const { c } = await mountDrawn({ ...MONGO_MAP, scan: null, scannedAt: undefined });
    expect(screen.getByText('2 collections · not scanned yet')).toBeInTheDocument();
    c.dispose();
  });

  it('a stopped scan with collections left offers Resume, which resumes it', async () => {
    const stopped = {
      ...MONGO_MAP,
      scan: { ...MONGO_MAP.scan!, status: 'stopped' as const, remaining: 3 }
    };
    const { c, deps } = await mountDrawn(stopped);
    const resume = screen.getByRole('button', { name: 'Resume scan' });
    expect(resume).toHaveAttribute('title', 'Resume the scan where it stopped');
    fireEvent.click(resume);
    await settle();
    expect(deps.trpc.databaseMap.startScan.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ resume: true })
    );
    c.dispose();
  });

  it('Export opens its menu with the image and the text exports; Image opens its dialog', async () => {
    const { c, deps } = await mountDrawn(MONGO_MAP);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await settle();
    expect(screen.getByRole('menuitem', { name: /^Image/ })).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem', { name: /Mermaid/ }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Image/ }));
    await settle();
    expect(deps.modals.openRegistry).toHaveBeenCalledWith(
      'export-map-image',
      expect.objectContaining({ dbName: 'warehouse' })
    );
    expect(screen.queryByRole('menuitem', { name: /^Image/ })).toBeNull();
    c.dispose();
  });

  it('Show picks the lines the map draws, and Add relationship opens its dialog', async () => {
    const { c, deps } = await mountDrawn(MONGO_MAP);
    fireEvent.click(screen.getByLabelText('Show'));
    await settle();
    fireEvent.click(screen.getByRole('option', { name: /^Also possible/ }));
    await settle();
    expect(c.api.show.value).toBe('possible');
    fireEvent.click(screen.getByRole('button', { name: 'Add relationship' }));
    await settle();
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('add-relationship', expect.anything());
    c.dispose();
  });

  it('the findings narrow by kind, and the hidden ones show on their own', async () => {
    const hidden = { ...NO_INDEX, id: 'no-index:orders:other', path: 'other', hidden: true };
    const { c } = await mountDrawn({ ...MONGO_MAP, findings: [NO_INDEX, hidden] });
    fireEvent.click(tab(/Findings/));
    await settle();
    fireEvent.click(screen.getByLabelText('Kind'));
    await settle();
    fireEvent.click(screen.getByRole('option', { name: 'All' }));
    await settle();
    expect(c.api.findingKind.value).toBe('all');
    const toggle = screen.getByTestId('findings-hidden');
    expect(toggle).toHaveTextContent('1 hidden');
    fireEvent.click(toggle);
    await settle();
    expect(screen.getByTestId('findings-hidden')).toHaveTextContent('Back to findings');
    expect(c.api.showHidden.value).toBe(true);
    fireEvent.click(screen.getByTestId('findings-hidden'));
    await settle();
    expect(c.api.showHidden.value).toBe(false);
    expect(screen.getByTestId('findings-hidden')).toHaveTextContent('1 hidden');
    c.dispose();
  });
});

describe('a map with nothing to draw yet', () => {
  it('a map never scanned and with no line opens on its first-run screen', async () => {
    const { c } = await mountDrawn({ ...MONGO_MAP, relationships: [], findings: [], scan: null });
    expect(screen.getByRole('button', { name: /Start scan/ })).toBeInTheDocument();
    c.dispose();
  });

  it('a scan that failed with no line says so and offers to try again', async () => {
    const failed = {
      ...MONGO_MAP,
      relationships: [],
      findings: [],
      scan: { ...MONGO_MAP.scan!, status: 'failed' as const }
    };
    const { c } = await mountDrawn(failed);
    expect(screen.getByRole('button', { name: /Try again/ })).toBeInTheDocument();
    c.dispose();
  });

  it('a finished scan of a database with no collection says it is empty', async () => {
    const empty = { ...MONGO_MAP, collections: [], relationships: [], findings: [] };
    const { c } = await mountDrawn(empty);
    expect(screen.getByRole('button', { name: /Scan again/ })).toBeInTheDocument();
    c.dispose();
  });
});
