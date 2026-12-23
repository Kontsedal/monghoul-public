/**
 * Rewritten for the olas controller: `createTestController` + one plain `deps` object,
 * where the hook's version needed eight `vi.mock`s (Toast, Tips, ConfirmModal, editor,
 * writeProtection, useContainerWidth, mutations, trpc-client). NO `vi.mock` here — the
 * real `checkWriteProtection` is a pure function imported from its Monaco-free path, the
 * event bus is the real `createAppEvents()`, and every UI/service seam is a plain fake.
 *
 * ## Where the 37 old assertions went (straight / moved / net-new)
 *
 * STRAIGHT (read a signal or call a handler on the controller object):
 *   initial state, connection/database options, the three handler-exists checks (now
 *   trivially true — they are always functions), favorite state, disabled state, responsive
 *   flags, onExecute/onStop/onExplain, onConnectionChange (all three branches + no-db),
 *   onDatabaseChange, onReadPreferenceChange, all four favorites cases, the derived-options
 *   pair, all three isExplainDisabled cases, hasReplicaSet/readPreference/hasCode.
 *
 * MOVED: the toolbar's own `editorModeSwitch` EMIT (old case 6) is now a per-site emit test
 *   over the real bus (trap 7 — `eventBus.client.test.ts` only guards the old `window` idiom). The
 *   responsive flags are now driven by the pushed `toolbarWidth` signal rather
 *   than a mocked `useContainerWidth`, so the width logic (`hideDateHelper`/`hideSelectors`
 *   at their breakpoints, `showExecuteDivider`) is testable here where the hook could only
 *   assert the mock's constant.
 *
 * NET-NEW (olas seams the hook could not express, or the brief requires): the
 *   executing-fast-path DUAL channel (bus `queryExecuteStart`/`Complete` vs the
 *   authoritative `tab.result.executing`, trap 13), the `saveFavoriteHotkey` routing on
 *   `favoriteId` (both branches), the `deps.features` flip-after-construction, and
 *   the write-protection confirm gate (real `checkWriteProtection`, `deps.confirm.ask`).
 *
 * All fixtures are module constants (the OOM identity rule).
 */

import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  publishReviewedTabs,
  UNDER_REVIEW_RUN_HINT,
  UNDER_REVIEW_TARGET_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import { queryToolbarController } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { CommandPort } from '@renderer/workspace/providers/commandPort';
import { UNAVAILABLE } from '@renderer/workspace/providers/runSubmissions';
import type { ConnectionData } from '@shared/connectionTypes';
import type { EditorSelection } from '@shared/query/querySelection';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listingFrom } from '../../../../../../.storybook/fixtures/catalogFromTree';

/**
 * The toolbar is a `ctx.child` of the query member and reads its record from
 * the HANDED-DOWN `record` signal, NOT its own `createQuery(ctx, tabGetQuery)`. So the test
 * hands the controller a `recordSignal` as a prop and drives it via `setRecord(...)` — the
 * query member's `record` moving is exactly a `tabGetQuery` change reaching the child.
 */

// Module-constant fixtures (identity-stable — trap 2).
/** A profile with v1's nested tree, which `listingFrom` reads. */
type TreeConnection = ConnectionData & { databases: { name: string }[] };

const CONNECTIONS = [
  {
    id: 'conn1',
    name: 'Test',
    color: '#123456',
    databases: [{ name: 'testdb' }],
    writeProtection: { enabled: false }
  },
  {
    id: 'conn2',
    name: 'Other',
    databases: [{ name: 'otherdb' }],
    writeProtection: { enabled: false }
  }
] as unknown as TreeConnection[];

/** A connection that protects everything (writeProtection.enabled, no specific lists). */
const PROTECTED_CONNECTIONS = [
  {
    id: 'conn1',
    name: 'Prod',
    databases: [{ name: 'testdb' }],
    writeProtection: { enabled: true }
  }
] as unknown as ConnectionData[];

const TAB: QueryTab = {
  id: 'tab1',
  type: 'query',
  title: 'Test Query',
  connectionId: 'conn1',
  dbName: 'testdb',
  order: 0,
  active: true,
  code: 'db.collection("test").find()'
} as QueryTab;

const DESTRUCTIVE_CODE = 'db.collection("test").deleteMany({})';

function makeDeps() {
  // The favourites spies live with the deps now (they are procedures, not pushed commands).
  const addFavorite = vi.fn(async (_i: unknown) => ({ id: 'fav-new', name: 'Fav' }));
  const syncFavorite = vi.fn(async (_i: unknown) => ({}));
  const removeFavorite = vi.fn(async (_i: unknown) => ({ tabIds: [] as string[] }));
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const confirmAsk = vi.fn(async (_o: unknown) => true);
  const tipsShow = vi.fn();
  const setMode = vi.fn();
  const featureVisibility = signal<Record<string, boolean>>({});
  const editorCode = { current: undefined as string | undefined };
  /** The MongoDB editor's selection; `select` moves it, as the editor does. */
  const selection = {
    current: undefined as EditorSelection | undefined,
    listeners: new Set<(next: EditorSelection | undefined) => void>()
  };
  const select = (next: EditorSelection | undefined) => {
    selection.current = next;
    for (const listener of selection.listeners) listener(next);
  };

  const executeMutate = vi.fn(async (_v: unknown) => ({ success: true as const }));
  const stopMutate = vi.fn(async (_v: unknown) => ({ stopped: true }));
  const setCodeMutate = vi.fn(async (_v: unknown) => ({ status: 'saved', revision: 1 }));
  /**
   * The two dropdown writes (they were `setUpdateTarget` /
   * `setSetReadPreference` pushed fakes while they were rq mutations in the bridge). Held by
   * default is NOT wanted here: most cases only care that the procedure was called, so these
   * resolve, and the two settlement cases install their own held implementation.
   */
  const updateTargetMutate = vi.fn(async (_v: unknown) => ({}));
  const setReadPreferenceMutate = vi.fn(async (_v: unknown) => ({}));
  let previewResult: { success: boolean; result?: unknown; error?: string } = {
    success: true,
    result: [{ a: 1 }]
  };
  let previewRejects: string | null = null;
  const executePreviewMutate = vi.fn(async (_v: unknown) => {
    if (previewRejects) throw new Error(previewRejects);
    return previewResult;
  });
  const replicaQuery = { current: null as unknown };
  const events = createAppEvents();

  const deps = {
    trpc: {
      tab: {
        // The toolbar reads the handed-down `record` signal and does not subscribe `tab.get`, so no
        // `tab.get` fetcher is needed here.
        execute: { mutate: executeMutate },
        stopOperation: { mutate: stopMutate },
        // The window's code lane saves through this.
        setCode: { mutate: setCodeMutate },
        executePreview: { mutate: executePreviewMutate },
        updateTarget: { mutate: updateTargetMutate },
        setReadPreference: { mutate: setReadPreferenceMutate },
        // The add-favourite write persists the new title through this, fire-and-forget.
        updateTitle: { mutate: vi.fn(async () => ({})) }
      },
      /**
       * The three favourites writes are shared module functions
       * taking `ctx.deps.trpc` (`data/writes/favorites.ts`), so they are driven here rather
       * than through the retired `setAddFavorite` / `setSyncFavorite` / `setRemoveFavorite`
       * command pushes. `tab.updateTitle` is the fire-and-forget title persist inside the
       * add write.
       */
      favoriteQueries: {
        addFromTab: { mutate: addFavorite },
        syncFromTab: { mutate: syncFavorite },
        remove: { mutate: removeFavorite }
      },
      connectionTree: {
        getReplicaSetStatus: { query: async (_i: unknown) => replicaQuery.current }
      },
      // `profilesQuery` is olas-owned and subscribed by this controller. Never-resolving:
      // `setup` seeds it synchronously through `setData`.
      providerProfiles: {
        list: { query: () => new Promise<never>(() => {}) },
        get: { query: () => new Promise<never>(() => {}) }
      },
      // Each profile's cached databases listing. Never-resolving for the same
      // reason: `setup` seeds each listing through `setData`.
      providerCatalog: { listChildren: { query: () => new Promise<never>(() => {}) } }
    },
    events,
    // The window's save lanes and Run action, over these fakes.
    commands: fakeCommands(() => deps),
    toast,
    confirm: { ask: confirmAsk },
    tips: { show: tipsShow },
    features: {
      isVisible: (id: string) => featureVisibility.value[id] !== false,
      setVisible: vi.fn()
    },
    editorBuffer: {
      getMode: () => 'code' as const,
      setMode,
      getCode: () => editorCode.current,
      querySelection: () => selection.current,
      onQuerySelection: (_tabId: string, listener: (next: EditorSelection | undefined) => void) => {
        selection.listeners.add(listener);
        return () => selection.listeners.delete(listener);
      }
    },
    now: () => 1000,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  } as unknown as Record<string, unknown>;

  return {
    deps,
    toast,
    confirmAsk,
    tipsShow,
    setMode,
    featureVisibility,
    editorCode,
    select,
    executeMutate,
    stopMutate,
    setCodeMutate,
    executePreviewMutate,
    updateTargetMutate,
    setReadPreferenceMutate,
    replicaQuery,
    addFavorite,
    syncFavorite,
    removeFavorite,
    setPreviewResult: (r: { success: boolean; result?: unknown; error?: string }) => {
      previewResult = r;
    },
    failPreview: (message: string | null) => {
      previewRejects = message;
    },
    events
  };
}

/** Each connection's cached databases listing, read off the nested fixture. */
function seedListings(connections: ConnectionData[]) {
  for (const connection of connections) {
    catalogListQuery.setData(
      connection.id,
      null,
      () => listingFrom(connections, { connectionId: connection.id, parent: null }) as never
    );
  }
}

/** Construct and push the standard inputs + command fakes. */
function setup(tab: QueryTab = TAB, connections: ConnectionData[] = CONNECTIONS) {
  const h = makeDeps();
  // The record is HANDED DOWN as a signal, seeded with the initial tab; `setRecord`
  // drives a change (a `tabGetQuery` update reaching the query member's `record`).
  const recordSignal = signal<QueryTab | null>(tab);
  // What the EDITOR holds, pushed down by the query member on every keystroke. `null` means
  // "nothing newer than the record" — see the prop's own note.
  const liveCode = signal<string | null>(null);
  // The parent's "the tab's profile is gone".
  const connectionUnavailable = signal(false);
  // The Run action reads the record through `tab.get`.
  (h.deps['trpc'] as { tab: Record<string, unknown> }).tab['get'] = {
    query: vi.fn(async () => recordSignal.peek())
  };
  const c = createTestController(queryToolbarController, {
    deps: h.deps as never,
    props: { tabId: 'tab1', record: recordSignal, liveCode, connectionUnavailable }
  });
  const setRecord = (t: QueryTab | null) => recordSignal.set(t);
  const type = (code: string | null) => liveCode.set(code);
  // The connection list is this controller's own subscription now — seeded through the
  // shared cache after construction, since a module-scope `setData` fans out to bound clients.
  profilesQuery.setData(() => connections as never);
  seedListings(connections);
  return { c, ...h, setRecord, type, connectionUnavailable };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/**
 * Every cache write the controller performs — the explain result and the two dropdown
 * `onMutate` patches (all three moved in from the bridge) — goes through
 * the module-level `tabGetQuery.write` handle. This captures them, and applying a captured
 * updater to a record is how their CONTENT is asserted: the bridge test could only see THAT a
 * write happened, since the write's body lived in the bridge it was testing.
 */
let writes: { id: unknown; apply: (prev: unknown) => unknown }[] = [];

describe('queryToolbarController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writes = [];
    vi.spyOn(tabGetQuery, 'write').mockImplementation(((id: unknown, updater: unknown) => {
      writes.push({ id, apply: updater as (prev: unknown) => unknown });
    }) as never);
  });

  afterEach(() => vi.restoreAllMocks());

  it('initializes with correct state', () => {
    const { c } = setup();
    expect(c.api.isExecuting.value).toBe(false);
    expect(c.api.isExplaining.value).toBe(false);
    expect(c.api.editorMode.value).toBe('code');
    c.dispose();
  });

  it('seeds editorMode from the editor buffer', () => {
    const h = makeDeps();
    (h.deps as { editorBuffer: { getMode: () => string } }).editorBuffer.getMode = () => 'builder';
    const c = createTestController(queryToolbarController, {
      deps: h.deps as never,
      props: {
        tabId: 'tab1',
        record: signal<QueryTab | null>(null),
        liveCode: signal(null),
        connectionUnavailable: signal(false)
      }
    });
    expect(c.api.editorMode.value).toBe('builder');
    c.dispose();
  });

  it('exposes connection and database options', () => {
    const { c } = setup();
    expect(c.api.connectionOptions.value.length).toBeGreaterThan(0);
    expect(c.api.connectionOptions.value[0]!.value).toBe('conn1');
    c.dispose();
  });

  it('has execute/explain/stop handlers', () => {
    const { c } = setup();
    expect(typeof c.api.onExecute).toBe('function');
    expect(typeof c.api.onExplain).toBe('function');
    expect(typeof c.api.onStop).toBe('function');
    c.dispose();
  });

  it('exposes favorite state', () => {
    const { c } = setup();
    expect(c.api.favoriteId.value).toBeUndefined();
    expect(c.api.hasCode.value).toBe(true);
    expect(typeof c.api.onSaveFavorite).toBe('function');
    c.dispose();
  });

  it('a selection says Run selection and runs; one of only comments turns Run off', async () => {
    const { c, select, executeMutate, setMode } = setup({
      ...TAB,
      code: '// all\ndb.collection("test").find()'
    });
    expect(c.api.runLabel.value).toBe('Run');
    expect(c.api.runTitle.value).toBe('Run the query');
    select({ startUtf16: 7, endUtf16: 35, text: 'db.collection("test").find()' });
    expect(c.api.runLabel.value).toBe('Run selection');
    expect(c.api.runTitle.value).toBe('Run the selected code');
    expect(c.api.isExecuteDisabled.value).toBe(false);
    await c.api.onExecute();
    expect(executeMutate.mock.calls[0]?.[0]).toMatchObject({
      selection: { startUtf16: 7, endUtf16: 35, text: 'db.collection("test").find()' }
    });
    // A selection the saved code does not hold at its place: Run is off.
    select({ startUtf16: 7, endUtf16: 35, text: 'db.collection("other").find()' });
    expect(c.api.isExecuteDisabled.value).toBe(true);
    expect(c.api.runTitle.value).toMatch(/does not match the saved query/);
    // Several selections: Run takes none of them, and its title says why.
    select({ startUtf16: 7, endUtf16: 35, text: 'db.collection("test").find()', several: true });
    expect(c.api.runLabel.value).toBe('Run selection');
    expect(c.api.isExecuteDisabled.value).toBe(true);
    expect(c.api.runTitle.value).toMatch(/Run takes one selection/);
    select({ startUtf16: 0, endUtf16: 6, text: '// all' });
    expect(c.api.runLabel.value).toBe('Run');
    expect(c.api.runTitle.value).toBe('The selection holds no code');
    expect(c.api.isExecuteDisabled.value).toBe(true);
    // The builder runs its stages: the code's selection does not count.
    select({ startUtf16: 7, endUtf16: 35, text: 'db.collection("test").find()' });
    c.api.onEditorModeSelect('builder');
    expect(setMode).toHaveBeenCalled();
    expect(c.api.runLabel.value).toBe('Run');
    select(undefined);
    c.api.onEditorModeSelect('code');
    expect(c.api.runLabel.value).toBe('Run');
    c.dispose();
  });

  it('reports disabled state correctly', () => {
    const { c } = setup();
    expect(c.api.isExecuteDisabled.value).toBe(false);
    expect(c.api.isStopPending.value).toBe(false);
    c.dispose();
  });

  it('turns Run and Explain off while the tab’s profile is gone', () => {
    const { c, connectionUnavailable } = setup();
    expect(c.api.isExplainDisabled.value).toBe(false);
    connectionUnavailable.set(true);
    expect(c.api.isExecuteDisabled.value).toBe(true);
    expect(c.api.isExplainDisabled.value).toBe(true);
    c.dispose();
  });

  it('responsive flags default to false at width 0 / not small', () => {
    const { c } = setup();
    expect(c.api.hideLabels.value).toBe(false);
    expect(c.api.hideSelectors.value).toBe(false);
    expect(c.api.hideDateHelper.value).toBe(false);
    c.dispose();
  });

  /**
   * The gates are ADDED UP from the parts in the row now, not read off three constants. The
   * numbers a bare fixture lands on are in `queryToolbar.widths.client.test.ts`; this pins that the
   * controller sheds in the right ORDER.
   */
  it('derives responsive gates from the pushed width, cheapest part first', () => {
    const { c } = setup();

    // Wide: nothing is shed.
    c.api.setToolbarWidth(900);
    expect(c.api.hideLabels.value).toBe(false);
    expect(c.api.hideDateHelper.value).toBe(false);
    expect(c.api.hideSelectors.value).toBe(false);

    // Narrowing sheds labels before the date helper, and the date helper before the selectors,
    // because a label has a `title` and an icon behind it and a connection name has neither.
    const shed: string[] = [];
    for (let w = 900; w >= 100; w -= 10) {
      c.api.setToolbarWidth(w);
      if (c.api.hideLabels.value && !shed.includes('labels')) shed.push('labels');
      if (c.api.hideDateHelper.value && !shed.includes('dateHelper')) shed.push('dateHelper');
      if (c.api.hideSelectors.value && !shed.includes('selectors')) shed.push('selectors');
    }
    expect(shed).toEqual(['labels', 'dateHelper', 'selectors']);
    c.dispose();
  });

  // Editor mode toggle + the per-site emit (trap 7).
  it('toggles editor mode, persists it, and emits editorModeSwitch', () => {
    const { c, setMode, events } = setup();
    const seen: Array<{ tabId: string; mode: string }> = [];
    events.editorModeSwitch.on((p) => seen.push(p));

    expect(c.api.editorMode.value).toBe('code');
    c.api.onToggleEditorMode();
    expect(c.api.editorMode.value).toBe('builder');
    expect(setMode).toHaveBeenLastCalledWith('tab1', 'builder');
    expect(seen).toEqual([{ tabId: 'tab1', mode: 'builder' }]);

    c.api.onToggleEditorMode();
    expect(c.api.editorMode.value).toBe('code');
    expect(seen).toEqual([
      { tabId: 'tab1', mode: 'builder' },
      { tabId: 'tab1', mode: 'code' }
    ]);
    c.dispose();
  });

  it('mirrors a foreign editorModeSwitch into the label', () => {
    const { c, events } = setup();
    events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
    expect(c.api.editorMode.value).toBe('builder');
    // A different tab's switch is ignored.
    events.editorModeSwitch.emit({ tabId: 'other', mode: 'code' });
    expect(c.api.editorMode.value).toBe('builder');
    c.dispose();
  });

  it('onExecute runs the execute mutation with the tab id', async () => {
    const { c, executeMutate } = setup();
    await c.api.onExecute();
    expect(executeMutate).toHaveBeenCalledWith(expect.objectContaining({ id: 'tab1' }));
    c.dispose();
  });

  it('a code save that failed stops the Run with a toast, and runs nothing', async () => {
    const { c, deps, executeMutate, setCodeMutate, toast } = setup();
    setCodeMutate.mockRejectedValue(new Error('disk full'));
    (deps['commands'] as CommandPort).saveLanes().submitCode('tab1', 'db.typed.find()');
    await c.api.onExecute();
    expect(toast.error).toHaveBeenCalledWith('The query was not run', {
      detail: 'The query could not be saved'
    });
    expect(executeMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onExecute does nothing when the tab has no database', async () => {
    const { c, executeMutate } = setup({ ...TAB, dbName: '' } as QueryTab);
    expect(c.api.isExecuteDisabled.value).toBe(true);
    await c.api.onExecute();
    expect(executeMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onExecute confirms before a destructive query on a write-protected connection', async () => {
    const { c, confirmAsk, executeMutate } = setup(
      { ...TAB, code: DESTRUCTIVE_CODE } as QueryTab,
      PROTECTED_CONNECTIONS
    );
    await c.api.onExecute();
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Write-Protected Connection', variant: 'danger' })
    );
    // The confirm travels as the digest of what it showed.
    const digest = await writeConfirmationDigest({
      connectionId: 'conn1',
      configRevision: 1,
      database: 'testdb',
      code: DESTRUCTIVE_CODE
    });
    expect(executeMutate).toHaveBeenCalledWith(
      expect.objectContaining({ confirmedWrite: { digest } })
    );
    expect(executeMutate.mock.calls[0]?.[0]).not.toHaveProperty('bypassWriteProtection');
    c.dispose();
  });

  it('onExecute aborts when the write-protection confirm is declined', async () => {
    const { c, confirmAsk, executeMutate } = setup(
      { ...TAB, code: DESTRUCTIVE_CODE } as QueryTab,
      PROTECTED_CONNECTIONS
    );
    confirmAsk.mockResolvedValueOnce(false);
    await c.api.onExecute();
    expect(executeMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onExecute reads the live editor buffer for the write-protection check', async () => {
    const { c, editorCode, confirmAsk } = setup(
      { ...TAB, code: 'db.collection("test").find()' } as QueryTab,
      PROTECTED_CONNECTIONS
    );
    // The persisted tab.code is a safe find(), but the live buffer has a destructive op. The
    // confirm reads `getEditorCode(tab.id) ?? tab.code`, so it must fire off the buffer.
    editorCode.current = DESTRUCTIVE_CODE;
    await c.api.onExecute();
    expect(confirmAsk).toHaveBeenCalled();
    c.dispose();
  });

  it('Run is disabled while the tab runs, and Stop shows pending while its Stop is on the wire', async () => {
    const { c, executeMutate, stopMutate } = setup();
    executeMutate.mockImplementationOnce(() => new Promise(() => {}));
    let stopped: () => void = () => {};
    stopMutate.mockImplementationOnce(
      () => new Promise((resolve) => (stopped = () => resolve({ stopped: true })))
    );
    expect(c.api.isExecuteDisabled.value).toBe(false);
    void c.api.onExecute();
    await flush();
    expect(c.api.isExecuteDisabled.value).toBe(true);
    c.api.onStop();
    expect(c.api.isStopPending.value).toBe(true);
    stopped();
    await flush();
    c.dispose();
  });

  it('onStop does nothing when not executing', () => {
    const { c, stopMutate } = setup();
    c.api.onStop();
    expect(stopMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onStop stops the current operation and clears the fast-path flag', async () => {
    const { c, events, stopMutate } = setup();
    events.queryExecuteStart.emit({ tabId: 'tab1', operationId: 'op-9' });
    expect(c.api.isExecuting.value).toBe(true);
    c.api.onStop();
    expect(stopMutate).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'op-9' }));
    expect(c.api.isExecuting.value).toBe(false);
    c.dispose();
  });

  it('keeps Stop on the newer run when the run it replaced settles', async () => {
    // The shortcut started a second run on the tab, and the sidecar stopped this one. Its settle
    // must not clear the flag, or Stop would have no operation id while the newer run ran.
    const { c, events, executeMutate, stopMutate } = setup();
    let settle = () => {};
    executeMutate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = () => resolve({ success: true });
        })
    );
    const running = c.api.onExecute();
    await flush();
    events.queryExecuteStart.emit({ tabId: 'tab1', operationId: 'op-newer' });
    settle();
    await running;

    c.api.onStop();
    expect(stopMutate).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'op-newer' }));
    c.dispose();
  });

  // The executing fast-path DUAL channel (trap 13).
  it('flips isExecuting from the bus fast-path before the server push lands', () => {
    const { c, events } = setup();
    expect(c.api.isExecuting.value).toBe(false);
    events.queryExecuteStart.emit({ tabId: 'tab1' }); // toolbar/hotkey path, no operationId
    expect(c.api.isExecuting.value).toBe(true);
    events.queryExecuteComplete.emit({ tabId: 'tab1' });
    expect(c.api.isExecuting.value).toBe(false);
    c.dispose();
  });

  it('a refused Run gives Stop back to the run still going', async () => {
    const { c, events, executeMutate, stopMutate } = setup();
    events.queryExecuteStart.emit({ tabId: 'tab1', operationId: 'op-running' });
    executeMutate.mockRejectedValueOnce(new Error('Write protection blocked: deleteMany'));
    await c.api.onExecute();
    await flush();

    c.api.onStop();
    expect(stopMutate).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'op-running' }));
    c.dispose();
  });

  it('a completion that names another run keeps Stop on the run it follows', () => {
    const { c, events, stopMutate } = setup();
    events.queryExecuteStart.emit({ tabId: 'tab1', operationId: 'op-mine' });
    events.queryExecuteComplete.emit({ tabId: 'tab1', operationId: 'op-other' });
    expect(c.api.isExecuting.value).toBe(true);

    c.api.onStop();
    expect(stopMutate).toHaveBeenCalledWith(expect.objectContaining({ operationId: 'op-mine' }));
    c.dispose();
  });

  it('the completion of the run it follows clears Stop', () => {
    const { c, events } = setup();
    events.queryExecuteStart.emit({ tabId: 'tab1', operationId: 'op-mine' });
    events.queryExecuteComplete.emit({ tabId: 'tab1', operationId: 'op-mine' });
    expect(c.api.isExecuting.value).toBe(false);
    c.dispose();
  });

  it('the confirm digests the code the dialog showed, the editor buffer', async () => {
    const { c, editorCode, confirmAsk, executeMutate } = setup(
      { ...TAB, code: 'db.collection("test").find()' } as QueryTab,
      PROTECTED_CONNECTIONS
    );
    editorCode.current = DESTRUCTIVE_CODE;
    await c.api.onExecute();
    expect(confirmAsk).toHaveBeenCalled();
    const digest = await writeConfirmationDigest({
      connectionId: 'conn1',
      configRevision: 1,
      database: 'testdb',
      code: DESTRUCTIVE_CODE
    });
    expect(executeMutate.mock.calls[0]?.[0]).toMatchObject({ confirmedWrite: { digest } });
    c.dispose();
  });

  it("digests the confirm with the connection's current revision", async () => {
    const revised = [
      { ...PROTECTED_CONNECTIONS[0], configRevision: 2 }
    ] as unknown as ConnectionData[];
    const { c, executeMutate } = setup({ ...TAB, code: DESTRUCTIVE_CODE } as QueryTab, revised);
    await c.api.onExecute();
    const digest = await writeConfirmationDigest({
      connectionId: 'conn1',
      configRevision: 2,
      database: 'testdb',
      code: DESTRUCTIVE_CODE
    });
    expect(executeMutate.mock.calls[0]?.[0]).toMatchObject({ confirmedWrite: { digest } });
    c.dispose();
  });

  it('reconciles isExecuting from the authoritative tab.result.executing', () => {
    const { c, setRecord } = setup();
    expect(c.api.isExecuting.value).toBe(false);
    // Server push lands in tab.get with the operation still running — the fast path never
    // fired (missed event), so the OR keeps the Stop button up. Here the handed-down record
    // moves (exactly a `tabGetQuery` update reaching the query member's `record`).
    setRecord({ ...TAB, result: { executing: true } } as QueryTab);
    expect(c.api.isExecuting.value).toBe(true);
    c.dispose();
  });

  it('ignores execute-lifecycle events for other tabs', () => {
    const { c, events } = setup();
    events.queryExecuteStart.emit({ tabId: 'other', operationId: 'x' });
    expect(c.api.isExecuting.value).toBe(false);
    c.dispose();
  });

  // Explain (the tab-body write lives in the controller).
  it('asks for Execution stats, and for the verbosity the Explain menu chose', async () => {
    const { c, executePreviewMutate } = setup();
    expect(c.api.explainVerbosity.value).toBe('executionStats');
    await c.api.onExplain();
    expect(executePreviewMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ explain: true, explainVerbosity: 'executionStats' }),
      expect.anything()
    );
    c.api.onChooseExplain({ mode: 'estimate', options: ['queryPlanner'] });
    await c.api.onExplain();
    expect(executePreviewMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ explain: true, explainVerbosity: 'queryPlanner' }),
      expect.anything()
    );
    c.dispose();
  });

  it('onExplain executes a preview and writes the success result into tab.get', async () => {
    const { c, executePreviewMutate } = setup();
    await c.api.onExplain();
    expect(executePreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'conn1', dbName: 'testdb', explain: true }),
      expect.anything()
    );
    // The write itself, keyed by the bare tab id, and its CONTENT: the result value, the
    // client-measured time (`deps.now()` is constant here, so 0), and the two clears.
    expect(writes.length).toBe(1);
    expect(writes[0]!.id).toBe('tab1');
    expect(writes[0]!.apply(TAB)).toMatchObject({
      result: { value: [{ a: 1 }], executionTimeMs: 0, executing: false, error: undefined }
    });
    expect(c.api.isExplaining.value).toBe(false);
    c.dispose();
  });

  it("the explain write drops the run's badge, count and paging: they are another run's", async () => {
    const { c } = setup();
    await c.api.onExplain();
    // The user's screenshot: "100 results · 22ms · IXSCAN _id_" over a plan that returned 0.
    const ran = {
      ...TAB,
      result: {
        value: [{ d: 2 }],
        explainStats: { nReturned: 100, planSummary: 'IXSCAN', indexName: '_id_' },
        connectionTimeMs: 4,
        hasMore: true
      }
    };
    const written = writes[0]!.apply(ran) as { result: Record<string, unknown> };
    expect(written.result['explainStats']).toBeUndefined();
    expect(written.result['connectionTimeMs']).toBeUndefined();
    expect(written.result['hasMore']).toBeUndefined();
    c.dispose();
  });

  it("the explain write drops the run's exact types: they describe another value", async () => {
    const { c } = setup();
    await c.api.onExplain();
    const marked = {
      ...TAB,
      result: { value: [{ d: 2 }], exactTypes: [{ path: [0, 'd'], type: 'double' }] }
    };
    const written = writes[0]!.apply(marked) as { result: Record<string, unknown> };
    expect(written.result['exactTypes']).toBeUndefined();
    c.dispose();
  });

  it('onExplain writes the error result from the server, clearing the stale value', async () => {
    const { c, setPreviewResult } = setup();
    setPreviewResult({ success: false, error: 'Syntax error' });
    await c.api.onExplain();
    expect(writes.length).toBe(1);
    // The failure branch blanks `value` — a previous run's rows must not sit under an error.
    expect(writes[0]!.apply({ ...TAB, result: { value: [{ stale: true }] } })).toMatchObject({
      result: { value: undefined, error: 'Syntax error', executing: false }
    });
    expect(c.api.isExplaining.value).toBe(false);
    c.dispose();
  });

  it('onExplain toasts "Explain failed" on a rejection and writes nothing', async () => {
    const { c, failPreview, toast } = setup();
    failPreview('Connection lost');
    await c.api.onExplain();
    expect(toast.error).toHaveBeenCalledWith('Explain failed', { detail: 'Connection lost' });
    expect(writes.length).toBe(0);
    expect(c.api.isExplaining.value).toBe(false);
    c.dispose();
  });

  it('the explain write leaves a non-query record untouched', async () => {
    // The `oldTab?.type !== 'query'` guard: the entry is keyed by tab id and a markdown tab's
    // body has no `result`, so the updater must return it unchanged rather than grow one.
    const { c } = setup();
    await c.api.onExplain();
    const markdown = { id: 'tab1', type: 'markdown', title: 'Notes' };
    expect(writes[0]!.apply(markdown)).toBe(markdown);
    expect(writes[0]!.apply(undefined)).toBe(undefined);
    c.dispose();
  });

  it('onExplain does nothing when code is empty', async () => {
    const { c, executePreviewMutate } = setup({ ...TAB, code: '   ' } as QueryTab);
    await c.api.onExplain();
    expect(executePreviewMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onExplain sends the LIVE buffer, not the stored code', async () => {
    // The enable gate reads the buffer (`hasCode` off `currentCode`), so the button lit up on the
    // first keystroke of a fresh tab and then explained the stored text — stale, or empty.
    const { c, editorCode, executePreviewMutate } = setup();
    editorCode.current = 'db.orders.find({ typed: true })';
    await c.api.onExplain();
    expect(executePreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'db.orders.find({ typed: true })', explain: true }),
      expect.anything()
    );
    c.dispose();
  });

  it('onExplain runs off the buffer even when the record has no code yet', async () => {
    const { c, editorCode, executePreviewMutate } = setup({ ...TAB, code: '' } as QueryTab);
    editorCode.current = 'db.orders.find()';
    await c.api.onExplain();
    expect(executePreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'db.orders.find()' }),
      expect.anything()
    );
    c.dispose();
  });

  it('onExecute waits for the pending code write before running', async () => {
    // `tab.execute` reads the code off the STORED tab, so a Run fired inside a keystroke's round
    // trip ran the previous text while the protection check on the same click read the buffer.
    const { c, deps, setCodeMutate, executeMutate } = setup();
    let land: () => void = () => {};
    setCodeMutate.mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({ status: 'saved', revision: 1 })))
    );
    (deps['commands'] as CommandPort).saveLanes().submitCode('tab1', 'db.typed.find()');
    const running = c.api.onExecute();
    await flush();
    expect(executeMutate).not.toHaveBeenCalled();
    land();
    await running;
    expect(executeMutate).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('isExplainDisabled when no code / no connection / no database', () => {
    // One root at a time: `setup()` seeds shared queries through unbound helpers, which olas 1.x
    // refuses while an earlier root that touched them is still alive.
    const cases: Array<[QueryTab | undefined, boolean]> = [
      [{ ...TAB, code: '   ' } as QueryTab, true],
      [{ ...TAB, connectionId: '' } as QueryTab, true],
      [{ ...TAB, dbName: '' } as QueryTab, true],
      [undefined, false]
    ];
    for (const [index, [tab, disabled]] of cases.entries()) {
      const { c } = setup(tab);
      expect(c.api.isExplainDisabled.value, `case ${index}`).toBe(disabled);
      c.dispose();
    }
  });

  /**
   * A greyed Explain says why, one text per cause. The gate and the title come from one computed,
   * so each case asserts both.
   */
  describe('the Explain title says why it is off', () => {
    const OFF_FOR: Array<[string, Partial<QueryTab>, string]> = [
      ['no code', { code: '   ' }, 'The editor holds no code'],
      ['no connection', { connectionId: '' }, 'Pick a connection first'],
      ['no database', { dbName: '' }, 'Pick a database first']
    ];

    it('is undefined while Explain is on, so the button keeps its own title', () => {
      const { c } = setup();
      expect(c.api.isExplainDisabled.value).toBe(false);
      expect(c.api.explainTitle.value).toBeUndefined();
      c.dispose();
    });

    for (const [cause, patch, words] of OFF_FOR) {
      it(`says "${words}" for ${cause}`, () => {
        const { c } = setup({ ...TAB, ...patch } as QueryTab);
        expect(c.api.isExplainDisabled.value).toBe(true);
        expect(c.api.explainTitle.value).toBe(words);
        c.dispose();
      });
    }

    it('says the Builder has no pipeline yet, not that the editor is empty', () => {
      const { c, events } = setup({ ...TAB, code: '' } as QueryTab);
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
      expect(c.api.isExplainDisabled.value).toBe(true);
      expect(c.api.explainTitle.value).toBe(
        'The Builder has no pipeline to explain yet. Add or change a stage first.'
      );
      c.dispose();
    });

    it('turns on in the Builder as soon as it has written a pipeline', () => {
      const { c, events, type } = setup({ ...TAB, code: '' } as QueryTab);
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
      type("db.collection('orders').aggregate([{ $match: {} }])");
      expect(c.api.isExplainDisabled.value).toBe(false);
      expect(c.api.explainTitle.value).toBeUndefined();
      c.dispose();
    });

    it('says the connection is unavailable', () => {
      const { c, connectionUnavailable } = setup();
      connectionUnavailable.set(true);
      expect(c.api.isExplainDisabled.value).toBe(true);
      expect(c.api.explainTitle.value).toBe(UNAVAILABLE);
      c.dispose();
    });

    it('says a query is running, and to wait', () => {
      const { c, events } = setup();
      events.queryExecuteStart.emit({ tabId: 'tab1' });
      expect(c.api.isExplainDisabled.value).toBe(true);
      expect(c.api.explainTitle.value).toBe('The query is running. Wait until it ends.');
      c.dispose();
    });

    it('says an explain is running', async () => {
      const { c, executePreviewMutate } = setup();
      executePreviewMutate.mockImplementationOnce(() => new Promise(() => {}));
      void c.api.onExplain();
      await flush();
      expect(c.api.isExplaining.value).toBe(true);
      expect(c.api.explainTitle.value).toBe('The explain plan is still running');
      c.dispose();
    });

    it('says the request waits for review, over every other cause', () => {
      const { c } = setup({ ...TAB, code: '' } as QueryTab);
      publishReviewedTabs(new Set(['tab1']));
      expect(c.api.explainTitle.value).toBe(UNDER_REVIEW_RUN_HINT);
      publishReviewedTabs(new Set());
      c.dispose();
    });
  });

  /** A greyed Run says why too: the gate and the title come from one computed. */
  describe('the Run title says why it is off', () => {
    const OFF_FOR: Array<[string, Partial<QueryTab>, string]> = [
      ['no code', { code: '   ' }, 'The editor holds no code'],
      ['no connection', { connectionId: '' }, 'Pick a connection first'],
      ['no database', { dbName: '' }, 'Pick a database first']
    ];

    it('says what Run runs while it is on', () => {
      const { c } = setup();
      expect(c.api.isExecuteDisabled.value).toBe(false);
      expect(c.api.runTitle.value).toBe('Run the query');
      c.dispose();
    });

    for (const [cause, patch, words] of OFF_FOR) {
      it(`says "${words}" for ${cause}`, () => {
        const { c } = setup({ ...TAB, ...patch } as QueryTab);
        expect(c.api.isExecuteDisabled.value).toBe(true);
        expect(c.api.runTitle.value).toBe(words);
        c.dispose();
      });
    }

    it('says the connection is unavailable', () => {
      const { c, connectionUnavailable } = setup();
      connectionUnavailable.set(true);
      expect(c.api.isExecuteDisabled.value).toBe(true);
      expect(c.api.runTitle.value).toBe(UNAVAILABLE);
      c.dispose();
    });

    it('says the Builder has no pipeline to run yet', () => {
      const { c, events } = setup({ ...TAB, code: '' } as QueryTab);
      events.editorModeSwitch.emit({ tabId: 'tab1', mode: 'builder' });
      expect(c.api.isExecuteDisabled.value).toBe(true);
      expect(c.api.runTitle.value).toBe(
        'The Builder has no pipeline to run yet. Add or change a stage first.'
      );
      c.dispose();
    });
  });

  /**
   * `tab.setCode` broadcasts nothing and invalidates nothing, so the RECORD lags the editor
   * until an execution refreshes it — and the gate read the record. On a blank tab, typing a
   * query left Explain greyed out until you pressed Run once, which is the one moment you did
   * not want it (fixed 2026-08-19). Adding the same check to Run, which the original entry
   * proposed, would have disabled Run at exactly that moment instead.
   */
  describe('the Explain gate reads what the editor holds', () => {
    it('enables Explain for code typed into a blank tab', () => {
      const { c, type } = setup({ ...TAB, code: '' } as QueryTab);
      expect(c.api.isExplainDisabled.value).toBe(true);

      type('db.collection("users").find()');

      expect(c.api.isExplainDisabled.value).toBe(false);
      c.dispose();
    });

    it('disables it again when the editor is emptied, record or no record', () => {
      const { c, type } = setup();
      expect(c.api.isExplainDisabled.value).toBe(false);

      type('   ');

      expect(c.api.isExplainDisabled.value).toBe(true);
      c.dispose();
    });

    it('falls back to the record while the editor has said nothing', () => {
      const { c } = setup();
      expect(c.api.hasCode.value).toBe(true);
      c.dispose();
    });
  });

  // The two writes are this controller's `createMutation`s (they were the
  // renderer's last rq `useMutation`s, pushed in as `setUpdateTarget` /
  // `setSetReadPreference`), so each case drives `deps.trpc` and — where the optimistic patch
  // is the point — the `tabGetQuery.write` capture.
  it('onConnectionChange keeps the same-named database', () => {
    const { c, updateTargetMutate } = setup();
    c.api.onConnectionChange('conn1');
    expect(updateTargetMutate).toHaveBeenCalledWith(
      { id: 'tab1', connectionId: 'conn1', dbName: 'testdb' },
      expect.anything()
    );
    c.dispose();
  });

  it("a connection change keeps the database only when the new connection's cached list has it, with the patch before the wire answers", () => {
    // conn2's cached list holds `otherdb`, not `testdb`; the profiles say nothing about either.
    const profiles = CONNECTIONS.map(({ databases: _tree, ...profile }) => profile);
    const { c, updateTargetMutate } = setup(TAB, CONNECTIONS);
    profilesQuery.setData(() => profiles as never);
    c.api.onConnectionChange('conn2');
    // Synchronous: the listing is held per profile, so nothing waits on a read.
    expect(updateTargetMutate).toHaveBeenCalledWith(
      { id: 'tab1', connectionId: 'conn2', dbName: '' },
      expect.anything()
    );
    catalogListQuery.setData(
      'conn2',
      null,
      () =>
        listingFrom([{ id: 'conn2', databases: [{ name: 'otherdb' }, { name: 'testdb' }] }], {
          connectionId: 'conn2',
          parent: null
        }) as never
    );
    c.api.onConnectionChange('conn2');
    expect(updateTargetMutate).toHaveBeenLastCalledWith(
      { id: 'tab1', connectionId: 'conn2', dbName: 'testdb' },
      expect.anything()
    );
    c.dispose();
  });

  it("databaseOptions read the tab connection's cached list, not the profile", () => {
    const profiles = CONNECTIONS.map(({ databases: _tree, ...profile }) => profile);
    const { c } = setup(TAB, profiles as unknown as ConnectionData[]);
    // No listing yet: the profile alone gives no option.
    expect(c.api.databaseOptions.value).toEqual([]);
    catalogListQuery.setData(
      'conn1',
      null,
      () =>
        listingFrom([{ id: 'conn1', databases: [{ name: 'cached' }] }], {
          connectionId: 'conn1',
          parent: null
        }) as never
    );
    expect(c.api.databaseOptions.value).toEqual([{ value: 'cached', label: 'cached' }]);
    c.dispose();
  });

  it('onConnectionChange empties the database when the new connection lacks it', () => {
    const { c, updateTargetMutate } = setup();
    c.api.onConnectionChange('conn2');
    expect(updateTargetMutate).toHaveBeenCalledWith(
      { id: 'tab1', connectionId: 'conn2', dbName: '' },
      expect.anything()
    );
    c.dispose();
  });

  it('onConnectionChange ignores an unknown connection', () => {
    const { c, updateTargetMutate } = setup();
    c.api.onConnectionChange('nonexistent');
    expect(updateTargetMutate).not.toHaveBeenCalled();
    expect(writes.length).toBe(0);
    c.dispose();
  });

  it('onDatabaseChange updates the target', () => {
    const { c, updateTargetMutate } = setup();
    c.api.onDatabaseChange('otherdb');
    expect(updateTargetMutate).toHaveBeenCalledWith(
      { id: 'tab1', connectionId: 'conn1', dbName: 'otherdb' },
      expect.anything()
    );
    c.dispose();
  });

  it('onReadPreferenceChange updates the read preference (empty → undefined)', () => {
    const { c, setReadPreferenceMutate } = setup();
    c.api.onReadPreferenceChange('secondary');
    expect(setReadPreferenceMutate).toHaveBeenCalledWith(
      { id: 'tab1', readPreference: 'secondary' },
      expect.anything()
    );
    c.api.onReadPreferenceChange('');
    expect(setReadPreferenceMutate).toHaveBeenLastCalledWith(
      { id: 'tab1', readPreference: undefined },
      expect.anything()
    );
    c.dispose();
  });

  // The two optimistic patches (the write's whole point).
  it('patches connectionId + dbName into tab.get BEFORE the target write settles', async () => {
    // Held: the procedure never resolves, so the assertions run while the write is in flight —
    // which is the claim (the dropdown must not lag the sidecar). Red if `onMutate` is dropped:
    // nothing is written until the server echo, and the selector shows the old connection.
    const { c, updateTargetMutate } = setup();
    updateTargetMutate.mockImplementation(() => new Promise<never>(() => {}));
    c.api.onConnectionChange('conn2');
    expect(writes.length).toBe(1);
    expect(writes[0]!.id).toBe('tab1');
    expect(writes[0]!.apply(TAB)).toMatchObject({ connectionId: 'conn2', dbName: '' });
    // Not a rollback candidate: the patch is a `write` (no snapshot), so a failure leaves the
    // user's own choice standing — there is no `onError` restore.
    c.dispose();
  });

  it('patches readPreference into tab.get, clearing it for the empty selection', () => {
    const { c } = setup();
    c.api.onReadPreferenceChange('secondary');
    expect(writes[0]!.apply(TAB)).toMatchObject({ readPreference: 'secondary' });
    c.api.onReadPreferenceChange('');
    expect(writes[1]!.apply({ ...TAB, readPreference: 'secondary' })).toMatchObject({
      readPreference: undefined
    });
    c.dispose();
  });

  it('leaves a non-query record untouched in both dropdown patches', () => {
    const { c } = setup();
    c.api.onDatabaseChange('otherdb');
    c.api.onReadPreferenceChange('nearest');
    const markdown = { id: 'tab1', type: 'markdown', title: 'Notes' };
    expect(writes[0]!.apply(markdown)).toBe(markdown);
    expect(writes[1]!.apply(markdown)).toBe(markdown);
    c.dispose();
  });

  // The two pending flags (computeds over the mutations).
  it('raises isTargetChangePending while the write is in flight WITHOUT disabling Run', async () => {
    // A computed over the mutation. It does not gate `isExecuteDisabled` or the two selectors'
    // `disabled`: that made the toolbar blink on every connection or database change, with the Run
    // button dimmed and both dropdowns at 35% opacity for one local round-trip. The flag still
    // tracks the write (it is part of the controller's contract, and the integration suite reads
    // it); nothing user-visible turns off while it is up.
    const { c, updateTargetMutate } = setup();
    let release = () => {};
    updateTargetMutate.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({})))
    );
    expect(c.api.isTargetChangePending.value).toBe(false);
    expect(c.api.isExecuteDisabled.value).toBe(false);
    c.api.onDatabaseChange('otherdb');
    expect(c.api.isTargetChangePending.value).toBe(true);
    expect(c.api.isExecuteDisabled.value).toBe(false);
    release();
    await flush();
    expect(c.api.isTargetChangePending.value).toBe(false);
    expect(c.api.isExecuteDisabled.value).toBe(false);
    c.dispose();
  });

  it('onExecute waits for an in-flight target write before running the query', async () => {
    // The correctness a `disabled` would buy, bought on the path that needs it instead:
    // `tab.execute` takes only a tab id and reads the target off the STORED tab, so a Run that
    // overtook the dropdown's write would query the previous database. Red if the await in
    // `onExecute` is dropped, because `executeMutate` then fires while the write is still held.
    const { c, updateTargetMutate, executeMutate } = setup();
    let release = () => {};
    updateTargetMutate.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({})))
    );
    c.api.onDatabaseChange('otherdb');
    const run = c.api.onExecute();
    await flush();
    expect(executeMutate).not.toHaveBeenCalled();
    release();
    await run;
    expect(executeMutate).toHaveBeenCalledWith(expect.objectContaining({ id: 'tab1' }));
    c.dispose();
  });

  it('raises isReadPreferencePending while the read-pref write is in flight', async () => {
    const { c, setReadPreferenceMutate } = setup();
    let release = () => {};
    setReadPreferenceMutate.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({})))
    );
    c.api.onReadPreferenceChange('secondary');
    expect(c.api.isReadPreferencePending.value).toBe(true);
    release();
    await flush();
    expect(c.api.isReadPreferencePending.value).toBe(false);
    c.dispose();
  });

  it('stays SILENT when a dropdown write fails, and still drops its pending flag', async () => {
    // The mutations carry no `onError` and the app installs no global mutation error handler,
    // so a failed target change never toasts. Red if either mutation is built
    // with `trpcMutation` (which would add `Failed to …: message`). Dropping `fireAndForget`'s
    // `.catch` is red too, but as vitest "Unhandled Errors" + exit 1 rather than as a named
    // failure here — worth knowing before reading a green case list as full coverage.
    const { c, updateTargetMutate, setReadPreferenceMutate, toast } = setup();
    updateTargetMutate.mockRejectedValue(new Error('sidecar down'));
    setReadPreferenceMutate.mockRejectedValue(new Error('sidecar down'));
    c.api.onDatabaseChange('otherdb');
    c.api.onReadPreferenceChange('nearest');
    await flush();
    expect(toast.error).not.toHaveBeenCalled();
    expect(c.api.isTargetChangePending.value).toBe(false);
    expect(c.api.isReadPreferencePending.value).toBe(false);
    // The optimistic patches stand — there is no snapshot to roll back (see the write's note).
    expect(writes.length).toBe(2);
    c.dispose();
  });

  it('connectionOptions maps connection id/name/color', () => {
    const { c } = setup();
    expect(c.api.connectionOptions.value).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'conn1', label: 'Test', color: '#123456' })
      ])
    );
    c.dispose();
  });

  it('databaseOptions come from the selected connection', () => {
    const { c } = setup();
    expect(c.api.databaseOptions.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ value: 'testdb', label: 'testdb' })])
    );
    c.dispose();
  });

  it('databaseOptions are empty for an unknown current connection', () => {
    const { c } = setup({ ...TAB, connectionId: 'ghost' } as QueryTab);
    expect(c.api.databaseOptions.value).toEqual([]);
    c.dispose();
  });

  it('onSaveFavorite saves, toasts, and fires the save-favorite tip', async () => {
    const { c, addFavorite, toast, tipsShow } = setup();
    await c.api.onSaveFavorite();
    expect(addFavorite).toHaveBeenCalledWith({ tabId: 'tab1', name: 'Test Query' });
    expect(toast.success).toHaveBeenCalledWith('Saved to favorites');
    expect(tipsShow).toHaveBeenCalledWith('save-favorite');
    c.dispose();
  });

  it('onSaveFavorite rejects empty code', async () => {
    const { c, addFavorite, toast } = setup({ ...TAB, code: '   ' } as QueryTab);
    await c.api.onSaveFavorite();
    expect(toast.error).toHaveBeenCalledWith('Cannot save empty query as favorite');
    expect(addFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a favorite save waits for the code on the wire, then saves', async () => {
    const { c, deps, setCodeMutate, addFavorite } = setup();
    let land: () => void = () => {};
    setCodeMutate.mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({ status: 'saved', revision: 1 })))
    );
    (deps['commands'] as CommandPort).saveLanes().submitCode('tab1', 'db.typed.find()');
    const saving = c.api.onSaveFavorite();
    await flush();
    expect(addFavorite).not.toHaveBeenCalled();
    land();
    await saving;
    expect(addFavorite).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('a favorite save or update stops with a toast when the code did not save', async () => {
    const { c, deps, setCodeMutate, addFavorite, syncFavorite, toast } = setup({
      ...TAB,
      favoriteId: 'fav1'
    } as QueryTab);
    setCodeMutate.mockRejectedValue(new Error('disk full'));
    (deps['commands'] as CommandPort).saveLanes().submitCode('tab1', 'db.typed.find()');
    await c.api.onSaveFavorite();
    await c.api.onUpdateFavorite();
    expect(toast.error).toHaveBeenCalledWith('The favorite was not saved', {
      detail: 'The query could not be saved'
    });
    expect(toast.error).toHaveBeenCalledWith('The favorite was not updated', {
      detail: 'The query could not be saved'
    });
    expect(addFavorite).not.toHaveBeenCalled();
    expect(syncFavorite).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a favorite update stops when the code met another text', async () => {
    const { c, deps, setCodeMutate, syncFavorite, toast } = setup({
      ...TAB,
      favoriteId: 'fav1'
    } as QueryTab);
    setCodeMutate.mockResolvedValueOnce({
      status: 'conflict',
      revision: 2,
      code: 'theirs'
    } as never);
    (deps['commands'] as CommandPort).saveLanes().submitCode('tab1', 'mine');
    await c.api.onUpdateFavorite();
    expect(toast.error).toHaveBeenCalledWith('The favorite was not updated', {
      detail: 'The query was saved from elsewhere while you edited it'
    });
    expect(syncFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onSaveFavorite is a no-op while a save is already pending', async () => {
    // The flag is the controller's own now (it was a react-query
    // `isPending` the bridge pushed, with a `setIsSavingFavorite` setter this case used), so
    // the guard is driven the way a user hits it — click twice while the first write is still
    // in flight.
    const { c, addFavorite } = setup();
    let release: () => void = () => {};
    addFavorite.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ id: 'fav-new', name: 'Fav' })))
    );

    const first = c.api.onSaveFavorite();
    await c.api.onSaveFavorite();
    // The first save waits for the code lane before it writes.
    await flush();
    expect(addFavorite).toHaveBeenCalledTimes(1);

    release();
    await first;
    c.dispose();
  });

  it('onUpdateFavorite syncs and toasts when a favoriteId exists', async () => {
    const { c, syncFavorite, toast } = setup({ ...TAB, favoriteId: 'fav1' } as QueryTab);
    await c.api.onUpdateFavorite();
    expect(syncFavorite).toHaveBeenCalledWith({ favoriteId: 'fav1', tabId: 'tab1' });
    expect(toast.success).toHaveBeenCalledWith('Favorite updated');
    c.dispose();
  });

  it('onUpdateFavorite does nothing without a favoriteId', async () => {
    const { c, syncFavorite } = setup();
    await c.api.onUpdateFavorite();
    expect(syncFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  it('onRemoveFavorite removes and toasts when a favoriteId exists', async () => {
    const { c, removeFavorite, toast } = setup({ ...TAB, favoriteId: 'fav1' } as QueryTab);
    await c.api.onRemoveFavorite();
    expect(removeFavorite).toHaveBeenCalledWith({ id: 'fav1' });
    expect(toast.success).toHaveBeenCalledWith('Favorite removed');
    c.dispose();
  });

  it('onRemoveFavorite does nothing without a favoriteId', async () => {
    const { c, removeFavorite } = setup();
    await c.api.onRemoveFavorite();
    expect(removeFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  // query.explain.
  it('explainHotkey runs the toolbar Explain of its own tab only', async () => {
    const { c, events, executePreviewMutate } = setup();
    events.explainHotkey.emit({ tabId: 'other' });
    await flush();
    expect(executePreviewMutate).not.toHaveBeenCalled();
    events.explainHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(executePreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({ explain: true }),
      expect.anything()
    );
    c.dispose();
  });

  it('explainHotkey keeps the toolbar gate: nothing while the tab runs', async () => {
    const { c, events, executePreviewMutate } = setup();
    events.queryExecuteStart.emit({ tabId: 'tab1' });
    expect(c.api.isExplainDisabled.value).toBe(true);
    events.explainHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(executePreviewMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('explainHotkey does nothing for a tab a newer version saved', async () => {
    const { c, events, executePreviewMutate } = setup({
      ...TAB,
      payloadUnavailable: 'version'
    } as never);
    events.explainHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(executePreviewMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  // saveFavoriteHotkey routing (trap 7 — both branches).
  it('saveFavoriteHotkey saves a new favorite when none exists', async () => {
    const { c, events, addFavorite, syncFavorite } = setup();
    events.saveFavoriteHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(addFavorite).toHaveBeenCalled();
    expect(syncFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  it('saveFavoriteHotkey updates the existing favorite when one exists', async () => {
    const { c, events, addFavorite, syncFavorite } = setup({
      ...TAB,
      favoriteId: 'fav1'
    } as QueryTab);
    events.saveFavoriteHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(syncFavorite).toHaveBeenCalled();
    expect(addFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  it('saveFavoriteHotkey saves nothing for a tab a newer version saved', async () => {
    const { c, events, addFavorite, syncFavorite } = setup({
      ...TAB,
      favoriteId: 'fav1',
      payloadUnavailable: true
    } as QueryTab);
    events.saveFavoriteHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(addFavorite).not.toHaveBeenCalled();
    expect(syncFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  it('saveFavoriteHotkey ignores other tabs', async () => {
    const { c, events, addFavorite } = setup();
    events.saveFavoriteHotkey.emit({ tabId: 'other' });
    await flush();
    expect(addFavorite).not.toHaveBeenCalled();
    c.dispose();
  });

  it('hasReplicaSet is false and replicaOptions empty with no replica data', () => {
    const { c } = setup();
    expect(c.api.hasReplicaSet.value).toBe(false);
    expect(c.api.replicaOptions.value).toEqual([]);
    c.dispose();
  });

  it('readPreference defaults to empty string', () => {
    const { c } = setup();
    expect(c.api.readPreference.value).toBe('');
    c.dispose();
  });

  it('hasCode is false for whitespace-only code', () => {
    const { c } = setup({ ...TAB, code: '   \n  ' } as QueryTab);
    expect(c.api.hasCode.value).toBe(false);
    c.dispose();
  });

  // Debloater visibility is a live value (flip-after-construction).
  it('toolbarVisible tracks a feature-visibility flip after construction', () => {
    const { c, featureVisibility } = setup();
    expect(c.api.toolbarVisible.value.explain).toBe(true);
    expect(c.api.showExecuteDivider.value).toBe(true);
    // Hide the explain feature AFTER construction — the computed must re-read the live map.
    featureVisibility.set({ 'editor.explain': false });
    expect(c.api.toolbarVisible.value.explain).toBe(false);
    // Hiding builder + favorites drops the builder/favorites divider.
    featureVisibility.set({ 'editor.aggregationBuilder': false, 'editor.favorites': false });
    expect(c.api.showBuilderFavoritesDivider.value).toBe(false);
    c.dispose();
  });
});

/**
 * The toolbar owns the date helper.
 *
 * `DateHelper` built its own `useSession`, so the toolbar narrowing past 550px disposed
 * it and a widening rebuilt it. The controller owns it as an `attachWhen` child now; these
 * cases pin the predicate transcription (the view's `toolbarVisible.dateHelper &&
 * !hideDateHelper`), which is the part a hand-copy can get wrong. The generic mechanism is
 * pinned in `attachWhen.client.test.ts`.
 */
describe('queryToolbarController — the date-helper child (Phase 7a)', () => {
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));

  it('exists while the toolbar renders the button', async () => {
    const { c } = setup();
    await flush();

    expect(c.api.dateHelper.value).not.toBeNull();
    c.dispose();
  });

  it('goes away when the toolbar narrows past the date-helper breakpoint', async () => {
    const { c } = setup();
    await flush();

    // Below every tier that keeps a date helper. The threshold is derived now, so the test names
    // a width well under it rather than one pixel off a constant.
    c.api.setToolbarWidth(200);
    await flush();

    expect(c.api.dateHelper.value).toBeNull();
    c.dispose();
  });

  it('comes back — as a fresh controller — when the toolbar widens again', async () => {
    const { c } = setup();
    await flush();
    const before = c.api.dateHelper.value;

    c.api.setToolbarWidth(200);
    await flush();
    c.api.setToolbarWidth(900);
    await flush();

    expect(c.api.dateHelper.value).not.toBeNull();
    expect(c.api.dateHelper.value).not.toBe(before);
    c.dispose();
  });
});

/**
 * An assistant's query that waits for the user's review: Run and its key run nothing and say to use
 * Approve & Run, and the connection and database stay where the review put them.
 */
describe('queryToolbarController — a query under review', () => {
  afterEach(() => {
    publishReviewedTabs(new Set());
    vi.restoreAllMocks();
  });

  it('turns Run off with the hint, and locks the target, while the review waits', () => {
    const { c } = setup();
    expect(c.api.isExecuteDisabled.value).toBe(false);
    expect(c.api.targetLockReason.value).toBeUndefined();

    publishReviewedTabs(new Set(['tab1']));
    expect(c.api.isExecuteDisabled.value).toBe(true);
    expect(c.api.runTitle.value).toBe(UNDER_REVIEW_RUN_HINT);
    expect(c.api.targetLockReason.value).toBe(UNDER_REVIEW_TARGET_HINT);

    // Another tab's review locks nothing here.
    publishReviewedTabs(new Set(['tab2']));
    expect(c.api.isExecuteDisabled.value).toBe(false);
    expect(c.api.runTitle.value).toBe('Run the query');
    c.dispose();
  });

  it('a Run by key or menu runs nothing and shows the hint', async () => {
    const { c, deps, executeMutate, toast } = setup();
    publishReviewedTabs(new Set(['tab1']));

    // What the Run key, the palette and the tab strip call.
    expect(await (deps['commands'] as CommandPort).runs().execute('tab1')).toBe('notRun');

    expect(executeMutate).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith(UNDER_REVIEW_RUN_HINT);
    c.dispose();
  });

  it('moves no target while the review waits', () => {
    const { c, updateTargetMutate } = setup();
    publishReviewedTabs(new Set(['tab1']));

    c.api.onConnectionChange('conn2');
    c.api.onDatabaseChange('other');

    expect(updateTargetMutate).not.toHaveBeenCalled();
    c.dispose();
  });

  // Explain evaluates the code, so a write in it ran before the approval.
  it('turns Explain off with the Run hint, and its click and key send nothing', async () => {
    const code = "(await db.events.insertOne({ marker: 'r9' }), db.events.find())";
    const { c, events, executePreviewMutate, toast } = setup({ ...TAB, code });
    expect(c.api.isExplainDisabled.value).toBe(false);
    expect(c.api.explainTitle.value).toBeUndefined();

    publishReviewedTabs(new Set(['tab1']));
    expect(c.api.isExplainDisabled.value).toBe(true);
    expect(c.api.explainTitle.value).toBe(UNDER_REVIEW_RUN_HINT);

    // A stale render's click and the key.
    await c.api.onExplain();
    events.explainHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(executePreviewMutate).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(2);
    expect(toast.info).toHaveBeenCalledWith(UNDER_REVIEW_RUN_HINT);

    // After the review, Explain works again.
    publishReviewedTabs(new Set());
    expect(c.api.isExplainDisabled.value).toBe(false);
    await c.api.onExplain();
    expect(executePreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({ code, explain: true, tabId: 'tab1' }),
      expect.anything()
    );
    c.dispose();
  });
});
