/**
 * The tab-lifecycle writes, asserted by calling the write and watching what it did:
 *
 * - **The inverse bridge** the closed-tab pair carries.
 * - **The optimistic patch and its rollback**, with the `Snapshot` taken first.
 * - **Who rejects.** `activateTab` rethrows (its caller, `Sidebar.controller`'s `onOpenQuery`,
 *   awaits it and then records `updateLastUsed`); the other four resolve, because their call sites
 *   do not await and a rejection there would be unhandled.
 * - **`restoreTab`'s three error branches** (tier gate, "nothing to restore", anything else),
 *   which are user-visible strings.
 *
 * `tab.listClosedTabs` is olas-owned and has one reader, and the writes invalidate it: closing a
 * tab must update the palette's "Recently Closed" list, and restoring one must take the restored
 * tab out of it, without waiting for the 5-minute `staleTime`. `invalidateAll()` is four-way and
 * only the palette-open case costs anything.
 */

import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { closedTabsQuery, tabGetQuery } from '@renderer/data/queries/tab';
import * as workspace from '@renderer/data/queries/workspace';
import { getShellQuery } from '@renderer/data/queries/workspace';
import {
  activateTab,
  activateTabOptimistically,
  addClusterMonitorTab,
  addMarkdownTab,
  addQueryTab,
  addUserManagementTab,
  cloneTab,
  detachTab,
  moveTabToPanel,
  reattachTab,
  removeTab,
  removeTabOptimistically,
  removeTabsOptimistically,
  reorderTabs,
  restoreTab,
  splitAndMoveTab,
  updateTabTitle
} from '@renderer/data/writes/tabs';
import {
  __resetServicesForTest,
  registerModalService,
  registerTipsService,
  registerToastService
} from '@renderer/platform/services';
import { markTabAsFreshlyCreated } from '@renderer/utils/freshTabs';
import { logger } from '@renderer/utils/logger';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/** Stubbed to a marker, not to identity, so "formatted" and "raw" are distinguishable. */
vi.mock('@renderer/editor/formatCode', () => ({
  formatCode: vi.fn(async (code: string) => `formatted(${code})`)
}));
vi.mock('@renderer/utils/freshTabs', () => ({ markTabAsFreshlyCreated: vi.fn() }));
vi.mock('@renderer/utils/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}));

/** Every cache touch, in the order it happened. */
const order: string[] = [];

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
const openRegistry = vi.fn();
const tips = { show: vi.fn() };

/**
 * `detachTab` opens a real OS window through a dynamic Tauri import; the constructor calls
 * are recorded here instead.
 */
const webviewWindows: Array<[string, Record<string, unknown>]> = [];
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    constructor(label: string, options: Record<string, unknown>) {
      webviewWindows.push([label, options]);
    }
  }
}));

/** The `Snapshot` `patchShell` hands back — the rollback/finalize pair. */
const snapshot = { rollback: vi.fn(() => order.push('rollback')), finalize: vi.fn() };

type Rejector = () => Promise<never>;

/** The tRPC client the caller passes in — a controller would pass `ctx.deps.trpc`. */
function makeTrpc(
  overrides: {
    remove?: Rejector;
    restoreTab?: Rejector;
    activate?: Rejector;
    clone?: Rejector;
  } = {}
) {
  return {
    tab: {
      remove: { mutate: vi.fn(overrides.remove ?? (async () => ({}))) },
      restoreTab: { mutate: vi.fn(overrides.restoreTab ?? (async () => ({}))) },
      activate: { mutate: vi.fn(overrides.activate ?? (async () => ({}))) },
      clone: { mutate: vi.fn(overrides.clone ?? (async () => ({}))) }
    }
  } as never;
}

/** Just enough of the `makeTrpc` shape to assert on the `remove` spy. */
interface TrpcProbe {
  tab: { remove: { mutate: ReturnType<typeof vi.fn> } };
}

const forbidden = () => {
  throw { data: { code: 'FORBIDDEN' }, message: 'Forbidden' };
};

let closedInvalidateAll: MockInstance;
let shellInvalidateAll: MockInstance;
let shellCancel: MockInstance;
let patchShell: MockInstance;
let writeShell: MockInstance;
let tabWrite: MockInstance;
let tabReplace: MockInstance;
let favInvalidate: MockInstance;
let refreshSection: MockInstance;

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  registerToastService(toast);
  registerModalService({ close: vi.fn(), closeAll: vi.fn(), openRegistry });
  registerTipsService(tips);
  webviewWindows.length = 0;

  closedInvalidateAll = vi.spyOn(closedTabsQuery, 'invalidateAll').mockImplementation(() => {
    order.push('invalidate:tab.listClosedTabs');
    return Promise.resolve();
  });
  shellCancel = vi.spyOn(getShellQuery, 'cancel').mockImplementation(() => {
    order.push('cancel:getShell');
  });
  shellInvalidateAll = vi.spyOn(getShellQuery, 'invalidateAll').mockImplementation(() => {
    order.push('invalidate:workspace.getShell');
    return Promise.resolve();
  });
  patchShell = vi.spyOn(workspace, 'patchShell').mockImplementation((() => {
    order.push('patch:getShell');
    return snapshot;
  }) as never);
  writeShell = vi.spyOn(workspace, 'writeShell').mockImplementation((() => {
    order.push('write:getShell');
  }) as never);
  // The creators' prefill: a canonical `write` of the record the server returned.
  tabWrite = vi.spyOn(tabGetQuery, 'write').mockImplementation((() => {
    order.push('write:tab.get');
  }) as never);
  tabReplace = vi.spyOn(tabGetQuery, 'replace').mockImplementation((() => {}) as never);
  // The rename's two inverse-bridge refreshes, in the order it performs them.
  favInvalidate = vi.spyOn(favoriteQueriesQuery, 'invalidate').mockImplementation(async () => {
    order.push('invalidate:favoriteQueries.getAll');
  });
  refreshSection = vi
    .spyOn(sidebarTree, 'refreshSidebarSection')
    .mockImplementation(async (_trpc, section) => {
      order.push(`refresh:sidebarTree.${section}`);
    });
});

afterEach(() => {
  closedInvalidateAll.mockRestore();
  shellInvalidateAll.mockRestore();
  shellCancel.mockRestore();
  patchShell.mockRestore();
  writeShell.mockRestore();
  tabWrite.mockRestore();
  favInvalidate.mockRestore();
  refreshSection.mockRestore();
  __resetServicesForTest();
});

describe('removeTab / removeTabOptimistically — the closed-tab inverse bridge', () => {
  it('invalidates the olas closed-tabs query after a successful close', async () => {
    await removeTab(makeTrpc(), { id: 'tab-1' });

    expect(closedInvalidateAll).toHaveBeenCalledTimes(1);
  });

  it('does not invalidate when the close fails', async () => {
    // The rollback path only restores the optimistic structure; the tab is still open, so
    // the closed list did not change and refetching it would be waste — or worse, would
    // advertise a close that was rolled back.
    const trpc = makeTrpc({
      remove: async () => {
        throw new Error('sidecar down');
      }
    });

    await removeTab(trpc, { id: 'tab-1' });

    expect(closedInvalidateAll).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to close tab',
      { detail: 'sidecar down' },
      undefined
    );
  });

  it('resolves rather than rejecting on failure — every call site is fire-and-forget', async () => {
    const trpc = makeTrpc({
      remove: async () => {
        throw new Error('sidecar down');
      }
    });

    // It answers whether the sidecar closed it.
    await expect(removeTab(trpc, { id: 'tab-1' })).resolves.toBe(false);
  });

  it('patches the structure BEFORE the write, and finalizes the snapshot on success', async () => {
    await removeTabOptimistically(makeTrpc(), { id: 'tab-1' });

    expect(order).toEqual(['patch:getShell', 'invalidate:tab.listClosedTabs']);
    expect(snapshot.rollback).not.toHaveBeenCalled();
    // Finalize drops the tracking layer so it cannot accumulate on the always-subscribed
    // shell entry — the leak class olas 0.6.0's `write` was added for.
    expect(snapshot.finalize).toHaveBeenCalledTimes(1);
  });

  it('rolls the structure back when the close fails, then finalizes', async () => {
    const trpc = makeTrpc({
      remove: async () => {
        throw new Error('sidecar down');
      }
    });

    await removeTabOptimistically(trpc, { id: 'tab-1' });

    expect(order).toEqual(['patch:getShell', 'rollback']);
    expect(snapshot.finalize).toHaveBeenCalledTimes(1);
  });

  it('does not patch the structure on the non-optimistic path', async () => {
    // `removeTab` is the inner half now — the only caller left is `removeTabOptimistically`, plus
    // this file's error-path cases. Nothing in the app reaches it without a patch.
    await removeTab(makeTrpc(), { id: 'tab-1' });

    expect(patchShell).not.toHaveBeenCalled();
  });
});

/**
 * "Close Other Tabs": ONE snapshot for N closes.
 *
 * N optimistic closes would mean N shell snapshots in flight, where a late rollback restores a
 * shell from before its siblings' successful closes. These cases pin the shape that answers it:
 * one patch, and a partial failure REFETCHES rather than rolling back, because with one snapshot
 * there is no way to restore a subset, and some of the N may genuinely be gone.
 */
describe('removeTabsOptimistically — the batch close', () => {
  it('patches once for the whole batch and calls remove per id', async () => {
    const trpc = makeTrpc();
    await removeTabsOptimistically(trpc, ['tab-1', 'tab-2', 'tab-3']);

    expect(patchShell).toHaveBeenCalledTimes(1);
    expect((trpc as never as TrpcProbe).tab.remove.mutate).toHaveBeenCalledTimes(3);
    expect(order).toEqual(['patch:getShell', 'invalidate:tab.listClosedTabs']);
    expect(snapshot.rollback).not.toHaveBeenCalled();
    expect(snapshot.finalize).toHaveBeenCalledTimes(1);
  });

  it('does nothing at all for an empty batch', async () => {
    await removeTabsOptimistically(makeTrpc(), []);

    expect(patchShell).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });

  it('refetches the shell instead of rolling back when one of the batch fails', async () => {
    let call = 0;
    const trpc = makeTrpc({
      remove: async () => {
        call += 1;
        if (call === 2) throw new Error('sidecar down');
        return {} as never;
      }
    });

    await removeTabsOptimistically(trpc, ['tab-1', 'tab-2', 'tab-3']);

    // NOT a rollback: tab-1 and tab-3 did close, and restoring the pre-batch shell would put
    // them back — resurrecting exactly the tabs a rollback is supposed to protect.
    expect(snapshot.rollback).not.toHaveBeenCalled();
    expect(shellInvalidateAll).toHaveBeenCalledTimes(1);
    // Two of the three closed, so the recents list is stale either way.
    expect(closedInvalidateAll).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to close tab',
      { detail: 'sidecar down' },
      undefined
    );
    expect(snapshot.finalize).toHaveBeenCalledTimes(1);
  });

  it('keeps going after the first rejection rather than abandoning the rest', async () => {
    // `allSettled`, not `all`: `all` would leave the remaining calls unmade while the structure
    // already describes them as closed.
    const trpc = makeTrpc({
      remove: async () => {
        throw new Error('sidecar down');
      }
    });

    await removeTabsOptimistically(trpc, ['tab-1', 'tab-2', 'tab-3']);

    expect((trpc as never as TrpcProbe).tab.remove.mutate).toHaveBeenCalledTimes(3);
    // All three failed, so nothing closed and the recents list is untouched.
    expect(closedInvalidateAll).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to close 3 of 3 tabs',
      { detail: 'sidecar down' },
      undefined
    );
  });
});

describe('restoreTab — the closed-tab inverse bridge', () => {
  it('invalidates the olas getShell + closed-tabs queries (the fake store is gone)', async () => {
    await restoreTab(makeTrpc(), { panelId: 'panel-1' });

    // GetShell is olas and owns the structure — there is no second
    // `workspace.get.invalidate()`. The palette's recents refresh alongside; the restored tab
    // is a new structure entry nothing here can synthesise.
    expect(order).toEqual(['invalidate:workspace.getShell', 'invalidate:tab.listClosedTabs']);
    expect(shellInvalidateAll).toHaveBeenCalledTimes(1);
  });

  /** A FORBIDDEN takes the ordinary error path and opens no modal. */
  it('reports a refusal as an ordinary failure, with no modal', async () => {
    const trpc = makeTrpc({ restoreTab: forbidden });

    await restoreTab(trpc, { panelId: 'panel-1' });

    expect(openRegistry).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
    expect(order).toEqual([]);
  });

  it('reports an empty closed list as information, not as a failure', async () => {
    const trpc = makeTrpc({
      restoreTab: async () => {
        throw new Error('No closed tabs available');
      }
    });

    await restoreTab(trpc, { panelId: 'panel-1' });

    expect(toast.info).toHaveBeenCalledWith('No closed tabs to restore', undefined, undefined);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('toasts anything else, and refreshes nothing', async () => {
    const trpc = makeTrpc({
      restoreTab: async () => {
        throw new Error('sidecar down');
      }
    });

    await restoreTab(trpc, { panelId: 'panel-1' });

    expect(toast.error).toHaveBeenCalledWith(
      'Failed to restore tab',
      { detail: 'sidecar down' },
      undefined
    );
    expect(order).toEqual([]);
  });
});

describe('activateTab / activateTabOptimistically', () => {
  it('rejects after toasting — its caller records the favourite as used on success', async () => {
    // `Sidebar.controller`'s `onOpenQuery` awaits this and then runs `updateLastUsed`;
    // swallowing here would record a favourite as opened when it never was.
    const trpc = makeTrpc({
      activate: async () => {
        throw new Error('sidecar down');
      }
    });

    await expect(activateTab(trpc, { id: 'tab-1' })).rejects.toThrow('sidecar down');
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to activate tab',
      { detail: 'sidecar down' },
      undefined
    );
  });

  it('paints the switch first with a canonical write — no snapshot to accumulate', async () => {
    await activateTabOptimistically(makeTrpc(), { id: 'tab-1' });

    expect(order).toEqual(['write:getShell']);
    expect(patchShell).not.toHaveBeenCalled();
  });

  it('swallows the rejection on the optimistic path, toast and all', async () => {
    // The wrapper's `optimisticMutate` used rq's `mutate`; a click or a hotkey has nothing
    // to sequence, and an unhandled rejection per failed tab switch is not the port.
    const trpc = makeTrpc({
      activate: async () => {
        throw new Error('sidecar down');
      }
    });

    await expect(activateTabOptimistically(trpc, { id: 'tab-1' })).resolves.toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to activate tab',
      { detail: 'sidecar down' },
      undefined
    );
  });
});

describe('cloneTab', () => {
  it('touches no cache — the new tab arrives on the workspace push', async () => {
    await cloneTab(makeTrpc(), { id: 'tab-1' });

    expect(order).toEqual([]);
  });

  /** Same as `restoreTab`: a refusal is an ordinary failure. */
  it('reports a refusal as an ordinary failure, with no modal', async () => {
    const trpc = makeTrpc({ clone: forbidden });

    await cloneTab(trpc, { id: 'tab-1' });

    expect(openRegistry).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it('toasts any other failure and resolves', async () => {
    const trpc = makeTrpc({
      clone: async () => {
        throw new Error('sidecar down');
      }
    });

    await expect(cloneTab(trpc, { id: 'tab-1' })).resolves.toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to clone tab',
      { detail: 'sidecar down' },
      undefined
    );
  });
});

describe('the non-Error rejection', () => {
  it('shows the message alone where the wrapper rendered "undefined"', async () => {
    // The honest delta: react-query typed its `onError` argument as a
    // `TRPCClientError` and interpolated `error.message` blind. A rejection that is not an
    // Error (a thrown string, an aborted fetch) produced `Failed to close tab: undefined`. Now the message stands alone, with no detail.
    const trpc = makeTrpc({
      remove: async () => {
        throw 'not an error';
      }
    });

    await removeTab(trpc, { id: 'tab-1' });

    expect(toast.error).toHaveBeenCalledWith('Failed to close tab', undefined, undefined);
  });
});

// Opening a tab

/**
 * The four creators: the three error prefixes, the FORBIDDEN path and the `tab.get` prefill, each
 * asserted on the write reaching its own handler.
 */
const CREATED = { id: 'tab-9', type: 'query', title: 'Users' };
const QUERY_VARS = { connectionId: 'c1', dbName: 'shop', code: 'raw', title: 'T' } as never;
const MD_VARS = { content: '# x', title: 'Notes' } as never;
const CONN_VARS = { connectionId: 'c1', title: 'Monitor: Local' } as never;

type Creator = 'addQuery' | 'addMarkdown' | 'addClusterMonitor' | 'addUserManagement';

/** A client whose four creators resolve with `CREATED`, with one optionally rejecting. */
function makeCreators(failing?: Creator, reject: () => unknown = () => new Error('boom')) {
  const ok = () => vi.fn(async (_vars: unknown) => CREATED);
  const client = {
    tab: {
      addQuery: { mutate: ok() },
      addMarkdown: { mutate: ok() },
      addClusterMonitor: { mutate: ok() },
      addUserManagement: { mutate: ok() }
    }
  };
  if (failing) {
    client.tab[failing].mutate = vi.fn(async (_vars: unknown) => {
      throw reject();
    });
  }
  return client;
}

const mutateOf = (client: ReturnType<typeof makeCreators>, name: Creator) =>
  client.tab[name].mutate;

/** Run one creator with the arguments its call sites use. */
function runCreator(name: Creator, client: ReturnType<typeof makeCreators>): Promise<unknown> {
  const trpc = client as never;
  if (name === 'addQuery') return addQueryTab(trpc, QUERY_VARS);
  if (name === 'addMarkdown') {
    return addMarkdownTab(trpc, MD_VARS, { errorPrefix: 'Failed to open markdown tab' });
  }
  if (name === 'addClusterMonitor') return addClusterMonitorTab(trpc, CONN_VARS);
  return addUserManagementTab(trpc, CONN_VARS);
}

const forbiddenError = () => ({ data: { code: 'FORBIDDEN' }, message: 'Forbidden' });

describe('the tab creators', () => {
  it('formats the code before sending it', async () => {
    const client = makeCreators();

    await addQueryTab(client as never, QUERY_VARS);

    expect(mutateOf(client, 'addQuery')).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'formatted(raw)' })
    );
  });

  it('sends the raw code when formatting throws', async () => {
    // Verbatim from both of the wrapper's entry points: a snippet the formatter cannot parse
    // still opens a tab.
    const { formatCode } = await import('@renderer/editor/formatCode');
    vi.mocked(formatCode).mockRejectedValueOnce(new Error('unparseable'));
    const client = makeCreators();

    await addQueryTab(client as never, QUERY_VARS);

    expect(mutateOf(client, 'addQuery')).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'raw' })
    );
  });

  it('strips allowAutorun from the input and marks the tab instead', async () => {
    // It is not a procedure input — it is the opt-in that makes a tab eligible for the
    // connection's auto-run-on-open setting.
    const client = makeCreators();

    await addQueryTab(client as never, { ...(QUERY_VARS as object), allowAutorun: true } as never);

    expect(mutateOf(client, 'addQuery').mock.calls[0]![0]).not.toHaveProperty('allowAutorun');
    expect(markTabAsFreshlyCreated).toHaveBeenCalledWith('tab-9');
  });

  it('takes one of allowAutorun and autorun; with both, only the push marks the tab', async () => {
    const client = makeCreators();
    const both = { ...(QUERY_VARS as object), allowAutorun: true, autorun: true } as const;
    // @ts-expect-error a caller passes one of the two
    await addQueryTab(client as never, both);
    expect(mutateOf(client, 'addQuery').mock.calls[0]![0]).toMatchObject({ autorun: true });
    expect(markTabAsFreshlyCreated).not.toHaveBeenCalled();
  });

  it('does not mark a generated tab as fresh — auto-running a delete is destructive', async () => {
    // The result viewer's four codegen tabs pass no `allowAutorun`, and this is what that
    // omission buys.
    await addQueryTab(makeCreators() as never, QUERY_VARS);

    expect(markTabAsFreshlyCreated).not.toHaveBeenCalled();
  });

  it('prefills the olas tab.get entry with the record the server returned', async () => {
    // What lets the editor render on activation instead of waiting for a fetch.
    const names: Creator[] = ['addQuery', 'addMarkdown', 'addClusterMonitor', 'addUserManagement'];
    for (const name of names) {
      tabWrite.mockClear();

      await runCreator(name, makeCreators());

      // A freshly created tab is a whole record from the sidecar, so it goes through
      // `replace` — which also supersedes any `tab.get` already outstanding for the id.
      expect(tabReplace, name).toHaveBeenCalledWith('tab-9', CREATED);
    }
  });

  it('toasts each creator own prefix for a failure', async () => {
    const cases: Array<[Creator, string]> = [
      ['addQuery', 'Failed to create tab'],
      ['addMarkdown', 'Failed to open markdown tab'],
      ['addClusterMonitor', 'Failed to open cluster monitor'],
      ['addUserManagement', 'Failed to open user management']
    ];

    for (const [name, prefix] of cases) {
      toast.error.mockClear();

      await expect(runCreator(name, makeCreators(name))).rejects.toThrow('boom');

      expect(toast.error, name).toHaveBeenCalledWith(prefix, { detail: 'boom' }, undefined);
    }
  });

  /**
   * A FORBIDDEN is an ordinary failure: write protection or a database refusal. Each creator
   * toasts it with its own prefix and opens no modal.
   */
  it('toasts a FORBIDDEN like any other failure and opens no modal', async () => {
    const cases: Array<[Creator, string]> = [
      ['addClusterMonitor', 'Failed to open cluster monitor'],
      ['addUserManagement', 'Failed to open user management']
    ];
    for (const [name, prefix] of cases) {
      openRegistry.mockClear();
      toast.error.mockClear();

      await expect(runCreator(name, makeCreators(name, forbiddenError))).rejects.toBeTruthy();

      expect(toast.error, name).toHaveBeenCalledTimes(1);
      expect(toast.error.mock.calls[0]?.[0], name).toBe(prefix);
      expect(openRegistry, name).not.toHaveBeenCalled();
    }
  });

  it('logs a failed query-tab creation, the app most common silent-failure report', async () => {
    // The only one of the four that logs; kept from the wrapper.
    await expect(runCreator('addQuery', makeCreators('addQuery'))).rejects.toThrow('boom');

    expect(logger.error).toHaveBeenCalledWith('Failed to create tab', expect.anything(), {
      errorMessage: 'boom'
    });
  });

  it('writes nothing to the cache when the creation fails', async () => {
    await expect(runCreator('addQuery', makeCreators('addQuery'))).rejects.toThrow();

    expect(tabWrite).not.toHaveBeenCalled();
    expect(markTabAsFreshlyCreated).not.toHaveBeenCalled();
  });

  it('rejects after handling — every caller either awaits or drops the promise explicitly', async () => {
    // The two fire-and-forget call sites (the result viewer's codegen tabs, the strip's "New
    // Markdown Tab") say so with an explicit `.catch(() => {})`; the rest await and branch.
    await expect(runCreator('addMarkdown', makeCreators('addMarkdown'))).rejects.toThrow('boom');
  });
});

// The tail

/** Reorder and rename, with one of them optionally rejecting. */
function makeTail(failing?: 'reorder' | 'updateTitle') {
  const ok = () => vi.fn(async (_vars: unknown) => ({}));
  const client = {
    tab: {
      reorder: { mutate: ok() },
      updateTitle: { mutate: ok() }
    }
  };
  if (failing) {
    client.tab[failing].mutate = vi.fn(async (_vars: unknown) => {
      throw new Error('boom');
    });
  }
  return client;
}

describe('reorderTabs', () => {
  it('patches the structure before the write and finalizes on success', async () => {
    await reorderTabs(makeTail() as never, { panelId: 'p1', tabIds: ['b', 'a'] });

    // Nothing is invalidated: the server broadcasts the new order and the patch already
    // matches it.
    expect(order).toEqual(['patch:getShell']);
    expect(snapshot.rollback).not.toHaveBeenCalled();
    expect(snapshot.finalize).toHaveBeenCalledTimes(1);
  });

  it('rolls the drag back and toasts when the write fails', async () => {
    // There is no non-optimistic variant here, unlike close/activate: a drag that snapped
    // back for a round-trip would be unusable, so both call sites patch first.
    await reorderTabs(makeTail('reorder') as never, { panelId: 'p1', tabIds: ['b', 'a'] });

    expect(order).toEqual(['patch:getShell', 'rollback']);
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to reorder tabs',
      { detail: 'boom' },
      undefined
    );
    expect(snapshot.finalize).toHaveBeenCalledTimes(1);
  });
});

describe('updateTabTitle — the sidebar-section inverse bridge', () => {
  it('refreshes the favourites list and the olas-owned tree section, in that order', async () => {
    // A renamed tab renames
    // the favourite it is linked to, so the sidebar's favourites section shows the old label
    // until this runs; the list is refreshed first because the tree's sync reads it.
    await updateTabTitle(makeTail() as never, { id: 'tab-1', title: 'Orders' });

    expect(order).toEqual([
      'patch:getShell',
      'invalidate:favoriteQueries.getAll',
      'refresh:sidebarTree.favorites'
    ]);
  });

  it('refreshes on the ROLLBACK path too — on settle, not on success', async () => {
    // Verbatim `onSettled`: the optimistic title was already written into the structure, so
    // the two caches have to be re-read whichever way the write goes.
    await updateTabTitle(makeTail('updateTitle') as never, { id: 'tab-1', title: 'Orders' });

    expect(order).toEqual([
      'patch:getShell',
      'rollback',
      'invalidate:favoriteQueries.getAll',
      'refresh:sidebarTree.favorites'
    ]);
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to update tab title',
      { detail: 'boom' },
      undefined
    );
  });
});

// Where a tab lives

/** The placement four, with one of them optionally rejecting. */
function makePlacement(failing?: 'moveToPanel' | 'splitAndMoveTab' | 'detachTab' | 'reattachTab') {
  const detached = { id: 'win-1', tabId: 'tab-1' };
  const client = {
    tab: { moveToPanel: { mutate: vi.fn(async (_v: unknown) => ({})) } },
    panel: { splitAndMoveTab: { mutate: vi.fn(async (_v: unknown) => ({})) } },
    window: {
      detachTab: { mutate: vi.fn(async (_v: unknown) => detached) },
      reattachTab: { mutate: vi.fn(async (_v: unknown) => ({ closedWindowId: 'win-1' })) }
    }
  };
  const fail = vi.fn(async (_v: unknown) => {
    throw new Error('boom');
  });
  if (failing === 'moveToPanel') client.tab.moveToPanel.mutate = fail as never;
  if (failing === 'splitAndMoveTab') client.panel.splitAndMoveTab.mutate = fail as never;
  if (failing === 'detachTab') client.window.detachTab.mutate = fail as never;
  if (failing === 'reattachTab') client.window.reattachTab.mutate = fail as never;
  return client;
}

describe('moveTabToPanel', () => {
  it('patches the structure first and finalizes on success', async () => {
    await moveTabToPanel(makePlacement() as never, { tabId: 'tab-1', targetPanelId: 'p2' });

    expect(order).toEqual(['patch:getShell']);
    expect(snapshot.finalize).toHaveBeenCalledTimes(1);
  });

  it('rolls the move back and toasts when it fails', async () => {
    await moveTabToPanel(makePlacement('moveToPanel') as never, {
      tabId: 'tab-1',
      targetPanelId: 'p2'
    });

    expect(order).toEqual(['patch:getShell', 'rollback']);
    expect(toast.error).toHaveBeenCalledWith('Failed to move tab', { detail: 'boom' }, undefined);
  });
});

describe('splitAndMoveTab', () => {
  it('cancels an in-flight shell fetch BEFORE the patch', async () => {
    // The patch invents a panel id the server has not seen, so a refetch landing after it
    // would paint the pre-split layout and strand the new panel. Same class as the
    // `updateCollapsedSections` clobber the item-6 review caught.
    await splitAndMoveTab(makePlacement() as never, {
      panelId: 'p1',
      tabId: 'tab-1',
      direction: 'horizontal',
      newPanelId: 'p2'
    });

    expect(order).toEqual(['cancel:getShell', 'patch:getShell']);
  });

  it('shows the split tip only after the server confirms', async () => {
    await splitAndMoveTab(makePlacement() as never, {
      panelId: 'p1',
      tabId: 'tab-1',
      direction: 'vertical',
      newPanelId: 'p2'
    });
    expect(tips.show).toHaveBeenCalledWith('split-panel');

    tips.show.mockClear();
    order.length = 0;

    await splitAndMoveTab(makePlacement('splitAndMoveTab') as never, {
      panelId: 'p1',
      tabId: 'tab-1',
      direction: 'vertical',
      newPanelId: 'p2'
    });
    // A "drag tabs between panels" hint for a split that never happened would be a lie.
    expect(tips.show).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to split panel',
      { detail: 'boom' },
      undefined
    );
    expect(order).toEqual(['cancel:getShell', 'patch:getShell', 'rollback']);
  });

  it('mints a panel id when the caller does not supply one', async () => {
    const client = makePlacement();

    await splitAndMoveTab(client as never, {
      panelId: 'p1',
      tabId: 'tab-1',
      direction: 'horizontal'
    });

    const vars = client.panel.splitAndMoveTab.mutate.mock.calls[0]![0] as { newPanelId: string };
    expect(vars.newPanelId).toEqual(expect.any(String));
    expect(vars.newPanelId.length).toBeGreaterThan(0);
  });
});

describe('detachTab / reattachTab', () => {
  it('opens the OS window for the record the sidecar allocated', async () => {
    await detachTab(makePlacement() as never, { tabId: 'tab-1' });

    expect(webviewWindows).toEqual([
      ['win-1', expect.objectContaining({ url: 'index.html#/detached/tab-1' })]
    ]);
  });

  it('opens no window when the detach fails, and toasts', async () => {
    // Honest note on this one: `detachTab` guards the path twice — the `catch` returns AND
    // the `if (!result) return` follows — so neither line is *individually* load-bearing
    // (dropping either alone leaves this green). The claim is what matters and it holds;
    // the redundancy is the wrapper's own shape, kept rather than tidied mid-migration.
    await detachTab(makePlacement('detachTab') as never, { tabId: 'tab-1' });

    expect(webviewWindows).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('Failed to detach tab', { detail: 'boom' }, undefined);
  });

  it('rejects on a failed reattach — the detached window keeps itself open', async () => {
    // `DetachedWindow`'s handler awaits this to decide whether to close, and catches to
    // clear the guard that suppresses its close-request cleanup.
    await expect(
      reattachTab(makePlacement('reattachTab') as never, { tabId: 'tab-1' })
    ).rejects.toThrow('boom');
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to reattach tab',
      { detail: 'boom' },
      undefined
    );
  });

  it('hands the result back so the caller can close its window', async () => {
    await expect(reattachTab(makePlacement() as never, { tabId: 'tab-1' })).resolves.toEqual({
      closedWindowId: 'win-1'
    });
  });
});
