/**
 * A bridge test (`.wiki/pitfalls/bridge-seam-testing.md`): the real `QueryToolbar` view rendered
 * through the real `useQueryToolbarBridge`, `createAppRoot` and service-registration path,
 * because these seams cannot break loudly anywhere else. The `DateHelper` renders inside the
 * toolbar too.
 *
 * The full memo-dep enumeration lives in the header of `queryToolbar.bridge.ts`. This file owns:
 *
 * - Memo solo-movers: `editorMode` (the builder toggle's `aria-pressed`); `isExecuting` (a bus
 *   `queryExecuteStart` on an EMPTY-code tab moves it alone, so the Run to Stop swap is driven
 *   by it only); `favoriteId` (a `tab` push that adds only it swaps the save button for the
 *   remove and sync pair); `toolbarVisible` (`publishFeatureVisibility` with
 *   `'editor.explain': false` after construction removes the Explain button while both dividers
 *   dedupe).
 * - A settlement solo-mover: `isSyncingFavorite`, driven by a HELD mutation whose settle is
 *   released in its own React commit with the tab record identity-stable across it. At settle
 *   ONLY the flag flips, so a dropped memo dep freezes the control disabled for good. The two
 *   dropdown flags (`isReadPreferencePending`, `isTargetChangePending`) are covered in the
 *   controller test: their selectors are not disabled while the write runs.
 * - The tab record: read from `tabGetQuery` by id, seeded via the mocked vanilla `tab.get`
 *   fetcher and changed via `tabGetQuery.setData` as the app's optimistic patches do.
 * - End-to-end write paths: a connection change reaching `tab.updateTarget`, Save reaching the
 *   shared favourites write, Explain writing the tab body, with nothing mocked in between.
 * - The flip end to end: `getReplicaSetStatus` resolving via the olas subscription raises the
 *   read-preference dropdown (`hasReplicaSet` and `replicaOptions` co-move).
 * - The StrictMode construct-twice premise: `<StrictMode>` OUTERMOST, the premise
 *   (`constructions === 2`) asserted via a `__factory` counter before the survivor assertion.
 *
 * The one `vi.mock` is the vanilla client (`@renderer/platform/client`), the root's `deps.trpc`. All
 * payload holders are hoisted module constants so identity never churns.
 */
import { OlasProvider } from '@kontsedal/olas-react';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { deleteStoredEditorMode } from '@renderer/editor/editorModeStore';
import {
  __resetServicesForTest,
  publishFeatureVisibility,
  registerConfirmService,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import type { QueryTab } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => {
  /**
   * The settlement solo-mover cases need mutate time and settle time to land in SEPARATE React
   * commits, because React batches a flag release with any data it lands next to, and that
   * batching hides an ungated memo dep. The dropdown flags are computeds over the controller's
   * mutations, so the seam is the PROCEDURE: hold it, then resolve it inside its own `act`.
   */
  return {
    connections: {
      current: [
        { id: 'conn1', name: 'Test', color: '#123456', databases: [{ name: 'testdb' }] },
        { id: 'conn2', name: 'Other', databases: [{ name: 'otherdb' }] }
      ] as unknown
    },
    replica: { current: null as unknown },
    /**
     * The tab record. The toolbar is a `ctx.child` of the query member and reads the member's
     * handed-down `record`, which the member fetches from `tabGetQuery` (this holder is the
     * fetcher's payload). A `tabGetQuery.setData` change reaches the toolbar via the member's
     * `record` computed.
     */
    tabRecord: { current: null as unknown },
    /**
     * The workspace shell the root's `getShellQuery` returns. `tab1` is a query tab and its
     * panel's active tab, so the collection builds a `queryTabController` member (which owns
     * the `queryToolbar` child this view attaches to) with `initialActive: true` (its record
     * subscription is enabled from construction).
     */
    shell: {
      current: {
        version: 1,
        activePanelId: 'p1',
        windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
        panels: { p1: { id: 'p1', tabIds: ['tab1'], activeTabId: 'tab1' } },
        tabMeta: { tab1: { type: 'query', title: 'Test Query', connectionId: 'conn1' } }
      } as unknown
    },
    execCalls: [] as unknown[],
    previewCalls: [] as unknown[],
    addCalls: [] as unknown[],
    explainSetData: [] as unknown[],
    updateTargetCalls: [] as unknown[],
    readPrefCalls: [] as unknown[],
    syncCalls: [] as unknown[],
    /** Held-mutation gates; a test releases each settle in its own commit. */
    targetGate: { release: () => {} },
    readPrefGate: { release: () => {} },
    syncGate: { release: () => {} },
    constructions: { count: 0 }
  };
});

/**
 * There is no `@renderer/trpc-client` mock: the controller's writes (`tab.updateTarget`,
 * `tab.setReadPreference`, the favourites writes) and the profile read run through the VANILLA
 * client mock below. Both dropdown writes are HELD there, so a settlement case can release one in
 * its own React commit.
 */

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    // The root's `getShellQuery` fetch — builds the tab collection (hence the query member
    // that owns the `queryToolbar` child this view attaches to).
    workspace: { getShell: { query: async () => stores.shell.current } },
    favoriteQueries: {
      addFromTab: {
        mutate: async (input: unknown) => {
          stores.addCalls.push(input);
          return { id: 'fav-new', name: 'Test Query' };
        }
      },
      // Held: stays pending until the test calls `syncGate.release()` — the settlement the
      // `isSyncingFavorite` solo-mover case below drives.
      syncFromTab: {
        mutate: (input: unknown) =>
          new Promise((resolve) => {
            stores.syncCalls.push(input);
            stores.syncGate.release = () => resolve({});
          })
      },
      remove: { mutate: async () => ({ tabIds: [] }) }
    },
    connectionTree: {
      getReplicaSetStatus: {
        query: async () => stores.replica.current
      }
    },
    // The profile routes, over the same rows. Imported at call time: this
    // factory is hoisted above every import.
    providerProfiles: {
      list: {
        query: async () =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => stores.connections.current as unknown[])
            .list.query()
      },
      get: {
        query: async (input: { connectionId: string }) =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => stores.connections.current as unknown[])
            .get.query(input)
      }
    },
    // Each profile's cached databases listing, from the same store.
    // Imported at call time: this factory is hoisted above every import.
    providerCatalog: {
      listChildren: {
        query: async (input: { connectionId: string; parent: { database: string } | null }) =>
          (await import('../../../../../../.storybook/fixtures/catalogFromTree')).listingFrom(
            stores.connections.current,
            input
          )
      }
    },
    tab: {
      // The query member reads the tab record from `tabGetQuery`, whose fetcher hits this
      // vanilla client. Returns the test's current record.
      get: { query: async () => stores.tabRecord.current },
      // The two dropdown writes. HELD: each records its input and stays pending
      // until the test releases its gate — the settlement solo-mover cases need the settle to
      // land in its OWN React commit, which is what a resolve-immediately mock cannot give.
      updateTarget: {
        mutate: (input: unknown) =>
          new Promise((resolve) => {
            stores.updateTargetCalls.push(input);
            stores.targetGate.release = () => resolve({});
          })
      },
      setReadPreference: {
        mutate: (input: unknown) =>
          new Promise((resolve) => {
            stores.readPrefCalls.push(input);
            stores.readPrefGate.release = () => resolve({});
          })
      },
      execute: {
        mutate: async (input: unknown) => {
          stores.execCalls.push(input);
          return { success: true };
        }
      },
      stopOperation: { mutate: async () => ({ stopped: true }) },
      // The add-favourite write persists the new title through this, fire-and-forget.
      updateTitle: { mutate: async () => ({}) },
      executePreview: {
        mutate: async (input: unknown) => {
          stores.previewCalls.push(input);
          return { success: true, result: [{ a: 1 }] };
        }
      }
    },
    // The query member also owns a ResultViewer `ctx.child`, whose
    // `getDefaultResultView` subscription fetches through this vanilla client at construction.
    uiState: { getDefaultResultView: { query: async () => null } }
  }
}));

/**
 * Construction counter: `defineController` returns `{ __olas, __factory }`; wrapping `__factory`
 * is the only way to observe a construction from outside, and the throw means an olas shape
 * change fails loudly rather than turning the case vacuous.
 */
vi.mock('@renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller', async () => {
  const actual = await vi.importActual<
    typeof import('@renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller')
  >('@renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller');
  const def = actual.queryToolbarController as unknown as Record<string, unknown>;
  const factory = def['__factory'];
  if (typeof factory !== 'function') {
    throw new Error('olas ControllerDef shape changed: no __factory to count constructions with');
  }
  return {
    ...actual,
    queryToolbarController: {
      ...def,
      __factory: (...args: unknown[]) => {
        stores.constructions.count++;
        return (factory as (...a: unknown[]) => unknown)(...args);
      }
    }
  };
});

import { QueryToolbar } from '@renderer/features/mongodbQuery/queryToolbar/index';

// A single-root test whose spies sit on the query objects: bind through the query's own helpers
// so those spies see the calls. The two-root behaviour of `bindFor` is proven in
// `rootQueries.client.test.ts` and the client-integration suite.
vi.mock('@renderer/data/queries/rootQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/data/queries/rootQueries')>()),
  bindFor: (_trpc: unknown, query: unknown) => query
}));

const CONNECTIONS = [
  { id: 'conn1', name: 'Test', color: '#123456', databases: [{ name: 'testdb' }] },
  { id: 'conn2', name: 'Other', databases: [{ name: 'otherdb' }] }
];

function baseTab(overrides: Partial<QueryTab> = {}): QueryTab {
  return {
    id: 'tab1',
    type: 'query',
    title: 'Test Query',
    connectionId: 'conn1',
    dbName: 'testdb',
    order: 0,
    active: true,
    code: 'db.collection("test").find()',
    ...overrides
  } as QueryTab;
}

beforeEach(() => {
  stores.connections.current = CONNECTIONS;
  stores.replica.current = null;
  stores.execCalls = [];
  stores.previewCalls = [];
  stores.addCalls = [];
  stores.explainSetData = [];
  stores.tabRecord.current = baseTab();
  stores.shell.current = {
    version: 1,
    activePanelId: 'p1',
    windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds: ['tab1'], activeTabId: 'tab1' } },
    tabMeta: { tab1: { type: 'query', title: 'Test Query', connectionId: 'conn1' } }
  };
  // Capture the olas tab-body writes (the explain result `applyExplainResult` performs, and the
  // two dropdown `onMutate` patches) while STILL applying them for real: the record-change cases
  // below drive the toolbar's record through this handle, so a no-op spy would freeze it. All
  // three are canonical `write`s.
  const realWrite = tabGetQuery.write.bind(tabGetQuery);
  vi.spyOn(tabGetQuery, 'write').mockImplementation(((...args: unknown[]) => {
    stores.explainSetData.push({ input: args[0], updater: args[1] });
    (realWrite as (...a: unknown[]) => unknown)(...args);
  }) as never);
  stores.updateTargetCalls = [];
  stores.readPrefCalls = [];
  stores.syncCalls = [];
  stores.targetGate.release = () => {};
  stores.readPrefGate.release = () => {};
  stores.syncGate.release = () => {};
  stores.constructions.count = 0;
  deleteStoredEditorMode('tab1'); // editorModeStore is a shared Map — reset the mode seam
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
  registerConfirmService({ ask: async () => true });
  registerTipsService({ show: () => {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderToolbar(tab: QueryTab = baseTab()) {
  // The toolbar ATTACHES (via `useTabMember`) to the query member the root's collection owns,
  // built from `getShellQuery`. The MEMBER fetches the record (from `tabGetQuery`), and it reaches
  // the toolbar via the member's handed-down `record`. `waitForIdle` drains getShell, then the
  // member constructs, then its tab.get fetch settles, then the `useTabMember` re-render attaches
  // the view.
  stores.tabRecord.current = tab;
  const harness = testHarness();
  const view = render(<QueryToolbar tabId={tab.id} />, { wrapper: harness.wrapper });
  await act(async () => {
    await harness.root.waitForIdle();
  });
  return { view, harness };
}

/** Change the toolbar's record the way the real app does — through `tabGetQuery`. */
async function setRecord(tab: QueryTab) {
  await act(async () => {
    tabGetQuery.setData(tab.id, () => tab);
  });
}

describe('QueryToolbar bridge — the tab record', () => {
  it('enables Run once the tab record (with a connection + database) resolves from tab.get', async () => {
    // The toolbar shell always renders, so a mere presence check would be vacuous. The record read
    // from `tabGetQuery` is what gives the controller a connectionId + dbName, which makes
    // `isExecuteDisabled` false. Without the controller's `createQuery(ctx, tabGetQuery)`, the
    // record stays `undefined` and Run is disabled.
    await renderToolbar();
    expect(screen.getByTestId('query-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('query-run-btn')).not.toBeDisabled();
  });
});

describe('QueryToolbar bridge — the connections read', () => {
  it('enables the database selector once the connection list resolves', async () => {
    // The db selector is `disabled` when `databaseOptions.length === 0`. With conn1 (which has
    // `testdb`) it is enabled. Without the controller's `createQuery(ctx, connectionsQuery)`,
    // databaseOptions stays empty and the selector stays disabled. The data arrives through the
    // vanilla-client fetcher, not through a push.
    await renderToolbar();
    const dbSelector = screen.getByTestId('query-database-selector').querySelector('button')!;
    expect(dbSelector).not.toBeDisabled();
  });
});

describe('QueryToolbar bridge — the editorMode solo-mover', () => {
  it('presses the Builder toggle when editorMode flips (solo)', async () => {
    // Nothing else reads editorMode, so the toggle moves it alone. With `editorMode` dropped from
    // the memo deps, the object never re-mints and the toggle stays unpressed.
    await renderToolbar();
    const toggle = screen.getByTestId('query-mode-builder');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(screen.getByTestId('query-mode-builder')).toHaveAttribute('aria-pressed', 'true');
    await act(async () => {
      fireEvent.click(screen.getByTestId('query-mode-builder'));
    });
    expect(screen.getByTestId('query-mode-builder')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('QueryToolbar bridge — the isExecuting fast-path solo-mover', () => {
  it('shows Stop the instant the bus fires, before any server push', async () => {
    // Empty-code tab: `isExplainDisabled` is already true via `!hasCode` (dedupes), and
    // `isExecuteDisabled` never reads `isExecuting`, so the bus fast-path moves ONLY
    // `isExecuting`: the Run to Stop swap. The case fails with `isExecuting` dropped from the memo
    // deps.
    const { harness } = await renderToolbar(baseTab({ code: '' }));
    expect(screen.getByTestId('query-run-btn')).toBeInTheDocument();
    await act(async () => {
      harness.events.queryExecuteStart.emit({ tabId: 'tab1', operationId: 'external' });
    });
    expect(screen.getByTestId('query-stop-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('query-run-btn')).toBeNull();
  });
});

describe('QueryToolbar bridge — the favoriteId solo-mover', () => {
  it('swaps the save button for the remove+sync pair when favoriteId arrives', async () => {
    // A `tabGetQuery` record change adding only `favoriteId` moves only its deduping computed. With
    // `favoriteId` dropped from the memo deps the save button never gives way. The controller is
    // NOT remounted: the record signal moves in place.
    await renderToolbar(baseTab());
    expect(screen.getByTestId('query-favorite-btn')).toBeInTheDocument();
    // The record change lands through `tabGetQuery` (the same entry the editor reads),
    // moving only `favoriteId` (the deduping tab-computeds keep everything else put).
    await setRecord(baseTab({ favoriteId: 'fav1' }));
    expect(screen.getByTestId('query-favorite-remove-btn')).toBeInTheDocument();
    expect(screen.getByTestId('query-favorite-sync-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('query-favorite-btn')).toBeNull();
  });
});

describe('QueryToolbar bridge — the debloater flip (deps.features live value)', () => {
  it('removes the Explain button when the feature is hidden after construction', async () => {
    // `toolbarVisible` reads `deps.features.isVisible` inside a computed; hiding `explain` AFTER
    // construction must re-mint the memo (both dividers dedupe: neither references explain). The
    // case fails with `toolbarVisible` dropped from the memo deps.
    await renderToolbar();
    expect(screen.getByTestId('query-explain-btn')).toBeInTheDocument();
    await act(async () => {
      publishFeatureVisibility({ 'editor.explain': false });
    });
    expect(screen.queryByTestId('query-explain-btn')).toBeNull();
  });
});

describe('QueryToolbar bridge — a disabled Explain keeps its reason', () => {
  it('gives the button the reason as its title and its description, and a stable name', async () => {
    await renderToolbar(baseTab({ code: '' }));
    const explain = screen.getByTestId('query-explain-btn');
    expect(explain).toBeDisabled();
    expect(explain).toHaveAttribute('title', 'The editor holds no code');
    expect(explain).toHaveAccessibleName('Explain');
    expect(explain).toHaveAccessibleDescription('The editor holds no code');
  });

  it('shows the plain explain title while the button is on', async () => {
    await renderToolbar();
    const explain = screen.getByTestId('query-explain-btn');
    expect(explain).toBeEnabled();
    expect(explain.getAttribute('title')).toMatch(/^Run explain plan/);
  });
});

// Settlement solo-movers: a pending flag whose mutate-time flip co-moves with real work but
// whose SETTLE-time flip moves ALONE. The held mocks release the settle in its own React commit
// with the tab record identity-STABLE across it, because React batching a release with adjacent
// data is exactly what hides an ungated dep otherwise.

describe('QueryToolbar bridge — the read-preference write keeps its dropdown live', () => {
  it('shows the patched value immediately and never disables the dropdown', async () => {
    // The `isReadPreferencePending` flag does not drive the dropdown's `disabled`: a dropdown at
    // 35% opacity for one local round-trip made the toolbar blink. So the optimistic patch reaches
    // the trigger while the write is still held, and the control stays usable the whole way
    // through. The flag itself is covered at the controller layer.
    stores.replica.current = { setName: 'rs0', members: [] };
    await renderToolbar();
    await act(async () => {}); // replica subscription settles → the dropdown appears

    // The read-pref Dropdown's trigger shows its placeholder 'Primary' (value is '').
    await act(async () => {
      fireEvent.click(screen.getByText('Primary').closest('button')!); // open
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Secondary')); // select → run → held
    });
    expect(stores.readPrefCalls).toEqual([{ id: 'tab1', readPreference: 'secondary' }]);
    // The trigger shows the patched value: the `onMutate` write reached `tabGetQuery`, through the
    // query member's record, before the held procedure settled.
    expect(screen.getByText('Secondary').closest('button')!).not.toBeDisabled();

    await act(async () => {
      stores.readPrefGate.release();
    });
    expect(screen.getByText('Secondary').closest('button')!).not.toBeDisabled();
  });
});

describe('QueryToolbar bridge — the isSyncingFavorite settlement solo-mover', () => {
  it('re-enables the sync button when the held sync settles (solo)', async () => {
    // `useSyncFavoriteFromTab` invalidates only `favoriteQueries.getAll` and the sidebar favorites
    // section, never `workspace.get`, so `favoriteId` does not move at settle; ONLY the flag flips
    // (the sync button's disabled). The case fails with `isSyncingFavorite` dropped from the memo
    // deps.
    await renderToolbar(baseTab({ favoriteId: 'fav1' }));
    const syncBtn = () => screen.getByTestId('query-favorite-sync-btn');
    expect(syncBtn()).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(syncBtn()); // held mutateAsync → pending true in its own commit
    });
    expect(stores.syncCalls).toEqual([{ favoriteId: 'fav1', tabId: 'tab1' }]);
    expect(syncBtn()).toBeDisabled();

    await act(async () => {
      stores.syncGate.release(); // settle: ONLY isSyncingFavorite flips
    });
    expect(syncBtn()).not.toBeDisabled();
  });
});

describe('QueryToolbar bridge — the target write keeps the selectors live', () => {
  it('shows the patched connection immediately and never disables the selectors', async () => {
    // Switching to conn2 (which lacks testdb) sends dbName '': the empty-db branch. The
    // `isTargetChangePending` flag drives nothing in the view: disabling the selectors and dimming
    // Run made the toolbar blink on every connection change. So the controller's real `onMutate`
    // patch reaches both triggers while the procedure is still held, and neither control is taken
    // away from the user.
    await renderToolbar();
    const connTrigger = () =>
      screen.getByTestId('query-connection-selector').querySelector('button')!;
    await act(async () => {
      fireEvent.click(connTrigger());
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Other')); // updateTarget → held in flight
    });
    expect(stores.updateTargetCalls).toEqual([{ id: 'tab1', connectionId: 'conn2', dbName: '' }]);
    // The real `onMutate` patch landed in `tabGetQuery` and came back through the member's
    // record: the trigger reads conn2 while the held procedure is still in flight.
    expect(connTrigger()).toHaveTextContent('Other');
    expect(connTrigger()).not.toBeDisabled();

    await act(async () => {
      stores.targetGate.release();
    });
    expect(connTrigger()).not.toBeDisabled();
  });
});

describe('QueryToolbar bridge — the favorites command push', () => {
  it('calls the shared addFavorite wrapper when Save is clicked', async () => {
    // Save reaches the shared favourites write through the controller.
    await renderToolbar();
    await act(async () => {
      fireEvent.click(screen.getByTestId('query-favorite-btn'));
    });
    expect(stores.addCalls).toEqual([{ tabId: 'tab1', name: 'Test Query' }]);
  });
});

describe('QueryToolbar bridge — the updateTarget write', () => {
  it('calls tab.updateTarget when the connection is changed', async () => {
    // Open the connection dropdown and pick "Other" (conn2, which lacks testdb → dbName ''). The
    // whole path is under test: the view's onChange → the controller's mutation → `deps.trpc`, with
    // nothing mocked between the click and the vanilla client.
    await renderToolbar();
    await act(async () => {
      fireEvent.click(screen.getByTestId('query-connection-selector').querySelector('button')!);
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Other'));
    });
    expect(stores.updateTargetCalls).toEqual([{ id: 'tab1', connectionId: 'conn2', dbName: '' }]);
  });
});

describe('QueryToolbar bridge — the explain write', () => {
  it('writes the explain result through the olas tabGetQuery handle', async () => {
    // The controller's own write, not a pushed command. This case keeps only the end-to-end claim:
    // click Explain, the preview runs, the tab entry is written by id. The write's CONTENT (both
    // branches, and the non-query guard) is asserted in the controller test.
    await renderToolbar();
    await act(async () => {
      fireEvent.click(screen.getByTestId('query-explain-btn'));
    });
    await act(async () => {}); // flush the awaited preview
    expect(stores.previewCalls.length).toBe(1);
    expect(stores.explainSetData.length).toBe(1);
    expect(stores.explainSetData[0]).toMatchObject({ input: 'tab1' });
  });
});

describe('QueryToolbar bridge — the getReplicaSetStatus flip', () => {
  it('raises the read-preference dropdown once the olas subscription resolves a replica set', async () => {
    // The replica dropdown renders only when `hasReplicaSet && replicaOptions.length > 0`;
    // its placeholder is "Primary". With a replica-set status resolved through the olas
    // subscription (`deps.trpc.connectionTree.getReplicaSetStatus`), it appears.
    stores.replica.current = { setName: 'rs0', members: [] };
    await renderToolbar();
    await act(async () => {}); // let the subscription's fetch settle
    expect(screen.getByText('Primary')).toBeInTheDocument();
  });

  it('hides the read-preference dropdown when there is no replica set', async () => {
    stores.replica.current = null;
    await renderToolbar();
    await act(async () => {});
    expect(screen.queryByText('Primary')).toBeNull();
  });
});

describe('QueryToolbar bridge — StrictMode construction', () => {
  it('constructs the toolbar child ONCE regardless of StrictMode, and the survivor renders', async () => {
    // The toolbar controller is OWNED by the root's collection (built once in a ref, never
    // disposed) as a `ctx.child` of the query member, NOT by the React mount. So StrictMode's
    // double-mount of <QueryToolbar> does NOT double-construct it. Its lifetime is decoupled from
    // React, which lets a cross-panel move re-attach to the SAME instance (state survives).
    stores.tabRecord.current = baseTab();
    const harness = testHarness();
    render(
      <StrictMode>
        <OlasProvider root={harness.root}>
          <QueryToolbar tabId="tab1" />
        </OlasProvider>
      </StrictMode>
    );
    await act(async () => {
      await harness.root.waitForIdle();
    });
    expect(stores.constructions.count, 'the collection constructs the toolbar child once').toBe(1);
    expect(screen.getByTestId('query-run-btn')).toBeInTheDocument();
  });
});
