/**
 * A **bridge** test (`.wiki/pitfalls/bridge-seam-testing.md`): the real `Executor` mount point
 * rendered through the real `useQueryTabBridge`, the real `createAppRoot` and the real
 * service-registration path. It renders `react-resizable-panels` (happy-dom ships a
 * `ResizeObserver`, so no polyfill is needed; the guard below fails loudly if that ever changes
 * rather than letting the suite skip the view silently).
 *
 * The full memo-dep enumeration lives in `queryTab.bridge.ts`'s header. This file owns:
 *
 * - **Unconditional memo solo mover `editorMode`**: a bus `editorModeSwitch` emit swaps the Editor
 *   stub for the AggregationBuilder stub. Nothing else reads the mode.
 * - **Conditional solo mover `isError`**: the subscribable tab-query mock flips `isError` in its
 *   OWN commit with `data` identity-stable, so ONLY `isError` moves; the view swaps to "Tab not
 *   found".
 * - **Conditional solo mover `schemaBanner`** (enabling state: auto-schema analysis OFF, so
 *   detection cannot cascade into an analysis run): the Editor stub's `onCollectionsDetected`
 *   moves only the banner chain; the banner appears.
 * - **Conditional solo mover `resultFullscreen` and the ResultViewer seam, both directions**:
 *   calling the `onResultFullscreenChange` function prop the bridge fed the (stubbed) ResultViewer
 *   moves the value back through the memo into the stub's `resultFullscreen`/`tabFullscreenTarget`
 *   props and raises the portal overlay.
 * - **Conditional solo mover `overlayEl`** (the initial-fullscreen load): a record arriving with
 *   `resultFullscreen: 'tab'` settles the fullscreen BEFORE the overlay div's ref fires, so the
 *   null to element ref commit moves ONLY `overlayEl`; dropped from the memo deps,
 *   `tabFullscreenTarget` freezes at null (dead portal).
 * - **Push seam**: `setRecord` (the whole feature: loading frame, editor frame, and the projected
 *   `tab` reaching the ResultViewer stub).
 * - **The dbSchemas read**: `getDbSchemas` is olas, read by the controller via `createQuery` (no
 *   push). The Editor stub's `dbSchemas` prop follows the subscription, moved to a DIFFERENT
 *   second payload after a refetch; red if the controller stops reading the subscription.
 * - **The auto-run one-shot under StrictMode**: construct, dispose, construct with a fresh-tab
 *   token and `autoRunOnOpen` fires `tab.execute` EXACTLY once; the premise
 *   (`constructions === 2`) is asserted first. Red if the kick moves into controller construction
 *   (double-fire, or zero: the doomed instance consumes the token and its mutation rejects
 *   disposed).
 * - **No 60s eviction**: the record SURVIVES 60s+ of inactivity (`suspendItem` is what releases
 *   it).
 * - **The StrictMode construct-twice premise**: `<StrictMode>` OUTERMOST with the `__factory`
 *   counter, then the survivor renders.
 *
 * `vi.mock` here is the standard bridge-test set: both tRPC clients (the bridge's whole job is the
 * react-query wiring; the root's `deps.trpc` is the module-level vanilla client), the Monaco
 * `Editor` via the `@renderer/editor` barrel (codeStore/editorModeStore re-exported REAL so the
 * view's `getEditorCode` and `deps.editorBuffer` share one buffer), and the two child features
 * that are not this bridge's seam (`ResultViewer`, whose props are captured and gated, and
 * `AggregationBuilder`, already olas). All payload holders are hoisted module constants so
 * identity never churns, and the tab/error stores are subscribable so a flip lands in its own
 * React commit.
 */
import { OlasProvider } from '@kontsedal/olas-react';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { deleteEditorCode, setEditorCode } from '@renderer/editor/codeStore';
import { deleteStoredEditorMode } from '@renderer/editor/editorModeStore';
import {
  __resetServicesForTest,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import { clipboardService } from '@renderer/platform/services/platform';
import { markTabAsFreshlyCreated, unmarkFreshTab } from '@renderer/utils/freshTabs';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => {
  /**
   * A subscribable value store so a mocked rq read moves in its OWN React commit —
   * the `isError` solo-mover gate needs the flag flipping with `data` identity-stable
   * (React batching a flip with adjacent data is what hides an ungated memo dep).
   */
  const makeStore = <T,>(initial: T) => {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set: (next: T) => {
        value = next;
        for (const listener of listeners) listener();
      },
      subscribe: (onChange: () => void) => {
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
        };
      }
    };
  };
  return {
    makeStore,
    tabData: makeStore<unknown>(undefined),
    tabError: makeStore(false),
    connections: makeStore<unknown>([]),
    dbSchemas: makeStore<unknown>(undefined),
    execCalls: [] as unknown[],
    setEditorModeCalls: [] as unknown[],
    setResultFullscreenCalls: [] as unknown[],
    editorProps: { current: null as Record<string, unknown> | null },
    aggProps: { current: null as Record<string, unknown> | null },
    resultViewerProps: { current: null as Record<string, unknown> | null },
    constructions: { count: 0 },
    /**
     * The controller is OWNED by the root's `ctx.collection(tabs)`, so it only
     * exists once the shell carries `tab1`. The root fetches this via `getShellQuery` (the
     * vanilla `workspace.getShell.query`). `tab1` is the panel's active tab, so the factory
     * seeds `initialActive: true` (the member is enabled from construction, matching a
     * first-render `isActive` seed); the `isActive` prop then drives later activations via
     * the bridge's `setIsActive` layout push.
     */
    shell: {
      current: {
        version: 1,
        activePanelId: 'p1',
        windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
        panels: { p1: { id: 'p1', tabIds: ['tab1'], activeTabId: 'tab1' } },
        tabMeta: { tab1: { type: 'query', title: 'Bridge Test Tab', connectionId: 'conn1' } }
      } as unknown
    }
  };
});

// `tab.get` is not a `trpc.useQuery` read (nor `useUtils().tab.get`): the controller subscribes
// it via `createQuery(ctx, tabGetQuery)`, whose fetcher is the vanilla `trpcClient.tab.get.query`
// mocked below. `getDbSchemas`, the two auto-schema globals and **`profilesQuery`** are read the
// same way, so this bridge reads nothing through react-query at all, and the mock is empty.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => stores.shell.current } },
    tab: {
      // The `tabGetQuery` fetcher. Returns the current `stores.tabData` holder, or throws
      // when `stores.tabError` is set (the background-refetch-error solo-mover gate). A
      // change lands by setting the holder + `tabGetQuery.invalidate('tab1')`.
      get: {
        query: async () => {
          if (stores.tabError.get()) throw new Error('tab.get failed');
          return stores.tabData.get();
        }
      },
      setCode: { mutate: async () => ({}) },
      execute: {
        mutate: async (input: unknown) => {
          stores.execCalls.push(input);
          return { success: true };
        }
      },
      setEditorMode: {
        mutate: async (input: unknown) => {
          stores.setEditorModeCalls.push(input);
          return {};
        }
      },
      setResultFullscreen: {
        mutate: async (input: unknown) => {
          stores.setResultFullscreenCalls.push(input);
          return {};
        }
      },
      setEditorSplitSize: { mutate: async () => ({}) }
    },
    // The query member also owns the QueryToolbar `ctx.child`, whose replica-set subscription
    // (enabled once the record has a connectionId) fetches through this vanilla client. null = no
    // replica set.
    connectionTree: {
      analyzeSchema: { mutate: async () => ({}) },
      getReplicaSetStatus: { query: async () => null },
      // `getDbSchemas` is olas — the controller reads it via `createQuery`, whose
      // fetcher is this vanilla client. Returns the `stores.dbSchemas` holder; a new payload
      // lands by setting the holder + `dbSchemasQuery.invalidate('conn1', 'testdb')`.
      getDbSchemas: { query: async () => stores.dbSchemas.get() }
    },
    // `profilesQuery` is olas too: the controller subscribes it for `currentConnection` (the
    // auto-schema overrides + `autoRunOnOpen`). The cases that need a specific tree set the
    // store BEFORE rendering.
    // The profile routes, over the same rows. Imported at call time: this
    // factory is hoisted above every import.
    providerProfiles: {
      list: {
        query: async () =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => stores.connections.get() as unknown[])
            .list.query()
      },
      get: {
        query: async (input: { connectionId: string }) =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => stores.connections.get() as unknown[])
            .get.query(input)
      }
    },
    // The catalog reads: the toolbar's databases listing per profile and the
    // stale-schema strip's descriptions, from the same tree. Imported at call time, because this
    // factory is hoisted above every import.
    providerCatalog: {
      listChildren: {
        query: async (input: { connectionId: string; parent: { database: string } | null }) =>
          (await import('../../../../../.storybook/fixtures/catalogFromTree')).listingFrom(
            stores.connections.get(),
            input
          )
      },
      describeChildren: {
        query: async (input: { connectionId: string; parent: { database: string } | null }) =>
          (await import('../../../../../.storybook/fixtures/catalogFromTree')).descriptionsFrom(
            stores.connections.get(),
            input
          )
      }
    },
    // The review banner (`QueryTabView`'s first child) constructs `mcpActivityController`, whose
    // settings read runs at construction. `enabled: false` keeps the approvals subscription
    // detached, so the queue never fetches and the banner renders nothing — which is what every
    // case in this file expects to be above the editor.
    mcp: {
      getSettings: { query: async () => ({ enabled: false, activeSessions: 0 }) },
      listPendingApprovals: { query: async () => [] },
      getActivity: { query: async () => [] }
    },
    // The ROOT subscribes to `snippets.getAll` via `createQuery` at construction,
    // so this real `createAppRoot` fires it — it must settle or `waitForIdle` never drains.
    snippets: { getAll: { query: async () => [] } },
    // The root subscribes to the three `themes` reads via `createQuery` at
    // construction, so they must settle for the same fake-timer / `waitForIdle` reason.
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    // The ResultViewer `ctx.child`'s `getDefaultResultView` subscription fetches here too.
    // The root's `uiReads` subscribes `getFeatureVisibility` +
    // `getKeybindingOverrides` at construction, and the QueryTab controller `createQuery`s the two
    // auto-schema globals. Auto-analysis OFF is the schemaBanner solo-mover's
    // enabling state — a detected schemaless collection must move ONLY the banner, never a run.
    uiState: {
      getDefaultResultView: { query: async () => null },
      getFeatureVisibility: { query: async () => ({}) },
      getKeybindingOverrides: { query: async () => ({}) },
      getAutoSchemaAnalysis: { query: async () => false },
      getSchemaSampleSize: { query: async () => 50 },
      // The `uiReads` factory subscribes these two on every root at construction.
      getAutoUpdateEnabled: { query: async () => true },
      getDateDisplayFormat: { query: async () => 'iso' },
      // `TipProvider`'s pair, also subscribed via the `uiReads` factory.
      getTipsEnabled: { query: async () => true },
      getDismissedTips: { query: async () => [] },
      // The App root subscribes `uiState.get` via `createQuery`; must settle for the
      // same fake-timer / `waitForIdle` reason as the reads above.
      get: {
        query: async () => ({
          sidebarWidth: 20,
          sidebarVisible: true,
          expandedTreeItems: [],
          collapsedSections: { favorites: false, pinned: false, connections: false }
        })
      }
    }
  }
}));

/**
 * The editor stub is `LazyEditor`, the component the view renders, mocked from
 * `@renderer/editor/lazy`. The code and mode stores are not mocked: the view's `getEditorCode`
 * read and the root's `deps.editorBuffer` import them directly, so they share one real buffer.
 */
vi.mock('@renderer/editor/lazy', () => ({
  LazyEditor: (props: Record<string, unknown>) => {
    stores.editorProps.current = props;
    return <div data-testid="editor-stub" />;
  },
  LazyMonacoViewer: (props: { value: string }) => <pre data-testid="viewer-stub">{props.value}</pre>
}));

/**
 * `deps.formatter` is the real platform service, whose backing `formatCode` lazy-loads Prettier,
 * so it is stubbed. Identity formatting keeps the hand-off observable without a parser in the
 * test env.
 */
vi.mock('@renderer/editor/formatCode', () => ({
  formatCode: async (code: string) => code
}));

/** Not this bridge's seam: stubbed, props captured. */
vi.mock('@renderer/features/mongodbQuery/aggregationBuilder', () => ({
  AggregationBuilder: (props: Record<string, unknown>) => {
    stores.aggProps.current = props;
    return <div data-testid="agg-builder-stub" />;
  }
}));

/**
 * The ResultViewer, stubbed. It is attached by `api`: the query member's signals live on that
 * child `api` (handed-down signals); only the DOM `tabFullscreenTarget` stays a prop. The stub
 * captures `props`, reads the title off `api.tab`, and the seam gates below read the child's
 * signals.
 */
vi.mock('@renderer/results', () => ({
  ResultViewer: (props: Record<string, unknown>) => {
    stores.resultViewerProps.current = props;
    const api = props['api'] as { tab: { peek: () => { title?: string } } } | undefined;
    return <div data-testid="result-viewer-stub">{api?.tab.peek()?.title}</div>;
  }
}));

/**
 * Construction counter: wrapping `__factory` is the only way to observe a construction from
 * outside; the throw makes an olas shape change fail loudly rather than quietly turning the
 * StrictMode cases vacuous.
 */
vi.mock('@renderer/features/mongodbQuery/queryTab.controller', async () => {
  const actual = await vi.importActual<
    typeof import('@renderer/features/mongodbQuery/queryTab.controller')
  >('@renderer/features/mongodbQuery/queryTab.controller');
  const def = actual.queryTabController as unknown as Record<string, unknown>;
  const factory = def['__factory'];
  if (typeof factory !== 'function') {
    throw new Error('olas ControllerDef shape changed: no __factory to count constructions with');
  }
  return {
    ...actual,
    queryTabController: {
      ...def,
      __factory: (...args: unknown[]) => {
        stores.constructions.count++;
        return (factory as (...a: unknown[]) => unknown)(...args);
      }
    }
  };
});

import { Executor } from '@renderer/features/mongodbQuery/index';

const TAB_RECORD = {
  id: 'tab1',
  type: 'query',
  title: 'Bridge Test Tab',
  connectionId: 'conn1',
  dbName: 'testdb',
  order: 0,
  active: true,
  code: 'db.collection("test").find()',
  editorMode: 'code',
  editorSplitSize: 60,
  result: { value: [{ _id: 'a' }], collectionName: 'test' }
};

/** A record ALREADY fullscreen at load — the `overlayEl` solo-mover's enabling state. */
const TAB_RECORD_FULLSCREEN = { ...TAB_RECORD, resultFullscreen: 'tab' };

const CONNECTIONS = [{ id: 'conn1', name: 'Test', databases: [{ name: 'testdb' }] }];
const CONNECTIONS_AUTORUN = [
  { id: 'conn1', name: 'Test', autoRunOnOpen: true, databases: [{ name: 'testdb' }] }
];

const DB_SCHEMAS_A = [
  { collectionName: 'orders', schema: { fields: [] } },
  { collectionName: 'users', schema: { fields: [{ path: 'name' }] } }
];
/** A second, DIFFERENT payload (a second sample must differ, or it shares the first's identity). */
const DB_SCHEMAS_B = [
  { collectionName: 'orders', schema: { fields: [] } },
  { collectionName: 'users', schema: { fields: [{ path: 'name' }] } },
  { collectionName: 'events', schema: { fields: [{ path: 'ts' }] } }
];

beforeEach(() => {
  // The premise of the header's "no polyfill needed" claim: loud, not silent.
  if (typeof globalThis.ResizeObserver !== 'function') {
    throw new Error('happy-dom no longer ships ResizeObserver — add a test-file polyfill');
  }
  stores.tabData.set(undefined);
  stores.tabError.set(false);
  stores.connections.set(CONNECTIONS);
  stores.dbSchemas.set(undefined);
  stores.execCalls = [];
  stores.setEditorModeCalls = [];
  stores.setResultFullscreenCalls = [];
  stores.editorProps.current = null;
  stores.aggProps.current = null;
  stores.resultViewerProps.current = null;
  stores.constructions.count = 0;
  // Shared module Maps + the fresh-tab token leak across cases — reset the seams.
  deleteEditorCode('tab1');
  deleteStoredEditorMode('tab1');
  unmarkFreshTab('tab1');
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
  registerTipsService({ show: () => {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function renderTab(opts: { isActive?: boolean; withRecord?: boolean } = {}) {
  const { isActive = true, withRecord = true } = opts;
  if (withRecord) stores.tabData.set(TAB_RECORD);
  const harness = testHarness();
  const view = render(<Executor tabId="tab1" isActive={isActive} />, {
    wrapper: harness.wrapper
  });
  // The controller is built by the root's collection once the shell
  // (`getShellQuery`) lands; the tab.get fetch resolves after. `waitForIdle` drains both so
  // the member exists and the view has attached (`waitUntilFalse(isFetching)` — signal-based,
  // safe under fake timers for these immediate fetches).
  await act(async () => {
    await harness.root.waitForIdle();
  });
  return { view, harness };
}

describe('QueryTab bridge — the record push', () => {
  it('renders the editor frame and hands the projected tab to ResultViewer once the record is pushed', async () => {
    await renderTab({ withRecord: false });
    // No record: `isError || !queryTab` → the not-found frame (isLoading false, data undefined
    // cannot arise with enabled+fetching, but the mock's pre-push frame is not the gate — the
    // TRANSITION below is).
    expect(screen.queryByTestId('editor-stub')).toBeNull();

    await act(async () => {
      stores.tabData.set(TAB_RECORD);
      tabGetQuery.invalidate('tab1'); // the record arrives via a refetch of the olas entry
    });
    // Red if the controller stops reading `createQuery(ctx, tabGetQuery)`: the record signal stays
    // null, the view never leaves the fallback frame, the ResultViewer stub gets no projection.
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();
    expect(screen.getByTestId('result-viewer-stub')).toHaveTextContent('Bridge Test Tab');
    // The projected record reaches the ResultViewer CHILD via `api.tab` (handed down), not a prop.
    const rvApi = stores.resultViewerProps.current?.['api'] as {
      tab: { peek: () => Record<string, unknown> };
    };
    expect(rvApi.tab.peek()).toMatchObject({
      id: 'tab1',
      title: 'Bridge Test Tab',
      code: 'db.collection("test").find()'
    });
  });
});

describe('QueryTab bridge — a tab a newer version saved', () => {
  it('shows the notice with the stored code, and Copy query copies it', async () => {
    const writeText = vi.spyOn(clipboardService, 'writeText').mockResolvedValue(undefined);
    stores.tabData.set({
      ...TAB_RECORD,
      connectionId: '',
      dbName: '',
      code: 'db.kept.find()',
      payloadUnavailable: true
    } as never);
    const harness = testHarness();
    render(<Executor tabId="tab1" isActive />, { wrapper: harness.wrapper });
    await act(async () => {
      await harness.root.waitForIdle();
    });

    expect(screen.queryByTestId('editor-stub')).toBeNull();
    expect(screen.getByTestId('viewer-stub')).toHaveTextContent('db.kept.find()');
    await act(async () => {
      fireEvent.click(screen.getByTestId('unavailable-copy'));
    });
    expect(writeText).toHaveBeenCalledWith('db.kept.find()');
  });
});

describe('QueryTab bridge — the dbSchemas read', () => {
  it('feeds the Editor the schemas it reads, and a NEW payload after a refetch moves them', async () => {
    stores.dbSchemas.set(DB_SCHEMAS_A);
    await renderTab();
    // The controller's `createQuery(ctx, dbSchemasQuery)` fetched A; the first fetch keeps the ref.
    expect(stores.editorProps.current?.['dbSchemas']).toBe(DB_SCHEMAS_A);

    // A DIFFERENT second payload, delivered via a refetch of the olas entry. Red if the controller
    // stops reading the subscription (the Editor stays on NO_SCHEMAS). The query's
    // `structuralShare` mints a new-but-equal array when the shape changes, so the assertion is
    // structural.
    await act(async () => {
      stores.dbSchemas.set(DB_SCHEMAS_B);
      await dbSchemasQuery.invalidate('conn1', 'testdb');
    });
    expect(stores.editorProps.current?.['dbSchemas']).toEqual(DB_SCHEMAS_B);
  });
});

describe('QueryTab bridge — the editorMode solo-mover', () => {
  it('swaps the code editor for the aggregation builder when the bus flips the mode (solo)', async () => {
    const { harness } = await renderTab();
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();
    expect(screen.queryByTestId('agg-builder-stub')).toBeNull();

    // The toolbar's toggle arrives as a bus emit; the listener sets ONLY `editorMode`
    // (the setEditorMode mutation is fire-and-forget with no pending in the contract).
    // Red with `editorMode` dropped from the memo deps: the bridge re-renders but the
    // memo'd view bails on the stale object and the swap never happens.
    await act(async () => {
      harness.events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
    });
    expect(screen.getByTestId('agg-builder-stub')).toBeInTheDocument();
    expect(screen.queryByTestId('editor-stub')).toBeNull();
    // TWO writes, and the first is an accepted delta pinned here: the `editorModeSwitch` emit that
    // seeds the editor mode is always caught by the controller's own listener under olas (pushes
    // land after construction, so the listener is registered first), so each mount does one
    // idempotent `setEditorMode` write of the value the record already holds. That write also
    // happens on an async-fetch path (app restore: the listener effect subscribes before the data
    // arrives) and is skipped only on a cache-prefilled path (the seed was emitted in the same
    // commit the listener effect had not yet run in). The seed latch bounds the write to one per
    // mount.
    expect(stores.setEditorModeCalls).toEqual([
      { id: 'tab1', editorMode: 'code' },
      { id: 'tab1', editorMode: 'builder' }
    ]);
  });
});

describe('QueryTab bridge — the isError solo-mover', () => {
  it('drops to "Tab not found" when a background refetch errors with the record still cached (solo)', async () => {
    // Fake timers because the olas root's default `retry: 1` (QUERY_DEFAULTS) re-runs the
    // failing fetch after a 1s backoff before the error lands — advance past it.
    vi.useFakeTimers();
    stores.tabData.set(TAB_RECORD);
    const harness = testHarness();
    render(<Executor tabId="tab1" isActive={true} />, { wrapper: harness.wrapper });
    // Shell load → collection constructs the member → tab.get lands the record. waitForIdle
    // is signal-based (no timers), so it drains these immediate fetches under fake timers.
    await act(async () => {
      await harness.root.waitForIdle();
    });
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();

    // A background refetch errors; olas keeps the cached record and sets `error`, so `data` (and
    // every record-derived dep) is identity-stable and ONLY `isError` moves. Red with `isError`
    // dropped from the memo deps: the view keeps rendering the editor frame.
    //
    // The failure also reaches the root's error sink, which logs it twice per attempt, so four
    // lines on a green run. Captured rather than left on stderr, and asserted, because "the sink
    // saw it" is the other half of what this case provokes: an `onRootError` that stopped reporting
    // would be invisible otherwise.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      stores.tabError.set(true);
      tabGetQuery.invalidate('tab1');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500); // the retry fires and fails
    });
    expect(screen.getByText('Tab not found')).toBeInTheDocument();
    expect(screen.queryByTestId('editor-stub')).toBeNull();
    expect(errorSpy.mock.calls.map(([first]) => first)).toContain(
      '[ERROR] olas: uncaught controller error: tab.get failed'
    );
    errorSpy.mockRestore();
  });
});

describe('QueryTab bridge — the schemaBanner solo-mover', () => {
  it('raises the banner when the editor detects a schemaless collection (solo — auto-analysis off)', async () => {
    stores.dbSchemas.set(DB_SCHEMAS_A);
    await renderTab();
    expect(screen.queryByText(/autocomplete is limited/)).toBeNull();

    // The Editor's detection callback moves ONLY collectionNames → collectionsWithoutSchema
    // → schemaBanner (auto-analysis is OFF, so no analysis cascade; no other memo dep
    // reads the chain). Red with `schemaBanner` dropped from the memo deps.
    const onCollectionsDetected = stores.editorProps.current?.['onCollectionsDetected'] as (
      names: string[]
    ) => void;
    await act(async () => {
      onCollectionsDetected(['orders']);
    });
    expect(screen.getByText(/No schema for "orders" yet/)).toBeInTheDocument();
    expect(screen.getByText(/autocomplete is limited/)).toBeInTheDocument();
  });
});

describe('QueryTab bridge — the resultFullscreen solo-mover (the ResultViewer seam, both directions)', () => {
  it('moves the value back through the memo when the ResultViewer calls the handed-down callback', async () => {
    await renderTab();
    // The child owns `resultFullscreen` + `onResultFullscreenChange` (handed down);
    // `tabFullscreenTarget` is still the DOM prop the QueryTab memo feeds it.
    const rvApi = () =>
      stores.resultViewerProps.current?.['api'] as {
        resultFullscreen: { peek: () => string | null };
        onResultFullscreenChange: (mode: string | null) => void;
      };
    expect(rvApi().resultFullscreen.peek()).toBeNull();
    expect(stores.resultViewerProps.current?.['tabFullscreenTarget']).toBeNull();

    // Direction 1 (the child calls its handed-down handler = the query member's handler).
    // Direction 2 (value back out): `resultFullscreen` moves on the member → the QueryTab memo
    // re-mints (`resultFullscreen` is a dep) → the overlay raises and `overlayEl` reaches the
    // stub as `tabFullscreenTarget`. Red with `resultFullscreen`/`overlayEl` dropped from the
    // memo deps: the overlay never raises / the portal target stays null.
    await act(async () => {
      rvApi().onResultFullscreenChange('tab');
    });
    expect(rvApi().resultFullscreen.peek()).toBe('tab');
    expect(stores.resultViewerProps.current?.['tabFullscreenTarget']).toBeInstanceOf(HTMLElement);
    expect(stores.setResultFullscreenCalls).toEqual([{ id: 'tab1', resultFullscreen: 'tab' }]);
  });
});

describe('QueryTab bridge — the overlayEl solo-mover', () => {
  it('feeds ResultViewer the portal target when the tab loads ALREADY fullscreen', async () => {
    // When the record arrives with resultFullscreen already 'tab', the fullscreen seed settles
    // `resultFullscreen` in the SAME commit that first renders the overlay div, so the div's ref
    // fires null to element on the NEXT commit, where ONLY `overlayEl` moves in the memo. The
    // fullscreen case above fires onChange('tab') after overlayEl has settled at mount, so
    // resultFullscreen's re-mint re-reads it and the dep would be deletable with everything green.
    // Red with `overlayEl` dropped from the memo deps: the memo freezes on the pre-ref object and
    // `tabFullscreenTarget` stays null, a dead portal on every restore-into-fullscreen load.
    stores.tabData.set(TAB_RECORD_FULLSCREEN);
    const harness = testHarness();
    render(<Executor tabId="tab1" isActive={true} />, { wrapper: harness.wrapper });
    await act(async () => {
      await harness.root.waitForIdle();
    });
    const rvApi = stores.resultViewerProps.current?.['api'] as {
      resultFullscreen: { peek: () => string | null };
    };
    expect(rvApi.resultFullscreen.peek()).toBe('tab');
    expect(stores.resultViewerProps.current?.['tabFullscreenTarget']).toBeInstanceOf(HTMLElement);
  });
});

describe('QueryTab bridge — the auto-run kick', () => {
  it('fires tab.execute exactly ONCE for a fresh tab with autoRunOnOpen (StrictMode)', async () => {
    stores.connections.set(CONNECTIONS_AUTORUN);
    stores.tabData.set(TAB_RECORD);
    markTabAsFreshlyCreated('tab1');
    const harness = testHarness();
    render(
      <StrictMode>
        <OlasProvider root={harness.root}>
          <Executor tabId="tab1" isActive={true} />
        </OlasProvider>
      </StrictMode>
    );
    await act(async () => {
      await harness.root.waitForIdle();
    });
    // The controller is OWNED by the root's collection (built once, never disposed), so
    // StrictMode's double-mount of <Executor> does NOT double-construct it. The kick lives
    // React-side in the bridge, ref/token-guarded, so the double-mounted bridge fires it exactly
    // once against the one live member.
    expect(stores.constructions.count, 'the collection constructs the member once').toBe(1);
    expect(stores.execCalls).toHaveLength(1);
    expect(stores.execCalls[0]).toMatchObject({ id: 'tab1' });
  });

  it('does not fire for a tab that was not freshly created', async () => {
    stores.connections.set(CONNECTIONS_AUTORUN);
    await renderTab(); // no markTabAsFreshlyCreated — restored/MCP tabs never opt in
    expect(stores.execCalls).toHaveLength(0);
  });
});

describe('QueryTab bridge — the retired 60s eviction', () => {
  it('keeps the record (and editor frame) while the tab is open but inactive', async () => {
    // The `tab.get` entry is not evicted after 60s of inactivity: the mounted controller holds the
    // subscription alive regardless, and `suspendItem` is what releases the record. This pins that
    // the record must NOT vanish after 60s inactive.
    vi.useFakeTimers();
    const { view } = await renderTab({ isActive: true });
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();

    await act(async () => {
      view.rerender(<Executor tabId="tab1" isActive={false} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(120_000); // twice the longest inactivity timer in the tree
    });
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();
  });
});

describe('QueryTab bridge — StrictMode construction', () => {
  it('constructs the member ONCE regardless of StrictMode, and the view renders it', async () => {
    stores.tabData.set(TAB_RECORD);
    const harness = testHarness();
    render(
      <StrictMode>
        <OlasProvider root={harness.root}>
          <Executor tabId="tab1" isActive={true} />
        </OlasProvider>
      </StrictMode>
    );
    await act(async () => {
      await harness.root.waitForIdle();
    });
    // The controller is OWNED by the root's collection (built once in a ref, never disposed), NOT
    // by a React mount, so StrictMode's double-mount of <Executor> constructs it exactly once. The
    // member's lifetime is decoupled from React, which is what lets a cross-panel move re-attach to
    // the SAME instance (state survives) instead of reconstructing.
    expect(stores.constructions.count, 'the collection constructs the member once').toBe(1);
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();
    expect(screen.getByTestId('result-viewer-stub')).toBeInTheDocument();
  });
});

describe('QueryTab bridge — the builder → code hand-off', () => {
  it('swaps the builder for the code editor when the toolbar switches to code', async () => {
    setEditorCode('tab1', 'db.orders.aggregate([])');
    const { harness } = await renderTab();
    await act(async () => {
      harness.events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
    });
    expect(screen.getByTestId('agg-builder-stub')).toBeInTheDocument();

    // The switch formats before it flips, so the flip lands after a microtask or two.
    await act(async () => {
      harness.events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'code' });
    });
    await act(async () => {});
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();
    expect(screen.queryByTestId('agg-builder-stub')).toBeNull();
  });
});
