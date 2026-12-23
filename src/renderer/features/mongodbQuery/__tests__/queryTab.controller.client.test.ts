/**
 * The QueryTab controller: `createTestController` with one plain `deps` object. There is no
 * `vi.mock`: `extractReferencedCollections` is a pure function imported from its Monaco-free
 * path, the event bus is the real `createAppEvents()`, and every UI and service seam is a fake.
 *
 * ## Query payloads are module constants
 *
 * A fresh `[]` per call changes identity, and the controller's identity-guarded effect
 * (`prevSchemasRef !== dbSchemas`) can then never be deduped, so the suite runs out of heap.
 * `getDbSchemas` is read through `createQuery`, and tests drive it with `setSchemas(...)`
 * (`dbSchemasQuery.setData`). Set payloads by reference, and make a deliberate identity change
 * an explicit second constant (`DB_SCHEMAS_B`). Treat a test OOM as a mock-identity smell, not a
 * product bug.
 */

import { createTestController } from '@kontsedal/olas-core/testing';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  getAutoSchemaAnalysisQuery,
  getSchemaSampleSizeQuery
} from '@renderer/data/queries/uiState';
import { queryTabController } from '@renderer/features/mongodbQuery/queryTab.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { QueryTab } from '@shared/types';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/**
 * `tab.get` is read through `createQuery(ctx, tabGetQuery)`, fed by `deps.trpc.tab.get.query`.
 * `injectRecord(tab)` writes the cache directly. It works synchronously because `setup()` first
 * binds the query's client with a `setIsActive(true)` dance (the module-scope
 * `tabGetQuery.setData` fans out to bound clients only), and the default fetcher never resolves,
 * so it cannot clobber the injected value.
 */
const injectRecord = (tab: QueryTab | null) => {
  tabGetQuery.setData('tab1', () => tab ?? undefined);
  // Abort the bind dance's never-resolving fetch so the entry settles: isFetching and isLoading
  // go false with data present, as the real fetch does in the app.
  tabGetQuery.cancel('tab1');
};

/**
 * Drive the auto-schema globals through the query cache, as `injectRecord` and `setSchemas` do.
 * `undefined` is the "still loading" state: leave the never-resolving fetch pending so `data`
 * stays undefined (`setData` cannot write it).
 */
const setGlobalAutoSchema = (v: boolean | undefined) => {
  if (v !== undefined) getAutoSchemaAnalysisQuery.setData(() => v);
};
const setGlobalSampleSize = (v: number | undefined) => {
  if (v !== undefined) getSchemaSampleSizeQuery.setData(() => v);
};

const TAB: QueryTab = {
  id: 'tab1',
  type: 'query',
  title: 'Test',
  connectionId: 'conn1',
  dbName: 'testdb',
  order: 0,
  active: true,
  code: 'db.collection("test").find()',
  editorMode: 'code',
  editorSplitSize: 60,
  result: { value: [{ _id: 'a' }], collectionName: 'test' }
} as unknown as QueryTab;

const TAB_BUILDER_MODE: QueryTab = { ...TAB, editorMode: 'builder' } as QueryTab;
const TAB_FULLSCREEN_RESULT = { ...TAB, resultFullscreen: 'result' } as unknown as QueryTab;

const CONNECTIONS = [
  { id: 'conn1', name: 'Test', databases: [{ name: 'testdb' }] },
  { id: 'conn2', name: 'Other', databases: [{ name: 'otherdb' }] }
] as never[];
const CONNECTIONS_AUTO_ON = [
  { id: 'conn1', name: 'Test', autoSchemaAnalysis: 'on', databases: [{ name: 'testdb' }] }
] as never[];
const CONNECTIONS_AUTO_OFF = [
  { id: 'conn1', name: 'Test', autoSchemaAnalysis: 'off', databases: [{ name: 'testdb' }] }
] as never[];
const CONNECTIONS_SAMPLE_200 = [
  { id: 'conn1', name: 'Test', schemaSampleSize: 200, databases: [{ name: 'testdb' }] }
] as never[];

/** `orders` exists but its schema is empty → a candidate for auto-generation. */
const DB_SCHEMAS = [
  { collectionName: 'orders', schema: { fields: [] } },
  { collectionName: 'users', schema: { fields: [{ path: 'name' }] } }
] as never[];
/** A second identity with different content: a second sample must differ. */
const DB_SCHEMAS_B = [{ collectionName: 'orders', schema: { fields: [] } }] as never[];

function makeDeps() {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const tipsShow = vi.fn();
  const events = createAppEvents();
  /** In-memory editor buffer, injected at the `deps` seam rather than mocked as a module. */
  const buffer = new Map<string, string>();
  const modes = new Map<string, 'code' | 'builder'>();
  const setCodeMutate = vi.fn(async (_v: unknown) => ({}));
  const executeMutate = vi.fn(async (_v: unknown) => ({ success: true }));
  const setEditorModeMutate = vi.fn(async (_v: unknown) => ({}));
  const setResultFullscreenMutate = vi.fn(async (_v: unknown) => ({}));
  const setSplitSizeMutate = vi.fn(async (_v: unknown) => ({}));
  const updateTargetMutate = vi.fn(async (_v: unknown) => ({ success: true }));
  // The reads keyed by the tab's connection, as spies that never land.
  const getDbSchemasQuery = vi.fn((_v: unknown) => new Promise<never>(() => {}));
  const getHintsQuery = vi.fn((_v: unknown) => new Promise<never>(() => {}));
  const describeChildrenQuery = vi.fn((_v: unknown) => new Promise<never>(() => {}));
  const replicaSetStatusQuery = vi.fn((_v: unknown) => new Promise<never>(() => {}));
  let analyzeRejects: string | null = null;
  const analyzeMutate = vi.fn(async (_v: unknown) => {
    if (analyzeRejects) throw new Error(analyzeRejects);
    return {};
  });
  const format = vi.fn(async (code: string) => `formatted(${code})`);
  const openRegistry = vi.fn();
  const cancelMutate = vi.fn(async (_v: unknown) => ({ success: true }));
  const clock = { now: 1_000 };

  // The `tabGetQuery` fetcher. Default: a never-resolving promise, so binding the client (the
  // `setup()` dance) never lands data that could clobber an `injectRecord`. `rejectNext` makes the
  // NEXT fetch reject, for the background-refetch-error case.
  let rejectNext: Error | null = null;
  const tabGetQueryMock = vi.fn(() => {
    if (rejectNext) {
      const e = rejectNext;
      rejectNext = null;
      return Promise.reject(e);
    }
    return new Promise<never>(() => {});
  });

  const deps = {
    commands: fakeCommands(() => deps),
    trpc: {
      tab: {
        get: { query: tabGetQueryMock },
        setCode: { mutate: setCodeMutate },
        execute: { mutate: executeMutate },
        setEditorMode: { mutate: setEditorModeMutate },
        setResultFullscreen: { mutate: setResultFullscreenMutate },
        setEditorSplitSize: { mutate: setSplitSizeMutate },
        // The builder child persists its stages once a case seeds it.
        setBuilderState: { mutate: vi.fn(async (_v: unknown) => ({ success: true })) },
        // The unavailable bar's Select connection.
        updateTarget: { mutate: updateTargetMutate }
      },
      connectionTree: {
        analyzeSchema: { mutate: analyzeMutate },
        // `getDbSchemas` has a never-resolving fetcher, like `tab.get`: tests drive the schemas
        // synchronously via `setSchemas` (`dbSchemasQuery.setData`), so nothing may land.
        getDbSchemas: { query: getDbSchemasQuery },
        getReplicaSetStatus: { query: replicaSetStatusQuery }
      },
      databaseMap: { getHints: { query: getHintsQuery } },
      // The profile read never resolves either. The controller subscribes `profilesQuery` and
      // derives `currentConnection`; tests drive it with `setConnections` (`setData`).
      providerProfiles: {
        ...fakeProfileRoutes(() => CONNECTIONS),
        list: { query: () => new Promise<never>(() => {}) }
      },
      // The stale-schema strip reads the database's descriptions. Same never-resolving fetcher;
      // `setDetails` drives it.
      providerCatalog: { describeChildren: { query: describeChildrenQuery } },
      // The strip's Cancel stops the manual runs it started.
      operations: { cancelTask: { mutate: cancelMutate } },
      // The query member owns the ResultViewer as a `ctx.child`, so constructing this controller
      // also constructs `resultViewerController`, whose `getDefaultResultView` subscription and
      // view-reset effect run at construction. These deps satisfy that child; the ResultViewer's
      // own behavior is tested in its own suite.
      uiState: {
        getDefaultResultView: { query: vi.fn(async () => null) },
        // The QueryTab controller `createQuery`s these two. Like `tab.get`, they never resolve,
        // so the `setGlobal*` helpers drive them synchronously via `setData`.
        getAutoSchemaAnalysis: { query: () => new Promise<never>(() => {}) },
        getSchemaSampleSize: { query: () => new Promise<never>(() => {}) }
      }
    },
    events,
    toast,
    tips: { show: tipsShow },
    // The ResultViewer child's `supportedViews` / `showResultHeader` read this at construction.
    features: { isVisible: () => true },
    editorBuffer: {
      getCode: (id: string) => buffer.get(id),
      setCode: (id: string, code: string) => buffer.set(id, code),
      getMode: (id: string) => modes.get(id) ?? 'code',
      setMode: (id: string, mode: 'code' | 'builder') => modes.set(id, mode),
      // The toolbar's Run words read the editor's selection: none here.
      querySelection: () => undefined,
      onQuerySelection: () => () => {}
    },
    formatter: { format },
    // The aggregation builder child reads its code panel width at construction.
    kv: { get: () => null, set: vi.fn() },
    // The strip's "Open schema".
    modals: { openRegistry, close: vi.fn(), closeAll: vi.fn() },
    now: () => clock.now,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  } as unknown as Record<string, unknown>;

  return {
    deps,
    toast,
    tipsShow,
    events,
    buffer,
    modes,
    setCodeMutate,
    executeMutate,
    setEditorModeMutate,
    setResultFullscreenMutate,
    setSplitSizeMutate,
    updateTargetMutate,
    getDbSchemasQuery,
    getHintsQuery,
    describeChildrenQuery,
    replicaSetStatusQuery,
    analyzeMutate,
    format,
    clock,
    openRegistry,
    cancelMutate,
    failAnalyze: (message: string | null) => {
      analyzeRejects = message;
    },
    failNextFetch: (err: Error) => {
      rejectNext = err;
    }
  };
}

/**
 * Errors the controller's root sink saw, newest last. Reset by each {@link setup}.
 *
 * Without an `onError`, olas falls back to its own console dump, so a case that makes a
 * background refetch reject would print an `[olas] { kind: 'cache', … }` block and a stack on a
 * green run. The app wires this same hook to `logger.error` (`root.ts`).
 */
let rootErrors: unknown[] = [];

function setup() {
  const h = makeDeps();
  rootErrors = [];
  const c = createTestController(queryTabController, {
    deps: h.deps as never,
    // `initialActive` is required: both roots always pass a boolean. `false` is what a non-active
    // tab is built with.
    props: { tabId: 'tab1', initialActive: false },
    onError: (err) => {
      rootErrors.push(err);
    }
  });
  // Bind the `tabGetQuery` client so `injectRecord` (module-scope `setData`) reaches it, and
  // latch `hasBeenActive`. Then drop back to inactive, so tests that need `isActive: false` (the
  // tip and auto-schema gates) start there. `hasBeenActive` never un-sets, so the subscription
  // stays bound. No record has landed yet, so no effect fires during the dance.
  c.api.setIsActive(true);
  c.api.setIsActive(false);
  return { c, ...h };
}

/** Construct + inject the standard loaded state (record, connections, uiState, active). */
function setupLoaded() {
  const s = setup();
  injectRecord(TAB);
  setConnections(CONNECTIONS);
  setGlobalAutoSchema(true);
  setGlobalSampleSize(50);
  s.c.api.setIsActive(true);
  return s;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/**
 * Drive `getDbSchemas` synchronously. `setData` fans out to the bound client (the same dance
 * `injectRecord` relies on) for the `TAB` key, so a subscribed and enabled controller sees it
 * at once. Keyed to `TAB`'s connection and database, which every test loads.
 */
const setSchemas = (schemas: unknown[]) =>
  dbSchemasQuery.setData('conn1', 'testdb', () => schemas as never);

/**
 * The same dance for `profilesQuery`. The controller derives `currentConnection` (the
 * auto-schema, sample-size and autoRun overrides) from it.
 */
const setConnections = (connections: unknown[]) =>
  profilesQuery.setData(() => connections as never);

/** The database's descriptions: each collection's size, which the strip counts from. */
const setDetails = (stats: { documentCount: number; calculatedAt: string }) =>
  catalogDescriptionsQuery.setData(
    'conn1',
    'testdb',
    () =>
      ({
        listing: { state: 'complete', listedAt: 0 },
        items: [
          {
            locator: {
              providerId: 'mongodb',
              version: 1,
              kind: 'collection',
              database: 'testdb',
              collection: 'orders'
            },
            kind: 'collection',
            collectionType: 'collection',
            listing: { state: 'complete', listedAt: 0 },
            indexes: [],
            validation: null,
            stats,
            hasSchema: true,
            schema: { fieldCount: 1, sampleSize: 5, analyzedAt: '' }
          }
        ]
      }) as never
  );

describe('queryTabController', () => {
  // The auto-analysis writer invalidates `getDbSchemas` by key. Spied so it never triggers the
  // never-resolving refetch, and so the writer test can assert the key.
  let invalidateSchemas: MockInstance;
  let invalidateTree: MockInstance;
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateSchemas = vi.spyOn(dbSchemasQuery, 'invalidate').mockResolvedValue(undefined);
    // The database's descriptions carry the sidebar's schema row. Spied for the same reason.
    invalidateTree = vi.spyOn(catalogDescriptionsQuery, 'invalidate').mockResolvedValue(undefined);
  });
  afterEach(() => {
    invalidateSchemas.mockRestore();
    invalidateTree.mockRestore();
    vi.useRealTimers();
  });

  it('auto-run on open is off while the profiles load, then on unless the connection turned it off', () => {
    const { c } = setup();
    injectRecord(TAB);
    expect(c.api.autoRunOnOpen.value).toBe(false);
    setConnections(CONNECTIONS);
    expect(c.api.autoRunOnOpen.value).toBe(true);
    setConnections([
      { id: 'conn1', name: 'Test', autoRunOnOpen: false, databases: [{ name: 'testdb' }] }
    ] as never[]);
    expect(c.api.autoRunOnOpen.value).toBe(false);
    c.dispose();
  });

  describe('a tab whose profile is gone', () => {
    it('is not unavailable while the profiles load, so no bar flashes on open', () => {
      const { c } = setup();
      injectRecord(TAB);
      expect(c.api.connectionUnavailable.value).toBe(false);
      c.dispose();
    });

    it('is unavailable once the loaded list lacks its profile; Run and Explain go off', () => {
      const { c } = setupLoaded();
      expect(c.api.connectionUnavailable.value).toBe(false);
      expect(c.api.queryToolbar.isExecuteDisabled.value).toBe(false);

      setConnections([CONNECTIONS[1]]);

      expect(c.api.connectionUnavailable.value).toBe(true);
      expect(c.api.queryToolbar.isExecuteDisabled.value).toBe(true);
      expect(c.api.queryToolbar.isExplainDisabled.value).toBe(true);
      // The tab keeps its code; the bar offers the connections there are.
      expect(c.api.code.value).toBe(TAB.code);
      expect(c.api.connectionOptions.value.map((o) => o.value)).toEqual(['conn2']);
      c.dispose();
    });

    it('a draft with no connection is unavailable and asks for one', () => {
      const { c } = setupLoaded();
      expect(c.api.noConnection.value).toBe(false);

      injectRecord({ ...TAB, connectionId: '' });

      expect(c.api.noConnection.value).toBe(true);
      expect(c.api.connectionUnavailable.value).toBe(true);
      expect(c.api.queryToolbar.isExecuteDisabled.value).toBe(true);
      expect(c.api.connectionOptions.value.length).toBeGreaterThan(0);
      c.dispose();
    });

    it('reads no schema and no map hints for a profile that is gone', () => {
      const { c } = setup();
      injectRecord(TAB);
      setConnections([CONNECTIONS[1]]);
      setSchemas([{ name: 'orders' }]);
      expect(c.api.dbSchemas.value).toEqual([]);
      c.dispose();
    });

    it('sends no read keyed by a profile that is gone, and reads them for one that is there', async () => {
      const gone = setup();
      setConnections([CONNECTIONS[1]]);
      injectRecord(TAB);
      gone.c.api.setIsActive(true);
      await flush();
      expect(gone.getDbSchemasQuery).not.toHaveBeenCalled();
      expect(gone.getHintsQuery).not.toHaveBeenCalled();
      expect(gone.describeChildrenQuery).not.toHaveBeenCalled();
      expect(gone.replicaSetStatusQuery).not.toHaveBeenCalled();
      gone.c.dispose();

      // The control: the same tab on a profile that is there reads all four.
      const there = setup();
      setConnections(CONNECTIONS);
      injectRecord(TAB);
      there.c.api.setIsActive(true);
      await flush();
      expect(there.getDbSchemasQuery).toHaveBeenCalled();
      expect(there.getHintsQuery).toHaveBeenCalled();
      expect(there.describeChildrenQuery).toHaveBeenCalled();
      expect(there.replicaSetStatusQuery).toHaveBeenCalled();
      there.c.dispose();
    });

    it('copies the text in the editor, not the stored code', async () => {
      const s = setupLoaded();
      const writeText = vi.fn(async (_text: string) => {});
      (s.deps as Record<string, unknown>)['clipboard'] = { writeText };
      s.buffer.set('tab1', 'db.typed.find()');

      await s.c.api.copyQuery();

      expect(writeText).toHaveBeenCalledWith('db.typed.find()');
      s.c.dispose();
    });

    it('copies the query, and says so', async () => {
      const s = setupLoaded();
      const writeText = vi.fn(async (_text: string) => {});
      (s.deps as Record<string, unknown>)['clipboard'] = { writeText };
      setConnections([]);

      await s.c.api.copyQuery();

      expect(writeText).toHaveBeenCalledWith(TAB.code);
      expect(s.toast.success).toHaveBeenCalledWith('Query copied to clipboard');
      writeText.mockRejectedValueOnce(new Error('denied'));
      await s.c.api.copyQuery();
      expect(s.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
      s.c.dispose();
    });

    it('points the tab at the connection chosen in the bar', async () => {
      const s = setupLoaded();
      setConnections([CONNECTIONS[1]]);

      s.c.api.selectConnection('conn2');
      await flush();

      // The database goes: the new connection's listing holds no `testdb`.
      expect(s.updateTargetMutate.mock.calls[0]?.[0]).toEqual({
        id: 'tab1',
        connectionId: 'conn2',
        dbName: ''
      });
      s.c.dispose();
    });
  });

  it('initializes loading with no record, then reflects the olas tab.get data', () => {
    const { c } = setup();
    // The subscription is bound (setup's dance) and its first fetch is in flight (the
    // never-resolving default), so isLoading is true and there is no record yet.
    expect(c.api.isLoading.value).toBe(true);
    expect(c.api.isError.value).toBe(true); // no record yet; the view shows the loader first
    expect(c.api.queryTab.value).toBeNull();
    expect(c.api.code.value).toBe('');

    injectRecord(TAB); // the fetch lands (setData → status success)
    expect(c.api.isLoading.value).toBe(false);
    expect(c.api.isError.value).toBe(false);
    expect(c.api.queryTab.value).toBe(TAB);
    expect(c.api.code.value).toBe('db.collection("test").find()');
    expect(c.api.savedSplitSize.value).toBe(60);
    c.dispose();
  });

  it('reports isError when the query errors even with a cached record (background refetch failure)', async () => {
    const { c, failNextFetch } = setupLoaded();
    expect(c.api.isError.value).toBe(false);
    // A background refetch rejects; olas keeps the cached data and sets `error` — so
    // `isErrorRaw` (error !== undefined) moves alone while the record stays put.
    failNextFetch(new Error('refetch failed'));
    tabGetQuery.invalidate('tab1');
    await flush();
    expect(c.api.isError.value).toBe(true);
    expect(c.api.queryTab.value).toBe(TAB); // the cached record is retained
    // Retaining the record must not mean swallowing the failure — it still reaches the sink.
    expect((rootErrors.at(-1) as Error | undefined)?.message).toBe('refetch failed');
    c.dispose();
  });

  it('seeds editorMode from the editor buffer at construction', () => {
    const h = makeDeps();
    h.modes.set('tab1', 'builder');
    const c = createTestController(queryTabController, {
      deps: h.deps as never,
      props: { tabId: 'tab1', initialActive: false }
    });
    expect(c.api.editorMode.value).toBe('builder');
    c.dispose();
  });

  // `resultTabData` is handed down to the ResultViewer `ctx.child` as its `tab` signal. Reading
  // `c.resultViewer.tab` proves the projection reaches the child reactively (empty stand-in
  // before load, real record after).
  it('hands the ResultViewer child the projected tab (empty stand-in, then the record)', () => {
    const { c } = setup();
    expect(c.api.resultViewer.tab.value).toMatchObject({
      id: 'tab1',
      type: 'query',
      title: '',
      connectionId: '',
      code: '',
      result: undefined
    });
    injectRecord(TAB);
    expect(c.api.resultViewer.tab.value).toMatchObject({
      id: 'tab1',
      type: 'query',
      title: 'Test',
      connectionId: 'conn1',
      dbName: 'testdb',
      code: 'db.collection("test").find()',
      result: { value: [{ _id: 'a' }], collectionName: 'test' }
    });
    c.dispose();
  });

  describe('code-sync effect', () => {
    it('seeds the editor buffer when the fetched code arrives, without emitting', () => {
      const { c, buffer, events } = setup();
      const synced: unknown[] = [];
      events.editorCodeSync.on((p) => synced.push(p));
      injectRecord(TAB);
      expect(buffer.get('tab1')).toBe('db.collection("test").find()');
      expect(synced).toEqual([]); // buffer was unseeded (undefined) — no divergence emit
      c.dispose();
    });

    it('emits editorCodeSync when the fetched code diverges from the live buffer', () => {
      const { c, buffer, events } = setup();
      buffer.set('tab1', 'db.collection("stale").find()');
      const synced: unknown[] = [];
      events.editorCodeSync.on((p) => synced.push(p));
      injectRecord(TAB);
      expect(buffer.get('tab1')).toBe('db.collection("test").find()');
      expect(synced).toEqual([{ tabId: 'tab1', code: 'db.collection("test").find()' }]);
      c.dispose();
    });

    it('does nothing for an empty fetched code', () => {
      const { c, buffer } = setup();
      buffer.set('tab1', 'live');
      injectRecord({ ...TAB, code: '' } as QueryTab);
      expect(buffer.get('tab1')).toBe('live'); // not overwritten with ''
      c.dispose();
    });
  });

  describe('editorMode seed latch', () => {
    it('applies the persisted mode once, stores it, and emits editorModeSwitch', () => {
      const { c, modes, events } = setup();
      const emitted: unknown[] = [];
      events.editorModeSwitch.on((p) => emitted.push(p));
      injectRecord(TAB_BUILDER_MODE);
      expect(c.api.editorMode.value).toBe('builder');
      expect(modes.get('tab1')).toBe('builder');
      expect(emitted).toContainEqual({ tabId: 'tab1', mode: 'builder' });
      c.dispose();
    });

    it('is a one-shot: a later record with a different mode does not re-seed', () => {
      const { c } = setup();
      injectRecord(TAB_BUILDER_MODE);
      expect(c.api.editorMode.value).toBe('builder');
      // The user flipped locally; a stale-server record must not clobber it (the latch).
      injectRecord(TAB); // editorMode: 'code' — latch already consumed
      expect(c.api.editorMode.value).toBe('builder');
      c.dispose();
    });
  });

  it('onEditorModeChange flips the mode, persists to buffer and server', async () => {
    const { c, modes, setEditorModeMutate } = setupLoaded();
    c.api.onEditorModeChange('builder');
    await flush();
    expect(c.api.editorMode.value).toBe('builder');
    expect(modes.get('tab1')).toBe('builder');
    expect(setEditorModeMutate).toHaveBeenCalledWith(
      { id: 'tab1', editorMode: 'builder' },
      expect.anything()
    );
    c.dispose();
  });

  describe('editorModeSwitch listener', () => {
    it('switches the editor when another feature emits for this tab', () => {
      const { c, events } = setupLoaded();
      expect(c.api.editorMode.value).toBe('code');
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
      expect(c.api.editorMode.value).toBe('builder');
      c.dispose();
    });

    it('ignores an emit for a different tab', () => {
      const { c, events } = setupLoaded();
      events.editorModeSwitch.emit({ tabId: 'other-tab', mode: 'builder' });
      expect(c.api.editorMode.value).toBe('code');
      c.dispose();
    });
  });

  it('onCodeChange writes the buffer, persists through the save lane, and detects collections', async () => {
    const { c, buffer, setCodeMutate } = setupLoaded();
    setSchemas(DB_SCHEMAS);
    setGlobalAutoSchema(false); // keep detection observable via the banner, not analysis
    c.api.onCodeChange('db.collection("orders").find()');
    await flush();
    expect(buffer.get('tab1')).toBe('db.collection("orders").find()');
    // Through the window's save lane, with the revision the text was based on.
    expect(setCodeMutate).toHaveBeenCalledWith({
      id: 'tab1',
      code: 'db.collection("orders").find()',
      expectedRevision: 0
    });
    // Real `extractReferencedCollections` found `orders`; its schema is empty → banner.
    expect(c.api.schemaBanner.value.missing).toEqual(['orders']);
    expect(c.api.schemaBanner.value.show).toBe(true);
    c.dispose();
  });

  it('toasts a failed code save once per episode, with the reason under it', async () => {
    const { c, toast, setCodeMutate } = setupLoaded();
    setCodeMutate.mockRejectedValue(new Error('disk full'));
    c.api.onCodeChange('db.x.find()');
    await flush();
    expect(toast.error).toHaveBeenCalledWith('Could not save the query', { detail: 'disk full' });
    // A second failure with the same reason is the same episode: no second toast.
    c.api.onCodeChange('db.x.find({})');
    await flush();
    expect(toast.error).toHaveBeenCalledTimes(1);
    // A save that works ends the episode, and the next failure toasts again.
    setCodeMutate.mockResolvedValueOnce({ status: 'saved', revision: 1 });
    c.api.onCodeChange('db.x.find({ a: 1 })');
    await flush();
    c.api.onCodeChange('db.x.find({ a: 2 })');
    await flush();
    expect(toast.error).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it('says nothing of a failed code save while the builder is open: the builder says it', async () => {
    const { c, toast, setCodeMutate } = setupLoaded();
    c.api.onEditorModeChange('builder');
    setCodeMutate.mockRejectedValue(new Error('disk full'));
    c.api.onCodeChange('db.x.aggregate([])');
    await flush();
    expect(toast.error).not.toHaveBeenCalledWith('Could not save the query', expect.anything());
    c.dispose();
  });

  it('a record with a newer revision and no local edit moves the base the next save sends', async () => {
    const { c, setCodeMutate } = setupLoaded();
    injectRecord({ ...TAB, codeRevision: 7 } as never);
    await flush();
    c.api.onCodeChange('db.x.find()');
    await flush();
    expect(setCodeMutate).toHaveBeenLastCalledWith({
      id: 'tab1',
      code: 'db.x.find()',
      expectedRevision: 7
    });
    c.dispose();
  });

  it('a record that arrives while the lane holds unsaved text does not replace the editor', async () => {
    const { c, buffer, setCodeMutate } = setupLoaded();
    let land: (value: unknown) => void = () => {};
    setCodeMutate.mockImplementationOnce(
      () => new Promise((resolve) => (land = resolve as (value: unknown) => void))
    );
    c.api.onCodeChange('db.typed.find()');
    // A refresh lands the stored record, still the old text, while the save is on the wire.
    injectRecord({ ...TAB, code: 'db.old.find()', codeRevision: 0 } as never);
    await flush();
    expect(buffer.get('tab1')).toBe('db.typed.find()');
    // flushCode waits for the save on the wire.
    let flushed = false;
    const flushing = c.api.flushCode().then(() => {
      flushed = true;
    });
    await flush();
    expect(flushed).toBe(false);
    land({ status: 'saved', revision: 1 });
    await flushing;
    // A late answer older than the lane's last save does not replace it either.
    injectRecord({ ...TAB, code: 'db.older.find()', codeRevision: 0 } as never);
    await flush();
    expect(buffer.get('tab1')).toBe('db.typed.find()');
    c.dispose();
  });

  it("an assistant's write lands with its revision; the editor's echo is not saved, and the next edit saves over it", async () => {
    const { c, buffer, events, setCodeMutate } = setupLoaded();
    const synced: unknown[] = [];
    events.editorCodeSync.on((p) => synced.push(p));
    injectRecord({ ...TAB, code: 'db.assistant.find()', codeRevision: 3 } as never);
    await flush();
    expect([buffer.get('tab1'), synced]).toEqual([
      'db.assistant.find()',
      [{ tabId: 'tab1', code: 'db.assistant.find()' }]
    ]);
    // The editor answers the sync with the same text.
    c.api.onCodeChange('db.assistant.find()');
    await flush();
    expect(setCodeMutate).not.toHaveBeenCalled();
    c.api.onCodeChange('db.assistant.find().limit(1)');
    await c.api.flushCode();
    expect(setCodeMutate).toHaveBeenLastCalledWith({
      id: 'tab1',
      code: 'db.assistant.find().limit(1)',
      expectedRevision: 3
    });
    c.dispose();
  });

  it('a conflict shows the stored text; "Use theirs" loads it into the editor and ends the conflict', async () => {
    const { c, buffer, events, setCodeMutate } = setupLoaded();
    setCodeMutate.mockResolvedValueOnce({
      status: 'conflict',
      revision: 4,
      code: 'db.theirs.find()'
    });
    c.api.onCodeChange('db.mine.find()');
    await flush();
    expect(c.api.codeConflict.value).toEqual({ revision: 4, code: 'db.theirs.find()' });

    const synced: unknown[] = [];
    events.editorCodeSync.on((p) => synced.push(p));
    c.api.keepTheirCode();
    expect(buffer.get('tab1')).toBe('db.theirs.find()');
    expect(synced).toEqual([{ tabId: 'tab1', code: 'db.theirs.find()' }]);
    expect(c.api.codeConflict.value).toBeNull();
    c.dispose();
  });

  it('"Use mine" saves the text in the editor over the stored revision', async () => {
    const { c, setCodeMutate } = setupLoaded();
    setCodeMutate.mockResolvedValueOnce({
      status: 'conflict',
      revision: 4,
      code: 'db.theirs.find()'
    });
    c.api.onCodeChange('db.mine.find()');
    await flush();
    setCodeMutate.mockResolvedValueOnce({ status: 'saved', revision: 5 });
    c.api.keepMyCode();
    await c.api.flushCode();
    expect(setCodeMutate).toHaveBeenLastCalledWith({
      id: 'tab1',
      code: 'db.mine.find()',
      expectedRevision: 4
    });
    expect(c.api.codeConflict.value).toBeNull();
    c.dispose();
  });

  it('onCollectionsDetected dedupes on content — same names keep the signal identity', () => {
    const { c } = setupLoaded();
    setSchemas(DB_SCHEMAS);
    setGlobalAutoSchema(false);
    c.api.onCollectionsDetected(['orders']);
    const banner1 = c.api.schemaBanner.value;
    c.api.onCollectionsDetected(['orders']); // same content, fresh array
    expect(c.api.schemaBanner.value).toBe(banner1); // no downstream recompute
    c.dispose();
  });

  describe('result fullscreen', () => {
    it('syncs the server value once per key, and persists local changes', async () => {
      const { c, setResultFullscreenMutate } = setup();
      expect(c.api.resultFullscreen.value).toBeNull();
      injectRecord(TAB_FULLSCREEN_RESULT);
      expect(c.api.resultFullscreen.value).toBe('result'); // server → local sync

      c.api.onResultFullscreenChange('tab');
      await flush();
      expect(c.api.resultFullscreen.value).toBe('tab');
      expect(setResultFullscreenMutate).toHaveBeenCalledWith(
        { id: 'tab1', resultFullscreen: 'tab' },
        expect.anything()
      );
      c.dispose();
    });

    it("per-key latch: a record refetch echoing the OLD server value does not clobber the user's local change", () => {
      const { c } = setup();
      injectRecord(TAB_FULLSCREEN_RESULT); // key tab1:result consumed
      c.api.onResultFullscreenChange(null); // user exits fullscreen locally
      expect(c.api.resultFullscreen.value).toBeNull();
      // A background refetch pushes a NEW record identity with the SAME stale server value.
      injectRecord({ ...TAB, resultFullscreen: 'result' } as unknown as QueryTab);
      expect(c.api.resultFullscreen.value).toBeNull(); // same key → no re-sync
      // The server echo finally changes → new key → re-sync.
      injectRecord(TAB); // resultFullscreen undefined → null
      expect(c.api.resultFullscreen.value).toBeNull();
      injectRecord(TAB_FULLSCREEN_RESULT); // 'result' again — key changed null→result
      expect(c.api.resultFullscreen.value).toBe('result');
      c.dispose();
    });
  });

  describe('onLayoutChange split-size persistence', () => {
    it('debounces 500ms from the LAST change and saves the last rounded size once', async () => {
      // The re-arm (clearTimeout on every call) is the gate here, and the observable is TIMING,
      // not count. Without it the first timer still fires 500ms after the FIRST change, and the
      // shared pending-value null-check collapses the double fire into one call, so a count
      // assertion alone would stay green.
      vi.useFakeTimers();
      const { c, setSplitSizeMutate } = setupLoaded();
      c.api.onLayoutChange({ 'editor-panel': 55.4, 'result-panel': 44.6 });
      await vi.advanceTimersByTimeAsync(400); // t=400
      c.api.onLayoutChange({ 'editor-panel': 62.7, 'result-panel': 37.3 }); // re-arms to t=900
      await vi.advanceTimersByTimeAsync(400); // t=800 — an un-re-armed timer fired at t=500
      expect(setSplitSizeMutate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(100); // t=900 — 500ms after the LAST change
      expect(setSplitSizeMutate).toHaveBeenCalledTimes(1);
      expect(setSplitSizeMutate).toHaveBeenCalledWith(
        { id: 'tab1', editorSplitSize: 63 },
        expect.anything()
      );
      c.dispose();
    });

    it('ignores a layout without the editor panel', async () => {
      vi.useFakeTimers();
      const { c, setSplitSizeMutate } = setupLoaded();
      c.api.onLayoutChange({ 'result-panel': 100 });
      await vi.advanceTimersByTimeAsync(500);
      expect(setSplitSizeMutate).not.toHaveBeenCalled();
      c.dispose();
    });

    it('FLUSHES a pending save on dispose via the direct procedure', () => {
      // Leaving the timer alone on unmount lets the mutate fire ~500ms later, so the save LANDS.
      // An olas mutation.run() after dispose rejects, so the flush goes through the procedure
      // directly. Cancelling on dispose would silently lose the save.
      vi.useFakeTimers();
      const { c, setSplitSizeMutate } = setupLoaded();
      c.api.onLayoutChange({ 'editor-panel': 70.2 });
      c.dispose();
      expect(setSplitSizeMutate).toHaveBeenCalledTimes(1);
      expect(setSplitSizeMutate).toHaveBeenCalledWith({ id: 'tab1', editorSplitSize: 70 });
    });
  });

  /**
   * Builder → code goes through the toolbar's `editorModeSwitch` emit, and this controller's
   * listener runs `switchToCode`: flush the builder, format, then flip.
   */
  describe('the builder → code switch', () => {
    it('formats the live buffer, persists it, and flips to code mode', async () => {
      const { c, buffer, events, setCodeMutate, format } = setupLoaded();
      c.api.onEditorModeChange('builder');
      buffer.set('tab1', 'db.orders.aggregate([])');

      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'code' });
      await flush();
      expect(format).toHaveBeenCalledWith('db.orders.aggregate([])');
      expect(buffer.get('tab1')).toBe('formatted(db.orders.aggregate([]))');
      expect(setCodeMutate).toHaveBeenCalledWith({
        id: 'tab1',
        code: 'formatted(db.orders.aggregate([]))',
        expectedRevision: 0
      });
      expect(c.api.editorMode.value).toBe('code');
      c.dispose();
    });

    it('keeps the raw code when formatting fails', async () => {
      const { c, buffer, events, format, setCodeMutate } = setupLoaded();
      c.api.onEditorModeChange('builder');
      buffer.set('tab1', 'db.broken(');
      format.mockRejectedValueOnce(new Error('parse error'));
      setCodeMutate.mockClear();
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'code' });
      await flush();
      expect(buffer.get('tab1')).toBe('db.broken('); // untouched
      expect(setCodeMutate).not.toHaveBeenCalled(); // no onCodeChange on the failure path
      expect(c.api.editorMode.value).toBe('code'); // the flip still happens
      c.dispose();
    });

    it('writes tab.setEditorMode once per switch', async () => {
      const { c, events, setEditorModeMutate } = setupLoaded();
      c.api.onEditorModeChange('builder');
      setEditorModeMutate.mockClear();
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'code' });
      await flush();
      const editorModeCalls = setEditorModeMutate.mock.calls.filter(
        (call) => (call[0] as { editorMode: string }).editorMode === 'code'
      );
      expect(editorModeCalls).toHaveLength(1);
      expect(c.api.editorMode.value).toBe('code');
      c.dispose();
    });

    /**
     * The builder stays editable while the formatter runs, so the switch must write the
     * formatted NEWER code. Otherwise the edit reaches the buffer only through the dispose
     * flush, after the code editor could already be showing the formatted code without it.
     */
    it('formats the newer code when a builder edit lands while the formatter runs', async () => {
      const { c, buffer, events, format, setCodeMutate } = setupLoaded();
      c.api.onEditorModeChange('builder');
      await flush();
      const builder = c.api.aggregationBuilder.peek()!;
      builder.setOnChange(c.api.onCodeChange);
      builder.setInitialBuilderStages([
        { id: 's1', operator: '$match', body: '{ a: 1 }', enabled: true, collapsed: false }
      ]);
      builder.setInitialBuilderCollectionName('orders');
      await builder.seed();
      builder.onAddStage('$limit'); // held by the 300ms sync; the switch flushes it

      let release: (code: string) => void = () => {};
      format.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'code' });
      const older = buffer.get('tab1')!;
      expect(older).toContain('$limit');

      builder.onAddStage('$sort'); // the edit made while the formatter runs
      release(`formatted(${older})`);
      await flush();

      const newer = builder.generatedCode.peek();
      expect(newer).toContain('$sort');
      expect(format).toHaveBeenLastCalledWith(newer);
      expect(buffer.get('tab1')).toBe(`formatted(${newer})`);
      // The older formatted code never reached the tab.
      expect(setCodeMutate).not.toHaveBeenCalledWith(
        { id: 'tab1', code: `formatted(${older})` },
        expect.anything()
      );
      expect(c.api.editorMode.value).toBe('code');
      c.dispose();
    });

    it('keeps the newest code unformatted when edits keep moving it under the formatter', async () => {
      const { c, buffer, events, format, setCodeMutate } = setupLoaded();
      c.api.onEditorModeChange('builder');
      buffer.set('tab1', 'v0');
      let n = 0;
      // Each format sees the buffer move under it, as a builder edit would.
      format.mockImplementation(async (code: string) => {
        c.api.onCodeChange(`v${++n}`);
        return `formatted(${code})`;
      });
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'code' });
      await flush();
      expect(format).toHaveBeenCalledTimes(3);
      expect(buffer.get('tab1')).toBe('v3');
      expect(
        setCodeMutate.mock.calls.some(([v]) =>
          String((v as { code: string }).code).startsWith('formatted')
        )
      ).toBe(false);
      expect(c.api.editorMode.value).toBe('code');
      c.dispose();
    });

    it('stays in the builder when the user switches back while the formatter runs', async () => {
      const { c, buffer, events, format } = setupLoaded();
      c.api.onEditorModeChange('builder');
      buffer.set('tab1', 'db.orders.aggregate([])');
      let release: (code: string) => void = () => {};
      format.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));

      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'code' });
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
      release('formatted');
      await flush();
      expect(c.api.editorMode.value).toBe('builder');
      c.dispose();
    });
  });

  describe('autoRun', () => {
    it('executes the tab with a generated operationId', async () => {
      const { c, executeMutate } = setupLoaded();
      c.api.autoRun();
      await flush();
      expect(executeMutate).toHaveBeenCalledTimes(1);
      const vars = executeMutate.mock.calls[0]![0] as { id: string; operationId: string };
      expect(vars.id).toBe('tab1');
      expect(vars.operationId).toMatch(/[0-9a-f-]{36}/);
      // The sidecar runs it as an auto-run: every target protected, no network.
      expect(vars).toMatchObject({ origin: 'autoRun' });
      c.dispose();
    });

    it('toasts the message, with the error as its detail, when the execute fails', async () => {
      const { c, toast, executeMutate } = setupLoaded();
      executeMutate.mockRejectedValueOnce(new Error('connection lost'));
      c.api.autoRun();
      await flush();
      expect(toast.error).toHaveBeenCalledWith('Failed to execute query', {
        detail: 'connection lost'
      });
      c.dispose();
    });
  });

  describe('auto schema analysis', () => {
    it('analyzes a detected schemaless collection in the background and invalidates both caches', async () => {
      const { c, analyzeMutate } = setupLoaded();
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders', 'users']); // users has fields → not analyzed
      await flush();
      expect(analyzeMutate).toHaveBeenCalledTimes(1);
      expect(analyzeMutate).toHaveBeenCalledWith(
        {
          connectionId: 'conn1',
          dbName: 'testdb',
          collectionName: 'orders',
          sampleSize: 50,
          origin: 'editor',
          background: true
        },
        expect.anything()
      );
      expect(invalidateSchemas).toHaveBeenCalledWith('conn1', 'testdb');
      expect(invalidateTree).toHaveBeenCalledTimes(1);
      expect(invalidateTree).toHaveBeenCalledWith('conn1', 'testdb');
      c.dispose();
    });

    it('dedupes per connection:db:collection — re-running the effect does not re-analyze', async () => {
      const { c, analyzeMutate } = setupLoaded();
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(analyzeMutate).toHaveBeenCalledTimes(1);
      c.api.setIsActive(false);
      c.api.setIsActive(true); // effect re-runs; the key is already in the dedupe set
      await flush();
      expect(analyzeMutate).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it('trap 2: a NEW dbSchemas identity clears the dedupe set and the empty list', async () => {
      const { c, analyzeMutate, failAnalyze } = setupLoaded();
      failAnalyze('No documents found in collection');
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(analyzeMutate).toHaveBeenCalledTimes(1);
      expect(c.api.schemaBanner.value.empty).toEqual(['orders']);

      failAnalyze(null);
      setSchemas(DB_SCHEMAS_B);
      await flush();
      expect(analyzeMutate).toHaveBeenCalledTimes(2);
      expect(c.api.schemaBanner.value.empty).toEqual([]);
      c.dispose();
    });

    it('does not run while the setting is loading, off, or the tab is inactive', async () => {
      const { c, analyzeMutate } = setup();
      injectRecord(TAB);
      setConnections(CONNECTIONS);
      setGlobalSampleSize(50);
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders']);
      c.api.setIsActive(true);
      await flush();
      expect(analyzeMutate).not.toHaveBeenCalled();
      setGlobalAutoSchema(false);
      await flush();
      expect(analyzeMutate).not.toHaveBeenCalled();
      c.api.setIsActive(false);
      setGlobalAutoSchema(true);
      await flush();
      expect(analyzeMutate).not.toHaveBeenCalled();
      c.dispose();
    });

    it('honors the per-connection override in both directions, and the sample-size override', async () => {
      const a = setupLoaded();
      setGlobalAutoSchema(false);
      setConnections(CONNECTIONS_AUTO_ON);
      setSchemas(DB_SCHEMAS);
      a.c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(a.analyzeMutate).toHaveBeenCalledTimes(1);
      a.c.dispose();

      const b = setupLoaded();
      setConnections(CONNECTIONS_AUTO_OFF);
      setSchemas(DB_SCHEMAS);
      b.c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(b.analyzeMutate).not.toHaveBeenCalled();
      b.c.dispose();

      const d = setupLoaded();
      setConnections(CONNECTIONS_SAMPLE_200);
      setSchemas(DB_SCHEMAS);
      d.c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(d.analyzeMutate).toHaveBeenCalledWith(
        expect.objectContaining({ sampleSize: 200 }),
        expect.anything()
      );
      d.c.dispose();
    });

    it('error branches: an empty collection is silent; a manual failure toasts verbatim', async () => {
      const { c, toast, failAnalyze } = setupLoaded();
      setSchemas(DB_SCHEMAS);

      failAnalyze('No documents found in collection');
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(toast.error).not.toHaveBeenCalled();
      expect(c.api.schemaBanner.value.empty).toEqual(['orders']);

      failAnalyze('cursor timeout');
      setGlobalAutoSchema(false); // manual path only, and before the reset starts a background run
      setSchemas(DB_SCHEMAS_B); // reset the dedupe + empty set
      c.api.schemaBanner.value.onAnalyze(c.api.schemaBanner.value.missing);
      await flush();
      expect(toast.error).toHaveBeenCalledWith('Schema analysis failed for "orders"', {
        detail: 'cursor timeout'
      });
      c.dispose();
    });

    /**
     * The toast gate is the operation id: it separates a run the user asked for from a background
     * one. A sample-size threshold would toast every background failure with Settings at 500.
     */
    it('keeps a background failure off the toasts at any sample size, and shows it on the strip', async () => {
      const { c, toast, failAnalyze } = setupLoaded();
      setGlobalSampleSize(500);
      failAnalyze('cursor timeout');
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(toast.error).not.toHaveBeenCalled();
      expect(c.api.schemaBanner.value.missing).toEqual(['orders']);
      expect(c.api.schemaBanner.value.failures).toEqual({ orders: 'cursor timeout' });
      c.dispose();
    });

    it('says nothing when the sidecar skips a background run it is backing off', async () => {
      const { c, toast, failAnalyze } = setupLoaded();
      failAnalyze('Schema analysis skipped after a recent failure');
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(toast.error).not.toHaveBeenCalled();
      expect(c.api.schemaBanner.value.failures).toEqual({});
      c.dispose();
    });

    it('says nothing when the tab is closed while the analysis is running', async () => {
      const d = setupLoaded();
      setSchemas(DB_SCHEMAS);
      setGlobalAutoSchema(false);
      d.failAnalyze('Mutation disposed');
      d.c.api.onCollectionsDetected(['orders']);

      d.c.api.schemaBanner.value.onAnalyze(['orders']);
      expect(d.analyzeMutate).toHaveBeenCalledWith(
        expect.objectContaining({ sampleSize: 100 }),
        expect.anything()
      );

      d.c.dispose();
      await flush();

      expect(d.toast.error).not.toHaveBeenCalled();
    });

    it('tracks a manual run as a footer operation, and the background one untracked', async () => {
      const { c, analyzeMutate } = setupLoaded();
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(analyzeMutate.mock.calls[0]![0]).not.toHaveProperty('operationId');

      setGlobalAutoSchema(false);
      setSchemas(DB_SCHEMAS_B);
      c.api.schemaBanner.value.onAnalyze(['orders']);
      await flush();
      expect(analyzeMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          sampleSize: 100,
          origin: 'editor',
          operationId: expect.any(String)
        }),
        expect.anything()
      );
      c.dispose();
    });

    it('lists a manual run while it runs, cancels it, and says nothing about the cancel', async () => {
      const { c, toast, analyzeMutate, cancelMutate } = setupLoaded();
      let release: (value: unknown) => void = () => {};
      analyzeMutate.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            release = () => reject(new Error('Schema analysis cancelled'));
          }) as never
      );
      setSchemas(DB_SCHEMAS);
      setGlobalAutoSchema(false);
      c.api.onCollectionsDetected(['orders']);

      c.api.schemaBanner.value.onAnalyze(['orders']);
      expect(c.api.schemaBanner.value.running).toEqual(['orders']);
      expect(c.api.schemaBanner.value.show).toBe(true);
      c.api.schemaBanner.value.onCancel();
      expect(cancelMutate).toHaveBeenCalledWith(
        { operationId: expect.any(String) },
        expect.anything()
      );
      release(undefined);
      await flush();

      expect(toast.error).not.toHaveBeenCalled();
      expect(c.api.schemaBanner.value.running).toEqual([]);
      c.dispose();
    });

    it('skips known-empty collections on a manual run', async () => {
      const { c, analyzeMutate, failAnalyze } = setupLoaded();
      setSchemas(DB_SCHEMAS);
      failAnalyze('No documents found in collection');
      c.api.onCollectionsDetected(['orders']);
      await flush();
      analyzeMutate.mockClear();
      failAnalyze(null);
      c.api.schemaBanner.value.onAnalyze(['orders']);
      await flush();
      expect(analyzeMutate).not.toHaveBeenCalled();
      c.dispose();
    });

    it('hides a dismissed entry until the schema behind it changes', async () => {
      const { c } = setupLoaded();
      setGlobalAutoSchema(false);
      setSchemas(DB_SCHEMAS);
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(c.api.schemaBanner.value.missing).toEqual(['orders']);

      c.api.schemaBanner.value.onDismiss(['orders']);
      expect(c.api.schemaBanner.value.missing).toEqual([]);
      expect(c.api.schemaBanner.value.show).toBe(false);
      c.dispose();
    });

    it('opens the Schema modal on the collection', async () => {
      const { c, openRegistry } = setupLoaded();
      c.api.schemaBanner.value.onOpenSchema('orders');
      expect(openRegistry).toHaveBeenCalledWith('analyze-schema', {
        connectionId: 'conn1',
        dbName: 'testdb',
        collectionName: 'orders'
      });
      c.dispose();
    });
  });

  describe('keeping stored schemas fresh', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const schemaFrom = (ageMs: number, now: number, extra: Record<string, unknown> = {}) =>
      [
        {
          collectionName: 'orders',
          schema: {
            fields: [{ name: 'status', types: ['string'], count: 5 }],
            sampleSize: 5,
            analyzedAt: new Date(now - ageMs).toISOString(),
            ...extra
          }
        }
      ] as never[];

    it('re-analyzes a schema over a day old in the background, once', async () => {
      const { c, clock, analyzeMutate } = setupLoaded();
      clock.now = Date.parse('2026-09-30T12:00:00.000Z');
      setSchemas(schemaFrom(2 * DAY, clock.now));
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(analyzeMutate).toHaveBeenCalledWith(
        expect.objectContaining({ collectionName: 'orders', background: true }),
        expect.anything()
      );
      c.api.setIsActive(false);
      c.api.setIsActive(true);
      await flush();
      expect(analyzeMutate).toHaveBeenCalledTimes(1);
      c.dispose();
    });

    it("counts the documents since the analysis from the database's descriptions", async () => {
      const { c, clock } = setupLoaded();
      setGlobalAutoSchema(false);
      clock.now = Date.parse('2026-09-30T12:00:00.000Z');
      // A fresh sample of 10 documents.
      setSchemas(schemaFrom(60_000, clock.now, { documentCount: 10 }));
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(c.api.schemaBanner.value.stale).toEqual([]);
      // The description counted 100 after the analysis: the collection grew.
      setDetails({ documentCount: 100, calculatedAt: '2026-09-30T11:59:59.000Z' });
      expect(c.api.schemaBanner.value.stale).toEqual([{ name: 'orders', reason: 'grown' }]);
      c.dispose();
    });

    it('leaves a fresh schema alone', async () => {
      const { c, clock, analyzeMutate } = setupLoaded();
      clock.now = Date.parse('2026-09-30T12:00:00.000Z');
      setSchemas(schemaFrom(60_000, clock.now));
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(analyzeMutate).not.toHaveBeenCalled();
      expect(c.api.schemaBanner.value.show).toBe(false);
      c.dispose();
    });

    it('offers Re-analyze instead when auto analysis is off, with the reason', async () => {
      const { c, clock, analyzeMutate } = setupLoaded();
      setGlobalAutoSchema(false);
      clock.now = Date.parse('2026-09-30T12:00:00.000Z');
      setSchemas(schemaFrom(60_000, clock.now, { changedAt: '2026-09-30T11:59:30.000Z' }));
      c.api.onCollectionsDetected(['orders']);
      await flush();
      expect(analyzeMutate).not.toHaveBeenCalled();
      expect(c.api.schemaBanner.value.stale).toEqual([{ name: 'orders', reason: 'written' }]);

      c.api.schemaBanner.value.onDismiss(['orders']);
      expect(c.api.schemaBanner.value.stale).toEqual([]);
      c.dispose();
    });
  });

  it('shows nothing for a background run, however long it takes', async () => {
    vi.useFakeTimers();
    const { c, clock, analyzeMutate } = setupLoaded();
    let release: () => void = () => {};
    analyzeMutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }) as never
    );
    setSchemas(DB_SCHEMAS);
    c.api.onCollectionsDetected(['orders']);
    expect(c.api.schemaBanner.value.show).toBe(false);

    clock.now += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(c.api.schemaBanner.value.show).toBe(false);

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.api.schemaBanner.value.elapsedSeconds).toBe(0);
    c.dispose();
  });

  it('ticks elapsedSeconds on a manual run', async () => {
    vi.useFakeTimers();
    const { c, clock, analyzeMutate } = setupLoaded();
    let release: () => void = () => {};
    analyzeMutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }) as never
    );
    setGlobalAutoSchema(false);
    setSchemas(DB_SCHEMAS);
    c.api.onCollectionsDetected(['orders']);
    c.api.schemaBanner.value.onAnalyze(['orders']);
    expect(c.api.schemaBanner.value.running).toEqual(['orders']);

    clock.now += 3_000;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(c.api.schemaBanner.value.elapsedSeconds).toBe(3);

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.api.schemaBanner.value.running).toEqual([]);
    c.dispose();
  });

  // The ResultViewer `ctx.child` shares `deps.tips.show`, so it ALSO dispatches its own tips
  // (`result-table-view`) off the same spy. These cases assert the QueryTab controller's OWN tip
  // specifically (filter on `editor-first-open`), not the total count.
  describe('editor-first-open tip', () => {
    const firstOpenCalls = (tipsShow: ReturnType<typeof vi.fn>) =>
      tipsShow.mock.calls.filter((call) => call[0] === 'editor-first-open').length;

    it('dispatches when the record is loaded and the tab is active — not before', () => {
      const { c, tipsShow } = setup();
      injectRecord(TAB);
      expect(firstOpenCalls(tipsShow)).toBe(0); // not active yet
      c.api.setIsActive(true);
      expect(tipsShow).toHaveBeenCalledWith('editor-first-open');
      c.dispose();
    });

    it('reads only the record ID: a refetched record with the same id does not re-dispatch', () => {
      const { c, tipsShow } = setupLoaded();
      expect(firstOpenCalls(tipsShow)).toBe(1);
      // A result arriving = a new record identity, same id. A dep array of
      // [queryTab?.id, isActive] is what the narrow recordId computed reproduces.
      injectRecord({ ...TAB, result: { value: [], collectionName: 'test' } } as QueryTab);
      expect(firstOpenCalls(tipsShow)).toBe(1);
      c.dispose();
    });
  });
});

/**
 * The tab owns the aggregation builder as an `attachWhen` child. These cases pin that the
 * predicate is `editorMode === 'builder'` and that the round trip mints a fresh controller, so
 * the stage draft does not survive a switch to the code editor. The mechanism is pinned in
 * `attachWhen.client.test.ts`.
 */
describe('queryTabController — the aggregation-builder child (Phase 7a)', () => {
  const flushMembers = () => new Promise<void>((r) => setTimeout(r, 0));

  it('holds nothing while the code editor is showing', async () => {
    const { c } = setup();
    await flushMembers();

    expect(c.api.editorMode.value).toBe('code');
    expect(c.api.aggregationBuilder.value).toBeNull();
    c.dispose();
  });

  it('builds it in builder mode and disposes it on the way back to code', async () => {
    const { c } = setup();
    await flushMembers();

    c.api.onEditorModeChange('builder');
    await flushMembers();
    const builder = c.api.aggregationBuilder.value;
    expect(builder).not.toBeNull();

    c.api.onEditorModeChange('code');
    await flushMembers();
    expect(c.api.aggregationBuilder.value).toBeNull();

    // Back again: a fresh controller, so the stage draft really did go.
    c.api.onEditorModeChange('builder');
    await flushMembers();
    expect(c.api.aggregationBuilder.value).not.toBe(builder);
    c.dispose();
  });
});
