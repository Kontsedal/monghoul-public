import { createTestController } from '@kontsedal/olas-core/testing';
import { DATABASE_MAP_ACTION_REGISTRY } from '@renderer/features/databaseMap/databaseMap.actions';
import { databaseMapController } from '@renderer/features/databaseMap/databaseMap.controller';
import { createAppEvents } from '@renderer/platform/events';
import type {
  DatabaseMap,
  DatabaseMapFinding,
  DatabaseMapRelationship
} from '@shared/databaseMap/databaseMap';
import type { DatabaseMapTab } from '@shared/types';
import { AWKWARD_NAMES, runShellCode } from '@tests/helpers/app/generatedCode';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { highlightEveryRow, mockCallsOf } from '@tests/helpers/client/menuInertness';
import { describe, expect, it, vi } from 'vitest';

const TAB: DatabaseMapTab = {
  id: 'tab-1',
  type: 'database-map',
  title: 'Map: shop',
  order: 0,
  active: true,
  connectionId: 'conn-1',
  dbName: 'shop'
};

const REL: DatabaseMapRelationship = {
  id: 'r1',
  source: { collection: 'orders', path: 'customerId' },
  target: { collection: 'customers', path: '_id' },
  tier: 'likely',
  score: 70,
  evidence: null,
  verdict: null,
  origin: 'scan',
  updatedAt: 'x'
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
const LARGE: DatabaseMapFinding = {
  id: 'large-arrays:orders:items',
  kind: 'large-arrays',
  collection: 'orders',
  path: 'items',
  max: 412,
  median: 3,
  sampled: 100,
  hidden: true
};

const MAP: DatabaseMap = {
  connectionId: 'conn-1',
  dbName: 'shop',
  collections: [
    { name: 'orders', kind: 'collection', status: 'done', fields: [] },
    { name: 'customers', kind: 'collection', status: 'done', fields: [] }
  ],
  relationships: [REL],
  findings: [NO_INDEX, LARGE],
  scan: {
    id: 's1',
    status: 'finished',
    options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
    startedAt: 'x',
    elapsedMs: 0,
    progress: { collectionsDone: 2, collectionsTotal: 2 },
    budget: { valuesChecked: 32, valuesBudget: 2000, commands: 9 },
    found: { verified: 0, likely: 1 },
    gaps: [],
    remaining: 0
  }
};

function setup(opts: { tab?: DatabaseMapTab; map?: DatabaseMap; readFails?: boolean } = {}) {
  let fails = opts.readFails ?? false;
  const events = createAppEvents();
  const calls: { procedure: string; input: unknown }[] = [];
  let map = opts.map ?? MAP;
  const mutation = (procedure: string, answer: unknown = {}) => ({
    mutate: vi.fn(async (input: unknown) => {
      calls.push({ procedure, input });
      return answer;
    })
  });
  const deps = {
    trpc: {
      tab: {
        get: { query: async () => opts.tab ?? TAB },
        addQuery: mutation('addQuery', { id: 'tab-9', type: 'query' })
      },
      databaseMap: {
        get: {
          query: async () => {
            if (fails) throw new Error('connect ECONNREFUSED');
            return map;
          }
        },
        startScan: mutation('startScan', { scanId: 's2', alreadyRunning: false }),
        stopScan: mutation('stopScan'),
        setVerdict: mutation('setVerdict'),
        removeRelationship: mutation('removeRelationship'),
        addRelationship: mutation('addRelationship'),
        setFindingHidden: mutation('setFindingHidden'),
        compare: {
          query: async (input: unknown) => {
            calls.push({ procedure: 'compare', input });
            return {
              history: {
                snapshots: [],
                baseline: { scanId: 'scan-older', takenAt: '2026-09-14T10:00:00.000Z' }
              },
              findings: [
                {
                  id: 'new-field:orders:giftMessage',
                  kind: 'new-field',
                  collection: 'orders',
                  path: 'giftMessage',
                  documents: 4,
                  sampled: 100,
                  baselineSampled: 100,
                  baseline: '2026-09-14T10:00:00.000Z',
                  hidden: false
                }
              ]
            };
          }
        }
      },
      system: { writeFile: mutation('writeFile') },
      // A PostgreSQL map's drafts.
      providerTabs: { create: mutation('providerTabs.create', { id: 'draft-1' }) },
      workspace: { get: { query: async () => ({ tabs: {}, windows: [] }) } },
      providerProfiles: fakeProfileRoutes(() => [{ id: 'conn-1', name: 'prod' }]),
      // The empty map's load lists the database's collections.
      providerCatalog: {
        listChildren: {
          query: async (input: unknown) => {
            calls.push({ procedure: 'listChildren', input });
            return {
              items: [],
              nextToken: null,
              observedAt: 0,
              complete: true,
              listing: { state: 'complete', listedAt: 0 }
            };
          }
        }
      }
    },
    queryClient: {} as never,
    events,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    clipboard: { writeText: vi.fn(async () => {}) },
    // The host dialog answers the path with its grant.
    dialog: {
      saveFileGrant: vi.fn(async () => ({ path: 'C:/out/shop-map.mmd', grant: 'g-write' }))
    },
    editorBuffer: { requestFocus: vi.fn() },
    platform: { focusWindow: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const c = createTestController(databaseMapController, {
    deps: deps as never,
    props: { tabId: 'tab-1', initialActive: true }
  });
  return {
    c,
    deps,
    calls,
    events,
    setMap: (next: DatabaseMap) => {
      map = next;
    },
    /** The next map read answers. */
    heal: () => {
      fails = false;
    }
  };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('databaseMapController', () => {
  it('reads the map of its tab and is ready once it has one', async () => {
    const { c } = setup();
    await flush();
    expect(c.api.phase.value).toBe('ready');
    expect(c.api.shown.value.map((r) => r.id)).toEqual(['r1']);
    c.dispose();
  });

  it('opens on the first-run screen before any scan, and lists the collections once', async () => {
    const { c, calls } = setup({ map: { ...MAP, collections: [], relationships: [], scan: null } });
    await flush();
    expect(c.api.phase.value).toBe('first-run');
    const listed = calls.filter((call) => call.procedure === 'listChildren');
    expect(listed).toHaveLength(1);
    // A collections refresh of a database the cache does not hold lists it too, so no databases
    // sync follows.
    expect(listed[0]?.input).toMatchObject({
      connectionId: 'conn-1',
      parent: { kind: 'database' },
      refresh: true
    });
    c.dispose();
  });

  it('selects the collection "Show on Database Map" asked for', async () => {
    const { c } = setup({ tab: { ...TAB, selectedCollection: 'orders' } });
    await flush();
    expect(c.api.selection.value).toEqual({ kind: 'collection', name: 'orders' });
    c.dispose();
  });

  it('follows a focus for its own tab and ignores one for another', async () => {
    const { c, events } = setup();
    await flush();
    events.databaseMapFocus.emit({ tabId: 'other', collection: 'customers' });
    expect(c.api.selection.value).toBeNull();
    events.databaseMapFocus.emit({ tabId: 'tab-1', relationshipId: 'r1' });
    expect(c.api.selection.value).toEqual({ kind: 'relationship', id: 'r1' });
    c.dispose();
  });

  it('starts a scan with its options and its tab id, so closing the tab stops it', async () => {
    const { c, calls } = setup();
    await flush();
    c.api.setScanOptions({ sampleSize: 250, deadlineSeconds: 300, verify: false });
    c.api.startScan();
    await flush();
    expect(calls.find((call) => call.procedure === 'startScan')?.input).toEqual({
      connectionId: 'conn-1',
      dbName: 'shop',
      sampleSize: 250,
      deadlineSeconds: 300,
      verify: false,
      tabId: 'tab-1'
    });
    c.dispose();
  });

  it("opens with the last scan's options, so Scan and Resume do not send the defaults", async () => {
    const options = { sampleSize: 250, deadlineSeconds: 0, verify: false };
    const stopped = { ...MAP.scan!, status: 'stopped' as const, remaining: 2, options };
    const { c, calls } = setup({ map: { ...MAP, scan: stopped } });
    // Before the map arrives the options are the defaults, so Scan and Resume are off.
    expect(c.api.scanOptionsReady.value).toBe(false);
    expect(c.api.runAction('mongodb.databaseMap.scan')).toBe(false);
    expect(c.api.runAction('mongodb.databaseMap.resume')).toBe(false);
    await flush();
    expect(c.api.scanOptionsReady.value).toBe(true);
    expect(c.api.scanOptions.value).toEqual(options);
    c.api.resumeScan();
    await flush();
    expect(calls.find((call) => call.procedure === 'startScan')?.input).toMatchObject({
      sampleSize: 250,
      deadlineSeconds: 0,
      verify: false,
      resume: true
    });
    c.dispose();
  });

  it('keeps an option the user changed before the seed', async () => {
    const seeded = { sampleSize: 250, deadlineSeconds: 0, verify: false };
    const changed = setup({ map: { ...MAP, scan: { ...MAP.scan!, options: seeded } } });
    changed.c.api.setScanOptions({ sampleSize: 50, deadlineSeconds: 60, verify: true });
    await flush();
    expect(changed.c.api.scanOptions.value).toEqual({
      sampleSize: 50,
      deadlineSeconds: 60,
      verify: true
    });
    changed.c.dispose();
  });

  it('a failed map read is never a dead end: Scan sends the defaults, Retry reads again, and a later answer seeds', async () => {
    const { c, calls, heal } = setup({
      readFails: true,
      map: {
        ...MAP,
        scan: { ...MAP.scan!, options: { sampleSize: 250, deadlineSeconds: 0, verify: true } }
      }
    });
    await flush();
    expect(c.api.phase.value).toBe('error');
    expect(c.api.scanOptionsReady.value).toBe(true);
    expect(c.api.runAction('mongodb.databaseMap.scan')).toBe(true);
    await flush();
    expect(calls.find((call) => call.procedure === 'startScan')?.input).toMatchObject({
      sampleSize: 100,
      deadlineSeconds: 120
    });
    heal();
    c.api.retryMap();
    await flush();
    expect(c.api.phase.value).toBe('ready');
    // The seed was open: the answer sets the last scan's options.
    expect(c.api.scanOptions.value).toEqual({ sampleSize: 250, deadlineSeconds: 0, verify: true });
    c.dispose();
  });

  it('a read that failed keeps an option the user changed when the answer comes', async () => {
    const { c, heal } = setup({
      readFails: true,
      map: {
        ...MAP,
        scan: { ...MAP.scan!, options: { sampleSize: 250, deadlineSeconds: 0, verify: true } }
      }
    });
    await flush();
    c.api.setScanOptions({ sampleSize: 50, deadlineSeconds: 60, verify: true });
    heal();
    c.api.retryMap();
    await flush();
    expect(c.api.scanOptions.value).toEqual({ sampleSize: 50, deadlineSeconds: 60, verify: true });
    c.dispose();
  });

  it('scans one collection into the last scan, with a smaller sample for a retry', async () => {
    const { c, calls } = setup();
    await flush();
    c.api.scanCollection('orders', 20);
    await flush();
    expect(calls.find((call) => call.procedure === 'startScan')?.input).toMatchObject({
      only: ['orders'],
      sampleSize: 20
    });
    c.dispose();
  });

  it('dismisses, offers Undo on the source collection, and Undo clears the verdict', async () => {
    const { c, calls } = setup();
    await flush();
    c.api.dismiss('r1');
    await flush();
    expect(c.api.selection.value).toEqual({ kind: 'collection', name: 'orders' });
    expect(c.api.undo.value?.label).toBe('orders.customerId → customers');
    c.api.undoDismiss();
    await flush();
    expect(c.api.selection.value).toEqual({ kind: 'relationship', id: 'r1' });
    expect(
      calls.filter((call) => call.procedure === 'setVerdict').map((call) => call.input)
    ).toEqual([
      { connectionId: 'conn-1', dbName: 'shop', relationshipId: 'r1', verdict: 'dismissed' },
      { connectionId: 'conn-1', dbName: 'shop', relationshipId: 'r1', verdict: null }
    ]);
    c.dispose();
  });

  it('takes the Undo back and restores the selection when a dismiss is not saved', async () => {
    const { c, deps } = setup();
    await flush();
    c.api.select({ kind: 'relationship', id: 'r1' });
    deps.trpc.databaseMap.setVerdict.mutate.mockRejectedValueOnce(new Error('disk full'));
    c.api.dismiss('r1');
    await flush();
    expect(c.api.undo.value).toBeNull();
    expect(c.api.selection.value).toEqual({ kind: 'relationship', id: 'r1' });
    expect(deps.toast.error).toHaveBeenCalledWith('The verdict was not saved', {
      detail: 'disk full'
    });
    c.dispose();
  });

  it('keeps a selection the user made while a failed dismiss was saving', async () => {
    const { c, deps } = setup();
    await flush();
    let reject: (error: Error) => void = () => {};
    deps.trpc.databaseMap.setVerdict.mutate.mockImplementationOnce(
      () => new Promise((_resolve, fail) => (reject = fail))
    );
    c.api.dismiss('r1');
    c.api.select({ kind: 'collection', name: 'customers' });
    reject(new Error('disk full'));
    await flush();
    expect(c.api.selection.value).toEqual({ kind: 'collection', name: 'customers' });
    expect(c.api.undo.value).toBeNull();
    c.dispose();
  });

  it('offers the Undo again when the Undo is not saved', async () => {
    const { c, deps } = setup();
    await flush();
    c.api.dismiss('r1');
    await flush();
    const offered = c.api.undo.value;
    deps.trpc.databaseMap.setVerdict.mutate.mockRejectedValueOnce(new Error('disk full'));
    c.api.undoDismiss();
    await flush();
    expect(c.api.undo.value).toEqual(offered);
    expect(c.api.selection.value).toEqual({ kind: 'collection', name: 'orders' });
    expect(deps.toast.error).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('restores the selection when a remove is not saved', async () => {
    const { c, deps } = setup();
    await flush();
    c.api.select({ kind: 'relationship', id: 'r1' });
    deps.trpc.databaseMap.removeRelationship.mutate.mockRejectedValueOnce(new Error('disk full'));
    c.api.removeRelationship('r1');
    await flush();
    expect(c.api.selection.value).toEqual({ kind: 'relationship', id: 'r1' });
    expect(deps.toast.error).toHaveBeenCalledWith('The relationship was not removed', {
      detail: 'disk full'
    });
    c.dispose();
  });

  it('opens a relationship as a query that limits before it looks up', async () => {
    const { c, calls } = setup();
    await flush();
    c.api.openLookupInQueryTab('r1');
    const codes = () =>
      calls
        .filter((call) => call.procedure === 'addQuery')
        .map((call) => (call.input as { code: string }).code);
    await vi.waitFor(() => expect(codes()).toHaveLength(1));
    const [lookup = ''] = codes();
    expect(lookup).toContain('$limit: 100');
    expect(lookup.indexOf('$limit')).toBeLessThan(lookup.indexOf('$lookup'));
    c.api.queryCollection('orders');
    await vi.waitFor(() => expect(codes()).toHaveLength(2));
    expect(codes()[1]).toContain('.limit(100)');
    c.dispose();
  });

  it('narrows the map only when asked, and numbers each locate so a repeat still moves', async () => {
    const { c } = setup();
    await flush();
    // A click selects and never narrows: every box stays on the map.
    c.api.select({ kind: 'collection', name: 'orders' });
    expect(c.api.focus.value).toBeNull();
    expect(c.api.boxes.value.map((b) => b.name).sort()).toEqual(['customers', 'orders']);

    c.api.setFocus('orders');
    expect(c.api.focus.value).toBe('orders');
    expect(c.api.viewport.value).toBeNull();

    c.api.setViewport({ x: 10, y: 20, zoom: 0.5 });
    c.api.locateCollection('customers');
    // customers is a neighbour, so the narrowing stays and the camera is asked to move.
    expect(c.api.focus.value).toBe('orders');
    expect(c.api.locate.value?.name).toBe('customers');
    expect(c.api.selection.value).toEqual({ kind: 'collection', name: 'customers' });
    const first = c.api.locate.value?.seq ?? 0;
    c.api.locateCollection('customers');
    expect(c.api.locate.value?.seq).toBeGreaterThan(first);
    c.dispose();
  });

  it('counts the findings not hidden, and shows the hidden ones apart', async () => {
    const { c } = setup();
    await flush();
    expect(c.api.findingCount.value).toBe(1);
    expect(c.api.hiddenFindingCount.value).toBe(1);
    expect(c.api.findings.value.map((f) => f.id)).toEqual([NO_INDEX.id]);
    c.api.setShowHidden(true);
    expect(c.api.findings.value.map((f) => f.id)).toEqual([LARGE.id]);
    c.api.setShowHidden(false);
    c.api.setFindingKind('large-arrays');
    expect(c.api.findings.value).toEqual([]);
    c.dispose();
  });

  it('opens Create index with the field of a reference with no index', async () => {
    const { c, deps } = setup();
    await flush();
    c.api.runFindingAction(NO_INDEX);
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('create-index', {
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      connectionName: 'prod',
      initialKeys: { customerId: 1 }
    });
    c.dispose();
  });

  it('hides a finding through the sidecar, so a scan keeps it hidden', async () => {
    const { c, calls } = setup();
    await flush();
    c.api.hideFinding(NO_INDEX.id);
    await flush();
    expect(calls.find((call) => call.procedure === 'setFindingHidden')?.input).toEqual({
      connectionId: 'conn-1',
      dbName: 'shop',
      findingId: NO_INDEX.id,
      hidden: true
    });
    c.dispose();
  });

  it('saves the Mermaid diagram of the drawn relationships to the file the user picks', async () => {
    const { c, calls, deps } = setup();
    await flush();
    c.api.saveMermaid();
    await flush();
    expect(deps.dialog.saveFileGrant).toHaveBeenCalledWith('mermaid', 'shop-map-1970-01-01');
    const written = calls.find((call) => call.procedure === 'writeFile')?.input as {
      grant: string;
      content: string;
    };
    expect(written.grant).toBe('g-write');
    expect(written.content).toContain('orders }o..|| customers : "customerId"');
    c.dispose();
  });

  it('writes nothing and says nothing when the text export dialog is cancelled', async () => {
    const { c, calls, deps } = setup();
    await flush();
    deps.dialog.saveFileGrant.mockResolvedValueOnce(null as never);
    c.api.saveMermaid();
    await flush();
    expect(calls.some((call) => call.procedure === 'writeFile')).toBe(false);
    expect(deps.toast.success).not.toHaveBeenCalled();
    expect(deps.toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('opens Export image with the map as the tab has it', async () => {
    const { c, deps } = setup();
    await flush();
    c.api.select({ kind: 'collection', name: 'orders' });
    c.api.openExportImage();
    expect(deps.modals.openRegistry).toHaveBeenCalledWith(
      'export-map-image',
      expect.objectContaining({
        dbName: 'shop',
        connectionName: 'prod',
        screen: {
          fieldsMode: 'all',
          expanded: [],
          // The tab's Show choice, so "Current view" exports what the tab draws.
          relationships: [REL],
          selectedCollection: 'orders'
        }
      })
    );
    c.dispose();
  });

  it('compares with the scan the user picks, in place of the default group', async () => {
    const { c, calls } = setup();
    await flush();
    c.api.setBaseline('scan-older');
    await flush();
    expect(calls.find((call) => call.procedure === 'compare')?.input).toEqual({
      connectionId: 'conn-1',
      dbName: 'shop',
      baseline: 'scan-older'
    });
    expect(c.api.history.value?.baseline?.scanId).toBe('scan-older');
    expect(c.api.findings.value.map((f) => f.id)).toEqual([
      NO_INDEX.id,
      'new-field:orders:giftMessage'
    ]);
    c.dispose();
  });

  it('opens Add relationship with the collections and their fields', async () => {
    const { c, deps } = setup();
    await flush();
    c.api.openAddRelationship({ collection: 'orders', path: 'customerId' });
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('add-relationship', {
      connectionId: 'conn-1',
      dbName: 'shop',
      collections: [
        { name: 'orders', fields: [] },
        { name: 'customers', fields: [] }
      ],
      source: { collection: 'orders', path: 'customerId' }
    });
    c.dispose();
  });

  it('opens Delete map with the decisions and the hidden findings it can keep', async () => {
    const added: DatabaseMapRelationship = {
      ...REL,
      id: 'r2',
      source: { collection: 'orders', path: 'buyerId' },
      origin: 'user',
      verdict: 'confirmed'
    };
    const dismissed: DatabaseMapRelationship = { ...REL, id: 'r3', verdict: 'dismissed' };
    const { c, deps } = setup({ map: { ...MAP, relationships: [REL, added, dismissed] } });
    await flush();
    c.api.openDeleteMap();
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('delete-map', {
      connectionId: 'conn-1',
      connectionName: 'prod',
      dbName: 'shop',
      decisions: 2,
      hiddenFindings: 1
    });
    c.dispose();
  });
});

describe('databaseMapController — registered actions', () => {
  const scanAs = (status: string, remaining: number): DatabaseMap =>
    ({ ...MAP, scan: { ...MAP.scan!, status, remaining } }) as DatabaseMap;

  it('builds the Export menu from the registered actions, and each row runs its own export', async () => {
    const { c, deps, calls } = setup();
    await flush();
    const rows = c.api.exportMenu.value.flatMap((section) => section.items);
    expect(rows.map((row) => [row.id, row.actionId])).toEqual([
      ['image', 'mongodb.databaseMap.exportImage'],
      ['mermaid', 'mongodb.databaseMap.exportMermaid'],
      ['copy-mermaid', 'mongodb.databaseMap.copyMermaid'],
      ['markdown', 'mongodb.databaseMap.exportMarkdown'],
      ['json', 'mongodb.databaseMap.exportReferences']
    ]);
    rows.find((row) => row.id === 'image')?.onClick?.();
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('export-map-image', expect.anything());
    rows.find((row) => row.id === 'copy-mermaid')?.onClick?.();
    await flush();
    expect(deps.clipboard.writeText).toHaveBeenCalledOnce();
    for (const id of ['mermaid', 'markdown', 'json'])
      rows.find((row) => row.id === id)?.onClick?.();
    await flush();
    expect(deps.dialog.saveFileGrant).toHaveBeenCalledTimes(3);
    expect(calls.filter((call) => call.procedure === 'writeFile')).toHaveLength(3);
    c.dispose();
  });

  it('has a handler for every registered ID: each one runs on a map where its rule allows it', async () => {
    for (const id of DATABASE_MAP_ACTION_REGISTRY.ids) {
      const map =
        id === 'mongodb.databaseMap.stop'
          ? scanAs('running', 2)
          : id === 'mongodb.databaseMap.resume'
            ? scanAs('stopped', 2)
            : MAP;
      const { c } = setup({ map });
      await flush();
      expect(c.api.runAction(id), id).toBe(true);
      c.dispose();
    }
  });

  it('runs Stop only while a scan runs, and Scan only while none does', async () => {
    const idle = setup();
    await flush();
    expect(idle.c.api.runAction('mongodb.databaseMap.stop')).toBe(false);
    idle.c.api.stopScan();
    await flush();
    expect(idle.calls.some((call) => call.procedure === 'stopScan')).toBe(false);
    idle.c.dispose();

    const running = setup({ map: scanAs('running', 2) });
    await flush();
    running.c.api.startScan();
    running.c.api.stopScan();
    await flush();
    expect(running.calls.map((call) => call.procedure)).toContain('stopScan');
    expect(running.calls.map((call) => call.procedure)).not.toContain('startScan');
    running.c.dispose();
  });

  it('refuses Delete map while a scan runs', async () => {
    const { c, deps } = setup({ map: scanAs('running', 2) });
    await flush();
    c.api.openDeleteMap();
    expect(deps.modals.openRegistry).not.toHaveBeenCalledWith('delete-map', expect.anything());
    c.dispose();
  });

  it('resumes only a stopped scan with collections left', async () => {
    const finished = setup();
    await flush();
    expect(finished.c.api.runAction('mongodb.databaseMap.resume')).toBe(false);
    finished.c.dispose();

    // A stopped scan that read every collection has nothing to resume.
    const done = setup({ map: scanAs('stopped', 0) });
    await flush();
    expect(done.c.api.runAction('mongodb.databaseMap.resume')).toBe(false);
    done.c.dispose();

    const stopped = setup({ map: scanAs('stopped', 2) });
    await flush();
    stopped.c.api.resumeScan();
    await flush();
    expect(stopped.calls.find((call) => call.procedure === 'startScan')?.input).toMatchObject({
      resume: true
    });
    stopped.c.dispose();
  });
});

describe('databaseMapController — opening the Export menu is inert', () => {
  /**
   * The Export menu opens, and the highlight reads every row. No tRPC call, file dialog, write,
   * copy or modal may follow, idle or while a scan runs.
   */
  it.each([
    ['idle', MAP],
    ['while a scan runs', { ...MAP, scan: { ...MAP.scan!, status: 'running', remaining: 2 } }]
  ] as const)('opens the Export menu and reads every row with no call, %s', async (_label, map) => {
    const { c, deps, calls } = setup({ map: map as DatabaseMap });
    await flush();
    const procedures = calls.length;
    const before = mockCallsOf(deps);

    const sections = c.api.exportMenu.value;
    expect(highlightEveryRow(sections)).toBe(5);
    await flush();

    expect(calls.slice(procedures)).toEqual([]);
    expect(mockCallsOf(deps)).toEqual(before);
    c.dispose();
  });
});

describe('a PostgreSQL map', () => {
  const PG_MAP: DatabaseMap = {
    connectionId: 'conn-1',
    dbName: 'shop',
    providerId: 'postgresql',
    collections: [
      {
        name: 'sales.orders',
        group: 'sales',
        relation: { schema: 'sales', name: 'orders' },
        kind: 'table',
        status: 'done',
        fields: [{ path: 'customer_id', depth: 0, type: 'integer', optional: false }]
      },
      {
        name: '"Sales"."Customers"',
        group: 'Sales',
        relation: { schema: 'Sales', name: 'Customers' },
        kind: 'view',
        status: 'done',
        fields: [{ path: 'id', depth: 0, type: 'integer', optional: false }]
      }
    ],
    relationships: [
      {
        id: 'catalog:sales.orders:fk',
        source: {
          collection: 'sales.orders',
          path: 'customer_id',
          columns: ['customer_id', 'region']
        },
        target: { collection: '"Sales"."Customers"', path: 'id', columns: ['id', 'region'] },
        tier: 'verified',
        score: 100,
        evidence: null,
        verdict: null,
        origin: 'catalog',
        updatedAt: '2026-10-22T00:00:00.000Z'
      }
    ],
    findings: [
      {
        id: 'foreign-key-no-index:sales.orders:fk',
        kind: 'foreign-key-no-index',
        collection: 'sales.orders',
        path: 'customer_id',
        hidden: false,
        relationshipId: 'catalog:sales.orders:fk',
        target: '"Sales"."Customers"',
        columns: ['customer_id', 'region'],
        sql: 'CREATE INDEX ON "sales"."orders" ("customer_id", "region");'
      }
    ],
    scan: null,
    scannedAt: '2026-10-22T00:00:00.000Z'
  };
  const JOIN = [
    'SELECT *',
    'FROM "sales"."orders" AS s',
    'JOIN "Sales"."Customers" AS t',
    '  ON s."customer_id" = t."id"',
    '  AND s."region" = t."region"',
    'LIMIT 100'
  ].join('\n');

  it("a node opens its relation's Browse draft, which runs nothing", async () => {
    const { c, calls } = setup({ map: PG_MAP });
    await flush();
    c.api.queryCollection('"Sales"."Customers"');
    await flush();
    expect(calls.filter((call) => call.procedure === 'providerTabs.create')).toEqual([
      {
        procedure: 'providerTabs.create',
        input: {
          connectionId: 'conn-1',
          format: true,
          browse: {
            version: 1,
            providerId: 'postgresql',
            kind: 'view',
            database: 'shop',
            schema: 'Sales',
            name: 'Customers'
          }
        }
      }
    ]);
    expect(calls.some((call) => call.procedure === 'addQuery')).toBe(false);
  });

  it('a line opens and copies its SQL join on every column pair', async () => {
    const { c, calls, deps } = setup({ map: PG_MAP });
    await flush();
    c.api.openLookupInQueryTab('catalog:sales.orders:fk');
    c.api.copyLookup('catalog:sales.orders:fk');
    await flush();
    expect(calls.find((call) => call.procedure === 'providerTabs.create')?.input).toEqual({
      connectionId: 'conn-1',
      format: true,
      title: 'sales.orders + "Sales"."Customers"',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: 'sales',
        text: JOIN,
        parameters: []
      }
    });
    expect(deps.clipboard.writeText).toHaveBeenCalledWith(JOIN);
    expect(deps.toast.success).toHaveBeenCalledWith('Copied the join');
    expect(deps.editorBuffer.requestFocus).toHaveBeenCalledWith('draft-1');
  });

  it("a finding opens its SQL in a draft on the table's schema", async () => {
    const { c, calls } = setup({ map: PG_MAP });
    await flush();
    c.api.runFindingAction(PG_MAP.findings[0]!);
    await flush();
    expect(calls.find((call) => call.procedure === 'providerTabs.create')?.input).toMatchObject({
      title: 'sales.orders: index',
      request: {
        schema: 'sales',
        text: 'CREATE INDEX ON "sales"."orders" ("customer_id", "region");'
      }
    });
  });
});

describe('databaseMapController, the query code it opens', () => {
  it.each(AWKWARD_NAMES.map((name) => [JSON.stringify(name.slice(0, 30)), name]))(
    'names %s itself in a collection query and a lookup',
    async (_label, name) => {
      const rel: DatabaseMapRelationship = {
        ...REL,
        source: { collection: name, path: name },
        target: { collection: `${name}2`, path: '_id' }
      };
      const { c, calls } = setup({ map: { ...MAP, relationships: [rel] } });
      await flush();
      const codes = () =>
        calls
          .filter((call) => call.procedure === 'addQuery')
          .map((call) => (call.input as { code: string }).code);

      c.api.queryCollection(name);
      await vi.waitFor(() => expect(codes()).toHaveLength(1));
      expect(runShellCode(codes()[0] ?? '').collections).toEqual([name]);

      c.api.openLookupInQueryTab('r1');
      await vi.waitFor(() => expect(codes()).toHaveLength(2));
      const lookup = runShellCode(codes()[1] ?? '');
      expect(lookup.collections).toEqual([name]);
      const pipeline = lookup.calls[0]?.[0] as { $lookup?: Record<string, string> }[];
      expect(pipeline[1]?.$lookup).toMatchObject({
        from: `${name}2`,
        localField: name,
        foreignField: '_id'
      });
      c.dispose();
    }
  );
});
