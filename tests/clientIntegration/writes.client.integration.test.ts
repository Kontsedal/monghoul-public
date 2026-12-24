/**
 * The shared tab, panel and window writes: `data/writes/*`.
 *
 * **Why this file calls the writes directly, and why that is still this layer's job.** These
 * are not controller methods: `data/writes/tabs.ts` exports plain functions taking the tRPC
 * client as their first argument, and their callers are almost all React
 * (`workspace/tabPanel/useTabActions.tsx`, `workspace/layout/useWorkspaceLayoutController.ts`,
 * `useAppController.tsx`, `hooks/useGlobalCommands.ts`). So this file plays those callers, exactly
 * as `aggregationBuilder.client.integration.test.ts` plays its bridge: it hands over `harness.trpc` (the same
 * client the tree uses) and then asserts through the tree: `root.shell`, the tab collection,
 * the toasts, the modal stack. Nothing is stubbed; the sidecar answers every call.
 *
 * What that buys, and it is the point of the block: **`writes/shellPatches.ts` is the app's
 * optimistic model of its own workspace**: close, activate, reorder, rename, move and split,
 * each patching `getShellQuery` before the round trip and rolling back if the sidecar refuses.
 * Every branch in it is a structural edge case (the panel a move empties, the layout split that
 * collapses back to a single panel, the active tab that has to move to a neighbour), and each
 * one is driven here against a real workspace and then confirmed against the sidecar's own copy.
 *
 * Two mechanics worth knowing:
 *
 *  1. **An optimistic patch is observable BEFORE its await** (trap 19), so the close / move /
 *     split cases call the write, assert, and await afterwards.
 *  2. **A modal a write opens goes through the MODULE-level `modalService`** (trap 24), not
 *     `deps.modals`, so this file installs `harness.fakes.installModalService()`.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getShellQuery } from '@renderer/data/queries/workspace';
import {
  addFavoriteFromTab,
  type FavoriteQueryRecord,
  openFavorite,
  openFavoriteOn,
  UNAVAILABLE_FAVORITE_TEXT
} from '@renderer/data/writes/favorites';
import {
  activateTabOptimistically,
  addClusterMonitorTab,
  addQueryTab,
  cloneTab,
  detachTab,
  moveTabToPanel,
  removeTabOptimistically,
  reorderTabs,
  restoreTab,
  splitAndMoveTab,
  updateTabTitle
} from '@renderer/data/writes/tabs';
import type { DocumentSelectionState } from '@renderer/results/documentSelection';
import { ViewType } from '@renderer/results/values/resultTypes';
import { consumeFreshTab } from '@renderer/utils/freshTabs';
import type { LayoutNode, WorkspaceShell } from '@shared/types';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { RD_FIXTURE_USERS, RD_SERVERS, rdFixtureHost } from '@tests/helpers/servers/redisFixture';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const COLLECTION = 'orders';

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let disposeModalService: () => void;
let disposeToastService: () => void;
let disposeTipsService: (() => void) | undefined;
/** The workspace's original single panel, read once the shell has loaded. */
let mainPanelId: string;

function shell(): WorkspaceShell {
  const current = harness.root.api.shell.peek();
  if (!current) throw new Error('the shell has not loaded');
  return current;
}

function panelIds(): string[] {
  return Object.keys(shell().panels);
}

function tabIdsIn(panelId: string): string[] {
  return shell().panels[panelId]?.tabIds ?? [];
}

function mainLayout(): LayoutNode {
  const main = shell().windows.find((w) => w.type === 'main');
  if (!main) throw new Error('no main window');
  return main.layout;
}

/** The panel a tab is in right now — a split needs its source panel by id. */
function findPanelFor(tabId: string): string {
  const found = Object.values(shell().panels).find((panel) => panel.tabIds.includes(tabId));
  if (!found) throw new Error(`no panel holds ${tabId}`);
  return found.id;
}

/** Every panel id the layout tree mentions, in order — what the user actually sees. */
function layoutPanels(node: LayoutNode = mainLayout()): string[] {
  return node.type === 'panel' ? [node.panelId] : node.children.flatMap((c) => layoutPanels(c));
}

/**
 * A new query tab through the app's own creator, waited onto the shell — the server
 * broadcasts `workspace:tab-added`, which is what puts it in the structure.
 */
async function newTab(title: string, panelId?: string): Promise<string> {
  const created = await addQueryTab(harness.trpc, {
    connectionId: target.connectionId,
    dbName: fixture.dbName,
    code: `db.collection('${COLLECTION}').find({})`,
    title,
    ...(panelId ? { panelId } : {})
  });
  await waitFor(
    () => Object.values(shell().panels).some((panel) => panel.tabIds.includes(created.id)),
    { label: `${title} reaches the shell` }
  );
  return created.id;
}

/**
 * Back to one empty panel — and **whichever panel survived becomes the new `mainPanelId`**.
 * A split can retire the original outright (the case below where the source panel's last tab
 * leaves), so a reset that insisted on the id it started with would wedge every later case.
 */
async function resetWorkspace(): Promise<void> {
  const persisted = await harness.trpc.workspace.getShell.query();
  for (const panel of Object.values(persisted.panels)) {
    for (const tabId of panel.tabIds) {
      await harness.trpc.tab.remove.mutate({ id: tabId }).catch(() => {});
    }
  }
  // The renderer closes a panel by removing its last tab (`tab.remove` retires an emptied panel),
  // so the loop above leaves one panel. No route removes a panel by id.
  await getShellQuery.invalidateAll();
  await waitFor(() => panelIds().length === 1 && tabIdsIn(panelIds()[0]!).length === 0, {
    label: 'the workspace is back to one empty panel'
  });
  mainPanelId = panelIds()[0]!;
}

beforeAll(async () => {
  // Three documents, because the selection case at the bottom selects two of them by index
  // and a selection pointing at rows that are not there would prove nothing.
  fixture = await seedCollection('writes', COLLECTION, [
    { _id: 'o1', region: 'eu' },
    { _id: 'o2', region: 'us' },
    { _id: 'o3', region: 'eu' }
  ]);
  harness = await createIntegrationHarness();
  // Both halves of trap 24: a shared write module has no `ctx`, so its modals AND its error
  // toasts go to the module-level singletons. Unregistered, each one drops with a warning and
  // "the failed write told the user" is unassertable.
  disposeModalService = harness.fakes.installModalService();
  disposeToastService = harness.fakes.installToastService();
  // The third singleton of the same family: `splitPanel` shows `split-panel` through the
  // module-level `tipsService` (`writes/tabs.ts:499`), which has no `ctx` to reach `deps.tips`.
  // Unregistered it warned on every split case; registered, the tip is assertable.
  disposeTipsService = harness.fakes.installTipsService();
  target = await arrangeConnection(harness, {
    label: 'writes',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  await waitFor(() => harness.root.api.shell.peek() !== undefined, { label: 'the shell loads' });
  mainPanelId = panelIds()[0]!;
}, 90_000);

afterEach(async () => {
  await resetWorkspace();
  harness.faults.clear();
  harness.fakes.reset();
});

afterAll(async () => {
  disposeModalService?.();
  disposeToastService?.();
  disposeTipsService?.();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('restoring with an empty history', () => {
  /**
   * **This has to be the file's first case.** The sidecar keeps closed tabs for the session,
   * and every case after this one closes at least one (`afterEach` empties the workspace), so
   * "nothing to restore" exists exactly once per sidecar — the same shape as trap 27's
   * once-per-process arms.
   */
  it('reports an empty history as information rather than as a failure', async () => {
    // The sidecar reports nothing-to-restore as a REJECTION, and the app reports it as
    // information — matched on the message, because there is no code for it.
    await restoreTab(harness.trpc, {});
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'info',
      message: 'No closed tabs to restore'
    });
  });
});

describe('closing a tab', () => {
  it('paints the close before the round trip, and moves the active tab to a neighbour', async () => {
    const first = await newTab('first');
    const second = await newTab('second');
    const third = await newTab('third');
    await waitFor(() => shell().panels[mainPanelId]?.activeTabId === third, {
      label: 'the newest tab is active'
    });

    // The middle one, with the active tab elsewhere: the patch is visible synchronously.
    const closing = removeTabOptimistically(harness.trpc, { id: second });
    expect(tabIdsIn(mainPanelId)).toEqual([first, third]);
    expect(shell().tabMeta[second]).toBeUndefined();
    expect(shell().panels[mainPanelId]?.activeTabId).toBe(third);
    await closing;

    // …and the sidecar agrees, which is what makes the optimism honest.
    const persisted = await harness.trpc.workspace.getShell.query();
    expect(persisted.panels[mainPanelId]?.tabIds).toEqual([first, third]);

    // Closing the ACTIVE tab hands activation to the one that takes its index — the last
    // survivor when it was last.
    await removeTabOptimistically(harness.trpc, { id: third });
    expect(tabIdsIn(mainPanelId)).toEqual([first]);
    expect(shell().panels[mainPanelId]?.activeTabId).toBe(first);

    // A tab id no panel holds leaves the structure untouched (and still asks the sidecar,
    // which is where the error toast would come from).
    const before = shell();
    await removeTabOptimistically(harness.trpc, { id: 'no-such-tab' });
    expect(tabIdsIn(mainPanelId)).toEqual([first]);
    expect(shell().tabMeta[first]).toEqual(before.tabMeta[first]);
  }, 60_000);
});

describe('activating, reordering and renaming', () => {
  it('activates optimistically, and ignores a tab that is in no panel', async () => {
    const first = await newTab('first');
    const second = await newTab('second');

    await activateTabOptimistically(harness.trpc, { id: first });
    expect(shell().panels[mainPanelId]?.activeTabId).toBe(first);
    expect(shell().activePanelId).toBe(mainPanelId);
    const persisted = await harness.trpc.workspace.getShell.query();
    expect(persisted.panels[mainPanelId]?.activeTabId).toBe(first);

    // Unknown id: the scan finds no panel and the shell is returned as it was. The write
    // still goes out — the sidecar's answer is what the toast would report.
    await activateTabOptimistically(harness.trpc, { id: 'no-such-tab' });
    expect(shell().panels[mainPanelId]?.activeTabId).toBe(first);
    expect(tabIdsIn(mainPanelId)).toEqual([first, second]);
  }, 60_000);

  it('reorders a panel’s tabs, and leaves an unknown panel alone', async () => {
    const first = await newTab('first');
    const second = await newTab('second');
    const third = await newTab('third');

    const reordering = reorderTabs(harness.trpc, {
      panelId: mainPanelId,
      tabIds: [third, first, second]
    });
    expect(tabIdsIn(mainPanelId)).toEqual([third, first, second]);
    await reordering;
    const persisted = await harness.trpc.workspace.getShell.query();
    expect(persisted.panels[mainPanelId]?.tabIds).toEqual([third, first, second]);

    // A panel the shell does not hold: the patch is a no-op, and the sidecar's rejection
    // rolls back nothing because nothing was written.
    await reorderTabs(harness.trpc, { panelId: 'no-such-panel', tabIds: [first] });
    expect(tabIdsIn(mainPanelId)).toEqual([third, first, second]);
  }, 60_000);

  it('renames through tabMeta, and ignores a tab that has no meta entry', async () => {
    const first = await newTab('first');

    const renaming = updateTabTitle(harness.trpc, { id: first, title: 'Renamed' });
    expect(shell().tabMeta[first]?.title).toBe('Renamed');
    await renaming;
    const persisted = await harness.trpc.workspace.getShell.query();
    expect(persisted.tabMeta[first]?.title).toBe('Renamed');

    // No meta entry, no patch — the title lives in the structure, not on the tab body.
    await updateTabTitle(harness.trpc, { id: 'no-such-tab', title: 'Ghost' });
    expect(shell().tabMeta['no-such-tab']).toBeUndefined();
    expect(shell().tabMeta[first]?.title).toBe('Renamed');
  }, 60_000);
});

describe('splitting and moving between panels', () => {
  it('splits a panel in two, then collapses it again when the last tab leaves', async () => {
    const first = await newTab('first');
    const second = await newTab('second');
    const newPanelId = crypto.randomUUID();

    // A split with a sibling left behind: the layout gains a split node with both panels.
    const splitting = splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: second,
      direction: 'horizontal',
      newPanelId
    });
    expect(tabIdsIn(mainPanelId)).toEqual([first]);
    expect(tabIdsIn(newPanelId)).toEqual([second]);
    expect(shell().activePanelId).toBe(newPanelId);
    expect(layoutPanels()).toEqual([mainPanelId, newPanelId]);
    expect(mainLayout().type).toBe('split');
    await splitting;

    const persisted = await harness.trpc.workspace.getShell.query();
    expect(Object.keys(persisted.panels)).toHaveLength(2);
    expect(persisted.panels[newPanelId]?.tabIds).toEqual([second]);

    // Moving the new panel's ONLY tab back empties it, so the panel goes and the split
    // collapses to the single surviving panel.
    const moving = moveTabToPanel(harness.trpc, { tabId: second, targetPanelId: mainPanelId });
    expect(tabIdsIn(mainPanelId)).toEqual([first, second]);
    expect(shell().panels[newPanelId]).toBeUndefined();
    expect(layoutPanels()).toEqual([mainPanelId]);
    expect(mainLayout()).toEqual({ type: 'panel', panelId: mainPanelId });
    expect(shell().activePanelId).toBe(mainPanelId);
    await moving;
  }, 60_000);

  it('replaces the panel outright when the split takes its last tab', async () => {
    const only = await newTab('only');
    const newPanelId = crypto.randomUUID();

    // Nothing is left behind, so there is no split to insert: the new panel takes the old
    // one's place in the layout and the empty source is dropped.
    const splitting = splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: only,
      direction: 'vertical',
      newPanelId
    });
    expect(shell().panels[mainPanelId]).toBeUndefined();
    expect(tabIdsIn(newPanelId)).toEqual([only]);
    expect(mainLayout()).toEqual({ type: 'panel', panelId: newPanelId });
    await splitting;

    // The sidecar's own answer is the same shape — which is what makes the patch a model
    // rather than a guess.
    await getShellQuery.invalidateAll();
    await waitFor(() => panelIds().length === 1, { label: 'the server agrees on one panel' });
    expect(tabIdsIn(panelIds()[0]!)).toEqual([only]);
  }, 60_000);

  it('declines a move that has nowhere to go', async () => {
    const first = await newTab('first');
    const second = await newTab('second');
    const newPanelId = crypto.randomUUID();
    await splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: second,
      direction: 'horizontal',
      newPanelId
    });

    const before = shell();
    // The tab is already there.
    await moveTabToPanel(harness.trpc, { tabId: second, targetPanelId: newPanelId });
    expect(tabIdsIn(newPanelId)).toEqual([second]);
    expect(shell().panels).toEqual(before.panels);

    // No panel holds this tab at all.
    await moveTabToPanel(harness.trpc, { tabId: 'no-such-tab', targetPanelId: mainPanelId });
    expect(shell().panels).toEqual(before.panels);

    // The target does not exist — the patch bails before touching the source. **The write is
    // blocked on the way out**, and that is not tidiness: the client guard stops the PATCH but
    // not the call, and the sidecar's own `moveTabToPanel` is not transactional — a move to a
    // panel that does not exist leaves `activePanelId` dangling, and the sibling split below
    // orphans a panel and deletes the one the layout still points at, after which every new
    // tab fails with a FOREIGN KEY error. Both are filed; here the client branch is the
    // subject, so the fault link keeps the sidecar out of it.
    harness.faults.failNext('tab.moveToPanel', new Error('never reaches the wire'));
    await moveTabToPanel(harness.trpc, { tabId: second, targetPanelId: 'no-such-panel' });
    expect(tabIdsIn(newPanelId)).toEqual([second]);
    expect(tabIdsIn(mainPanelId)).toEqual([first]);

    // And a split whose source panel is not in the shell.
    harness.faults.failNext('panel.splitAndMoveTab', new Error('never reaches the wire'));
    await splitAndMoveTab(harness.trpc, {
      panelId: 'no-such-panel',
      tabId: first,
      direction: 'horizontal',
      newPanelId: crypto.randomUUID()
    });
    expect(panelIds()).toHaveLength(2);
  }, 60_000);

  it('nests a second split, and collapses only the half that emptied', async () => {
    const first = await newTab('first');
    const second = await newTab('second');
    const third = await newTab('third');
    const panelB = crypto.randomUUID();
    const panelC = crypto.randomUUID();

    // Two splits off the same source: the layout becomes a TREE, which is the only shape in
    // which `removePanelFromLayout` has to keep a sibling rather than collapse onto it.
    await splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: second,
      direction: 'horizontal',
      newPanelId: panelB
    });
    await splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: third,
      direction: 'vertical',
      newPanelId: panelC
    });
    // Waited, not read: `splitAndMoveTab` resolves on the server's answer, and the shell this
    // reads arrives on the invalidation the sidecar broadcasts behind it. Two of these were
    // CI-only failures — the local machine happened to see the refetch land first (2026-08-19).
    await waitFor(() => panelIds().length === 3, { label: 'both splits on the shell' });
    expect(panelIds().sort()).toEqual([mainPanelId, panelB, panelC].sort());
    expect(layoutPanels().sort()).toEqual([mainPanelId, panelB, panelC].sort());
    expect(mainLayout().type).toBe('split');

    // Emptying one of the three collapses its own split node and leaves the other two.
    const closing = removeTabOptimistically(harness.trpc, { id: third });
    expect(shell().panels[panelC]).toBeUndefined();
    expect(layoutPanels().sort()).toEqual([mainPanelId, panelB].sort());
    await closing;
    expect(tabIdsIn(mainPanelId)).toEqual([first]);
  }, 60_000);

  it('moves a tab that is not its panel’s active one', async () => {
    const first = await newTab('first');
    const second = await newTab('second');
    const panelB = crypto.randomUUID();
    await splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: second,
      direction: 'horizontal',
      newPanelId: panelB
    });
    const third = await newTab('third', mainPanelId);
    await activateTabOptimistically(harness.trpc, { id: third });
    expect(shell().panels[mainPanelId]?.activeTabId).toBe(third);

    // `first` is not the active tab, so the source panel's activation must NOT move.
    const moving = moveTabToPanel(harness.trpc, { tabId: first, targetPanelId: panelB });
    expect(shell().panels[mainPanelId]?.activeTabId).toBe(third);
    expect(tabIdsIn(panelB)).toEqual([second, first]);
    expect(shell().panels[panelB]?.activeTabId).toBe(first);
    await moving;

    // The same rule on the split path: splitting an inactive tab out leaves activation alone.
    const panelC = crypto.randomUUID();
    const splitting = splitAndMoveTab(harness.trpc, {
      panelId: panelB,
      tabId: second,
      direction: 'vertical',
      newPanelId: panelC
    });
    expect(shell().panels[panelB]?.activeTabId).toBe(first);
    expect(tabIdsIn(panelC)).toEqual([second]);
    await splitting;
  }, 60_000);

  it('drops the panel a close empties, and hands the active panel to a survivor', async () => {
    const first = await newTab('first');
    const second = await newTab('second');
    const newPanelId = crypto.randomUUID();
    await splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: second,
      direction: 'horizontal',
      newPanelId
    });
    expect(shell().activePanelId).toBe(newPanelId);

    // Closing the second panel's only tab: the panel goes with it, the layout collapses,
    // and `activePanelId` — which pointed at the panel being removed — moves to the panel
    // that still has tabs.
    const closing = removeTabOptimistically(harness.trpc, { id: second });
    expect(shell().panels[newPanelId]).toBeUndefined();
    expect(layoutPanels()).toEqual([mainPanelId]);
    expect(shell().activePanelId).toBe(mainPanelId);
    expect(tabIdsIn(mainPanelId)).toEqual([first]);
    await closing;

    // The other arm of the same cleanup: the emptied panel is NOT the active one, so the
    // active panel stays exactly where the user put it.
    const other = await newTab('other');
    const panelB = crypto.randomUUID();
    await splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: other,
      direction: 'horizontal',
      newPanelId: panelB
    });
    await activateTabOptimistically(harness.trpc, { id: first });
    // Same reason as the split above: the optimistic patch lands at once, and the refetch behind
    // the write can arrive either side of this read.
    await waitFor(() => shell().activePanelId === mainPanelId, {
      label: 'the activation on the shell'
    });
    // Read before the await, as everywhere else in this file: after it, the invalidation the
    // sidecar broadcasts has already refetched the shell and what is on screen is the
    // server's copy rather than the patch.
    const secondClose = removeTabOptimistically(harness.trpc, { id: other });
    expect(shell().panels[panelB]).toBeUndefined();
    expect(shell().activePanelId).toBe(mainPanelId);
    await secondClose;
  }, 60_000);
});

describe('the writes that only talk to the server', () => {
  it('restores a tab that was closed', async () => {
    const first = await newTab('restore me');
    await removeTabOptimistically(harness.trpc, { id: first });
    await waitFor(() => !tabIdsIn(mainPanelId).includes(first), { label: 'the tab is closed' });

    await restoreTab(harness.trpc, {});
    await waitFor(() => tabIdsIn(mainPanelId).length === 1, { label: 'the tab comes back' });
    expect(harness.fakes.toasts.filter((t) => t.level === 'error')).toEqual([]);
  }, 60_000);

  it('clones a tab into the same panel', async () => {
    const first = await newTab('cloneable');

    await cloneTab(harness.trpc, { id: first });
    await waitFor(() => tabIdsIn(mainPanelId).length === 2, {
      label: 'the clone reaches the strip'
    });
    const clone = tabIdsIn(mainPanelId).find((id) => id !== first)!;
    const body = await harness.trpc.tab.get.query({ id: clone });
    expect(body?.type).toBe('query');
  }, 60_000);

  it('opens a codeless query tab', async () => {
    // `code: ''` skips the formatter entirely — the arm every generated helper tab takes.
    // The sidecar then seeds its own default query, so an empty string in is not an empty
    // string out; what this pins is that nothing was formatted on the way.
    const created = await addQueryTab(harness.trpc, {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      code: '',
      title: 'no code'
    });
    expect(created.id).toBeTruthy();
    await waitFor(() => tabIdsIn(mainPanelId).includes(created.id), {
      label: 'the codeless tab reaches the shell'
    });
  }, 60_000);

  it('reports an ordinary failure on every path', async () => {
    const first = await newTab('first');
    // `addQueryTab` is the one of the four that ALSO logs, through the module-level `logger`
    // rather than `deps.log` (`writes/tabs.ts:280`) — so the fake log cannot catch it and it
    // reached the console on a green run. Captured and asserted at the end: that log is
    // deliberate ("the app's most common 'nothing happened when I double-clicked' report"),
    // so proving it fires is worth more than letting it print.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Each of these reports a failure with a toast, which is what a user sees when the
    // sidecar is unhappy.
    harness.faults.failNext('tab.restoreTab', new Error('database is locked'));
    await restoreTab(harness.trpc, {});
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to restore tab',
      detail: 'database is locked'
    });

    harness.faults.failNext('tab.clone', new Error('database is locked'));
    await cloneTab(harness.trpc, { id: first });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to clone tab',
      detail: 'database is locked'
    });

    harness.faults.failNext('tab.addQuery', new Error('database is locked'));
    await expect(
      addQueryTab(harness.trpc, {
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        code: '',
        title: 'doomed'
      })
    ).rejects.toThrow();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to create tab',
      detail: 'database is locked'
    });

    // The shared creator behind the three non-query tab types reports the same way.
    harness.faults.failNext('tab.addClusterMonitor', new Error('database is locked'));
    await expect(
      addClusterMonitorTab(harness.trpc, {
        connectionId: target.connectionId,
        title: 'Cluster Monitor'
      })
    ).rejects.toThrow();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to open cluster monitor',
      detail: 'database is locked'
    });
    expect(harness.fakes.modals.opened).toEqual([]);

    // And the autorun latch, which only the user-initiated openers pass — never the generated
    // helper tabs, because auto-running a delete is destructive.
    const autorun = await addQueryTab(harness.trpc, {
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      code: "db.collection('orders').find({})",
      title: 'autorun',
      allowAutorun: true
    });
    expect(consumeFreshTab(autorun.id)).toBe(true);

    // The one logged report of the four, asserted rather than printed.
    expect(errorSpy.mock.calls.map(([first_]) => first_)).toContain(
      '[ERROR] Failed to create tab: database is locked'
    );
    errorSpy.mockRestore();
  }, 60_000);

  it('ignores a detach the sidecar cannot place', async () => {
    const first = await newTab('detachable');

    // A call that resolves with nothing. Substituted, because the sidecar
    // answers `NOT_FOUND` rather than `null` for a tab it cannot place — the guard is
    // defensive, and the alternative (a real detach) needs a Tauri webview this runner has
    // no host for.
    harness.faults.answerNext('window.detachTab', null);
    harness.fakes.toasts.length = 0;
    await detachTab(harness.trpc, { tabId: first });
    expect(harness.fakes.toasts).toEqual([]);
  }, 60_000);
});

describe('the favourite writes', () => {
  it('reports a failed save, and patches only a tab body it already holds', async () => {
    const first = await newTab('favourite me');

    // A plain failure takes the toast arm.
    harness.faults.failNext('favoriteQueries.addFromTab', new Error('disk is full'));
    await expect(
      addFavoriteFromTab(harness.trpc, { tabId: first, name: 'Saved' })
    ).rejects.toThrow();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to save favorite',
      detail: 'disk is full'
    });
    expect(harness.fakes.modals.opened).toEqual([]);

    // A tab the cache has never held: the body patch finds no `prev` and leaves the entry
    // absent rather than inventing one, while the structure's title is patched anyway.
    const bare = await harness.trpc.tab.addQuery.mutate({
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      code: '',
      title: 'never opened'
    });
    await waitFor(() => tabIdsIn(mainPanelId).includes(bare.id), {
      label: 'the bare tab reaches the shell'
    });
    const favorite = await addFavoriteFromTab(harness.trpc, {
      tabId: bare.id,
      name: 'From a bare tab'
    });
    expect(favorite.name).toBe('From a bare tab');
    await waitFor(() => shell().tabMeta[bare.id]?.title === 'From a bare tab', {
      label: 'the strip title follows the favourite'
    });

    // The body patch's other arm: a tab the cache holds NOTHING for. Every tab in the shell
    // has a member subscribing to its body, so the only such id is one the shell does not
    // carry — which means the favourite has to be answered rather than created (F). The patch
    // must leave the entry absent instead of inventing a body from a favourite.
    harness.faults.answerNext('favoriteQueries.addFromTab', { id: 'fav-ghost', name: 'Ghost' });
    const ghost = await addFavoriteFromTab(harness.trpc, {
      tabId: 'no-such-tab',
      name: 'Ghost'
    });
    expect(ghost.id).toBe('fav-ghost');
    expect(shell().tabMeta['no-such-tab']).toBeUndefined();
    await harness.trpc.favoriteQueries.remove.mutate({ id: favorite.id }).catch(() => {});
  }, 60_000);
});

/**
 * Opening a saved query: `openFavorite` and the connection picker's `openFavoriteOn`. A SQL saved
 * query opens as a draft and a Redis saved command as a console, each linked to the saved query.
 * The SQLite file is the test's own and the Redis profile only names a server: opening a console
 * reads no server, so neither needs a fixture.
 */
describe('opening a saved query', () => {
  let dir = '';
  let liteId = '';
  let redisId = '';
  let otherRedisId = '';
  const SQL_TEXT = 'select id from orders_local';

  /** The saved query as `favoriteQueries.getAll` hands it to the sidebar. */
  async function record(id: string): Promise<FavoriteQueryRecord> {
    const all = await harness.trpc.favoriteQueries.getAll.query();
    const found = all.find((row) => row.id === id);
    if (!found) throw new Error(`no saved query ${id}`);
    return found;
  }

  /** The tab bodies that name `favoriteId`, from the sidecar's own copy. */
  async function tabsOf(favoriteId: string) {
    const workspace = await harness.trpc.workspace.get.query();
    return Object.values(workspace?.tabs ?? {}).filter(
      (tab) => 'favoriteId' in tab && tab.favoriteId === favoriteId
    );
  }

  /** What the tree sent to `path` since `from`. */
  const sent = (path: string, from: number) =>
    harness.faults.observed
      .slice(from)
      .filter((call) => call.path === path)
      .map((call) => call.input);

  /** A saved query made from a SQLite draft of `SQL_TEXT`, with the draft closed again. */
  async function savedSqlQuery(name: string): Promise<FavoriteQueryRecord> {
    const draft = await harness.trpc.providerTabs.create.mutate({
      connectionId: liteId,
      request: {
        version: 1,
        providerId: 'sqlite',
        kind: 'sql',
        database: 'main',
        schema: null,
        text: SQL_TEXT,
        parameters: []
      }
    });
    const saved = await addFavoriteFromTab(harness.trpc, { tabId: draft.id, name });
    await harness.trpc.tab.remove.mutate({ id: draft.id });
    return record(saved.id);
  }

  /** A saved command made from a Redis console of `text`, with the console closed again. */
  async function savedCommand(name: string, text: string): Promise<FavoriteQueryRecord> {
    const { tab } = await harness.trpc.redisTabs.openConsole.mutate({
      connectionId: redisId,
      database: 2,
      text
    });
    const saved = await addFavoriteFromTab(harness.trpc, { tabId: tab.id, name });
    await harness.trpc.tab.remove.mutate({ id: tab.id });
    return record(saved.id);
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'monghoul-writes-favorites-'));
    const file = join(dir, 'saved.db');
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE orders_local (id INTEGER PRIMARY KEY, total REAL)');
    db.close();
    const grant = await harness.sidecar.grant(file, 'read');
    liteId = (
      await harness.trpc.providerProfiles.create.mutate({
        profile: {
          providerId: 'sqlite',
          name: 'Saved queries file',
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-only' },
          file: { grant, intent: 'open' }
        }
      })
    ).id;
    const redisProfile = (name: string) =>
      harness.trpc.providerProfiles.create.mutate({
        profile: {
          providerId: 'redis',
          name,
          color: null,
          storeResultDocs: null,
          writeProtection: null,
          savePassword: true,
          config: {
            version: 1,
            host: rdFixtureHost(),
            port: RD_SERVERS.valkey8.port,
            database: 0,
            username: RD_FIXTURE_USERS.admin.user,
            tls: { mode: 'disable' },
            connectTimeoutMs: 5000,
            queryTimeoutMs: 30_000,
            accessMode: 'read-write',
            keySeparator: ':',
            scanCount: 500,
            databaseFilter: 'with-keys'
          },
          secrets: {
            password: { action: 'set', value: RD_FIXTURE_USERS.admin.password, persist: true },
            sshPassword: { action: 'keep' }
          }
        }
      });
    redisId = (await redisProfile('Saved commands')).id;
    otherRedisId = (await redisProfile('Other commands')).id;
  }, 60_000);

  afterAll(() => {
    // The shared sidecar may still hold the file open; the temp dir is disposable.
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });

  it('a SQL saved query opens as a formatted draft linked to it, runs once here, and records the use', async () => {
    const favorite = await savedSqlQuery('Local orders');
    const from = harness.faults.observed.length;
    const pending: boolean[] = [];

    const opened = await openFavorite(harness.trpc, favorite, {
      onPending: (value) => pending.push(value)
    });

    expect(opened).toBe('tab');
    expect(pending).toEqual([true, false]);
    const [input] = sent('providerTabs.create', from) as Array<Record<string, unknown>>;
    expect(input).toMatchObject({
      connectionId: liteId,
      request: { providerId: 'sqlite', database: 'main', text: SQL_TEXT },
      title: 'Local orders',
      favoriteId: favorite.id,
      format: true
    });
    expect(input).not.toHaveProperty('autorun');
    const [tab] = await tabsOf(favorite.id);
    expect(tab).toMatchObject({ type: 'provider-query', connectionId: liteId });
    // It runs once where it opened: the new tab is marked, and the sidecar was not asked to run it.
    expect(consumeFreshTab(tab!.id)).toBe(true);
    expect(sent('favoriteQueries.updateLastUsed', from)).toEqual([{ id: favorite.id }]);

    // A second open finds the tab and activates it rather than opening another.
    const before = harness.faults.observed.length;
    await expect(openFavorite(harness.trpc, favorite)).resolves.toBe('tab');
    expect(sent('providerTabs.create', before)).toEqual([]);
    expect(await tabsOf(favorite.id)).toHaveLength(1);
    await waitFor(
      () => Object.values(shell().panels).some((panel) => panel.activeTabId === tab!.id),
      { label: 'the open tab is active' }
    );
  }, 60_000);

  it('opened for the main window, the sidecar is asked to run it, and the main window marks it from the push', async () => {
    const favorite = await savedSqlQuery('Run in main');
    const from = harness.faults.observed.length;
    await openFavorite(harness.trpc, favorite, { inMainWindow: true });
    expect(sent('providerTabs.create', from)).toEqual([
      expect.objectContaining({ favoriteId: favorite.id, autorun: true })
    ]);
    // This tree is the main window: the sidecar's tab-added push carries the run and marks the tab.
    const [tab] = await tabsOf(favorite.id);
    await waitFor(() => consumeFreshTab(tab!.id), { label: 'the push marks the tab' });
  }, 60_000);

  it('the picker opens a SQL saved query on the chosen connection, linked, and runs nothing', async () => {
    const favorite = await savedSqlQuery('Picked');
    const from = harness.faults.observed.length;
    await openFavoriteOn(harness.trpc, favorite, liteId, 'main');
    const [input] = sent('providerTabs.create', from) as Array<Record<string, unknown>>;
    expect(input).toMatchObject({ connectionId: liteId, favoriteId: favorite.id, format: true });
    expect(input).not.toHaveProperty('autorun');
    const [tab] = await tabsOf(favorite.id);
    expect(consumeFreshTab(tab!.id)).toBe(false);
    expect(sent('favoriteQueries.updateLastUsed', from)).toEqual([{ id: favorite.id }]);
  }, 60_000);

  it('a Redis saved command opens a console with its text, linked to it, and runs nothing', async () => {
    const favorite = await savedCommand('Hot keys', 'GET hot:1');
    expect(favorite.request).toMatchObject({ kind: 'command', database: '2' });
    const from = harness.faults.observed.length;

    await expect(openFavorite(harness.trpc, favorite)).resolves.toBe('tab');

    expect(sent('redisTabs.openConsole', from)).toEqual([
      {
        connectionId: redisId,
        database: 2,
        text: 'GET hot:1',
        title: 'Hot keys',
        favoriteId: favorite.id
      }
    ]);
    expect(sent('redisTabs.execute', from)).toEqual([]);
    expect(await tabsOf(favorite.id)).toEqual([
      expect.objectContaining({ type: 'redis', connectionId: redisId })
    ]);
  }, 60_000);

  it('the picker opens a Redis saved command on another connection unlinked, in the chosen database', async () => {
    const favorite = await savedCommand('Elsewhere', 'DBSIZE');
    const from = harness.faults.observed.length;
    await openFavoriteOn(harness.trpc, favorite, otherRedisId, '5');
    expect(sent('redisTabs.openConsole', from)).toEqual([
      { connectionId: otherRedisId, database: 5, text: 'DBSIZE', title: 'Elsewhere' }
    ]);
    expect(await tabsOf(favorite.id)).toEqual([]);
  }, 60_000);

  it('a saved query this build cannot read says so, opens nothing and records no use', async () => {
    const favorite = await savedSqlQuery('From a newer version');
    const from = harness.faults.observed.length;
    harness.fakes.toasts.length = 0;
    await expect(openFavorite(harness.trpc, { ...favorite, unavailable: true })).resolves.toBe(
      'tab'
    );
    expect(harness.fakes.toasts).toEqual([
      expect.objectContaining({ level: 'error', message: UNAVAILABLE_FAVORITE_TEXT })
    ]);
    expect(await tabsOf(favorite.id)).toEqual([]);
    expect(sent('favoriteQueries.updateLastUsed', from)).toEqual([]);
  }, 60_000);

  it('a saved query with no connection asks for one', async () => {
    const favorite = await savedSqlQuery('Orphan');
    harness.fakes.modals.opened.length = 0;
    await expect(openFavorite(harness.trpc, { ...favorite, connectionId: null })).resolves.toBe(
      'picker'
    );
    expect(harness.fakes.modals.opened).toEqual([
      { id: 'pick-connection', props: { purpose: 'open', favoriteId: favorite.id } }
    ]);
    expect(await tabsOf(favorite.id)).toEqual([]);
  }, 60_000);

  it('a failed open says which kind failed and rejects; a failed use record does not', async () => {
    const sql = await savedSqlQuery('Will fail');
    const command = await savedCommand('Will fail too', 'PING');
    harness.fakes.toasts.length = 0;

    harness.faults.failNext('providerTabs.create', new Error('the file is locked'));
    await expect(openFavorite(harness.trpc, sql)).rejects.toThrow();
    harness.faults.failNext('redisTabs.openConsole', new Error('no such database'));
    await expect(openFavorite(harness.trpc, command)).rejects.toThrow();
    expect(harness.fakes.toasts).toEqual([
      expect.objectContaining({ level: 'error', message: 'Failed to open the saved query' }),
      expect.objectContaining({ level: 'error', message: 'Failed to open the saved command' })
    ]);

    // The tab is open either way, so the bookkeeping's failure is no failure of the open.
    harness.faults.failNext('favoriteQueries.updateLastUsed', new Error('disk is full'));
    await expect(openFavorite(harness.trpc, sql)).resolves.toBe('tab');
    expect(await tabsOf(sql.id)).toHaveLength(1);
  }, 60_000);
});

/**
 * A tab moved to another panel keeps its state, its selected rows included.
 *
 * A move keeps the tabId in the source, so the collection reuses the member. The row selection
 * lives in the view's controller (`documentSelection.ts`), not in React
 * state: a panel renders its own tabs, so a move remounts the view, and React state is also
 * invisible from a headless root (mechanism X). Only a controller-held selection lets the second
 * case below be written at all.
 */
describe('a moved tab keeps its controller', () => {
  it('survives a cross-panel move and a split, with its live state', async () => {
    const first = await newTab('stays');
    const moved = await newTab('moves');
    await waitFor(() => harness.root.api.tabs.get(moved) !== undefined, { label: 'the member' });

    const before = harness.root.api.tabs.get(moved);
    const probeBefore = harness.root.api.tabs.get(first);

    // Split the OTHER tab out, so there are two panels and `moved` is still in the original.
    const panelB = crypto.randomUUID();
    await splitAndMoveTab(harness.trpc, {
      panelId: mainPanelId,
      tabId: first,
      direction: 'horizontal',
      newPanelId: panelB
    });
    await waitFor(() => tabIdsIn(panelB).includes(first), { label: 'the second panel' });

    // A cross-panel move keeps the tab id in the source, so the collection must REUSE the
    // member rather than reconstruct it — the identity is the whole claim.
    await moveTabToPanel(harness.trpc, { tabId: moved, targetPanelId: panelB });
    await waitFor(() => tabIdsIn(panelB).includes(moved), { label: 'the move' });
    expect(harness.root.api.tabs.get(moved)).toBe(before);
    expect(harness.root.api.tabs.get(first)).toBe(probeBefore);

    // …and again through the server's own answer, not just the optimistic patch.
    await getShellQuery.invalidateAll();
    await waitFor(() => tabIdsIn(panelB).includes(moved), { label: 'the server agrees' });
    expect(harness.root.api.tabs.get(moved)).toBe(before);

    // A split that moves it into a panel of its own is the same claim on the other write.
    const panelC = crypto.randomUUID();
    await splitAndMoveTab(harness.trpc, {
      panelId: panelB,
      tabId: moved,
      direction: 'vertical',
      newPanelId: panelC
    });
    await waitFor(() => tabIdsIn(panelC).includes(moved), { label: 'the split' });
    expect(harness.root.api.tabs.get(moved)).toBe(before);
    await getShellQuery.invalidateAll();
    await waitFor(() => tabIdsIn(panelC).includes(moved), { label: 'the server agrees again' });
    expect(harness.root.api.tabs.get(moved)).toBe(before);
  }, 90_000);

  it('keeps the row selection the move used to drop', async () => {
    const tabId = await newTab('selects');
    const member = queryTabMember(harness, tabId);
    const viewer = member.resultViewer;
    await executeQueryTab(harness, tabId, {
      code: `db.collection('${COLLECTION}').find({})`,
      until: () => (viewer.documentCount.peek() ?? 0) > 0,
      label: 'a documents result to select in'
    });

    // The table view's member owns the selection now, so select through it — which is what the
    // view's click handler does after `useDocumentSelection` interprets the gesture.
    viewer.onViewChange(ViewType.TABLE);
    await waitFor(() => viewer.views.items.peek().some((m) => m.key === ViewType.TABLE), {
      label: 'the table member'
    });
    const table = viewer.views.items.peek().find((m) => m.key === ViewType.TABLE)
      ?.api as unknown as { selection: DocumentSelectionState };
    table.selection.add(0);
    table.selection.add(2);
    table.selection.setAnchor(2);
    expect([...table.selection.selected.peek()]).toEqual([0, 2]);
    expect(table.selection.count.peek()).toBe(2);

    // Move it into a panel of its own. **This is the reported bug**: the selection lived in the
    // view's React component, which the move remounts, so it came back empty.
    const panelD = crypto.randomUUID();
    await splitAndMoveTab(harness.trpc, {
      panelId: findPanelFor(tabId),
      tabId,
      direction: 'horizontal',
      newPanelId: panelD
    });
    await waitFor(() => tabIdsIn(panelD).includes(tabId), { label: 'the split' });

    const sameTable = viewer.views.items.peek().find((m) => m.key === ViewType.TABLE)
      ?.api as unknown as { selection: DocumentSelectionState };
    expect(sameTable).toBe(table);
    expect([...sameTable.selection.selected.peek()]).toEqual([0, 2]);
    expect(sameTable.selection.count.peek()).toBe(2);
    // The Shift anchor too — losing it turned the next Shift+click into a plain one.
    expect(sameTable.selection.anchor.peek()).toBe(2);

    // And through the server's own answer, not only the optimistic patch.
    await getShellQuery.invalidateAll();
    await waitFor(() => tabIdsIn(panelD).includes(tabId), { label: 'the server agrees' });
    expect([...sameTable.selection.selected.peek()]).toEqual([0, 2]);
  }, 90_000);
});
