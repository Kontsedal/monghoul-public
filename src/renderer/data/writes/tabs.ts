/**
 * Tab-lifecycle writes as shared functions taking the tRPC client, since most have cache effects.
 * Closes and activations patch the structure first. `activateTab` and the `add*` creators reject
 * after toasting, since callers sequence on them; the rest resolve.
 */

import type { Snapshot } from '@kontsedal/olas-core';
import { errorMessage, toastFailure } from '@renderer/data/mutations';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import { closedTabsQuery, tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery, patchShell, writeShell } from '@renderer/data/queries/workspace';
import { formatCode } from '@renderer/editor/formatCode';
import type { TrpcClient } from '@renderer/platform/deps';
import { tipsService, toastService } from '@renderer/platform/services';
import { markTabAsFreshlyCreated } from '@renderer/utils/freshTabs';
import { logger } from '@renderer/utils/logger';
import { trackEvent } from '@renderer/utils/telemetry';
import { detachedWindowOptions } from '@shared/detachedWindow';
import type { SplitPlacement, Tab } from '@shared/types';
import {
  activateTabOptimistic,
  closeTabOptimistic,
  moveTabToPanelOptimistic,
  renameTabOptimistic,
  reorderTabsOptimistic,
  splitAndMoveTabOptimistic
} from './shellPatches';

/** Close a tab, then refresh "Recently Closed", only on success. */
export async function removeTab(trpc: TrpcClient, vars: { id: string }): Promise<boolean> {
  return runRemove(trpc, vars);
}

/** Close a tab already removed from the structure; a refusal rolls back and toasts. */
export async function removeTabOptimistically(
  trpc: TrpcClient,
  vars: { id: string }
): Promise<boolean> {
  return runRemove(
    trpc,
    vars,
    patchShell(bindFor(trpc, getShellQuery), (shell) => closeTabOptimistic(shell, vars.id))
  );
}

/**
 * Close several tabs in one patch, so a late rollback cannot revive closes that landed. A partial
 * failure refetches. Answers the ids the sidecar closed.
 */
export async function removeTabsOptimistically(
  trpc: TrpcClient,
  ids: readonly string[]
): Promise<string[]> {
  if (ids.length === 0) return [];

  const snapshot = patchShell(bindFor(trpc, getShellQuery), (shell) =>
    ids.reduce((next, id) => closeTabOptimistic(next, id), shell)
  );

  try {
    const results = await Promise.allSettled(ids.map((id) => trpc.tab.remove.mutate({ id })));
    const failures = results.filter((r) => r.status === 'rejected');

    if (failures.length > 0) {
      bindFor(trpc, getShellQuery).invalidateAll();
      const first = failures[0] as PromiseRejectedResult;
      toastFailure(
        toastService,
        failures.length === 1
          ? 'Failed to close tab'
          : `Failed to close ${failures.length} of ${ids.length} tabs`,
        first.reason
      );
    }

    // Some closed even in the partial case, so the recents list is stale either way.
    if (failures.length < ids.length) bindFor(trpc, closedTabsQuery).invalidateAll();
    return ids.filter((_id, index) => results[index]?.status === 'fulfilled');
  } finally {
    snapshot.finalize();
  }
}

async function runRemove(
  trpc: TrpcClient,
  vars: { id: string },
  snapshot?: Snapshot
): Promise<boolean> {
  try {
    await trpc.tab.remove.mutate(vars);
    bindFor(trpc, closedTabsQuery).invalidateAll();
    return true;
  } catch (err) {
    snapshot?.rollback();
    toastFailure(toastService, 'Failed to close tab', err);
    return false;
  } finally {
    snapshot?.finalize();
  }
}

/** Re-open the last closed tab. Both invalidations are needed: the shell gains a new entry. */
export async function restoreTab(
  trpc: TrpcClient,
  vars: { tabId?: string; panelId?: string }
): Promise<void> {
  try {
    await trpc.tab.restoreTab.mutate(vars);
  } catch (err) {
    const message = errorMessage(err, 'Unknown error');
    // The sidecar reports "nothing to restore" as a rejection, and the app reports it as
    // information rather than as a failure. Matched on the message because there is no code
    // for it.
    if (message.includes('No closed tabs')) {
      toastService.info('No closed tabs to restore');
    } else {
      toastFailure(toastService, 'Failed to restore tab', err);
    }
    return;
  }
  bindFor(trpc, getShellQuery).invalidateAll();
  bindFor(trpc, closedTabsQuery).invalidateAll();
}

/** Rejects after toasting: a caller records a favourite as opened only on success. */
export async function activateTab(trpc: TrpcClient, vars: { id: string }): Promise<void> {
  try {
    await trpc.tab.activate.mutate(vars);
  } catch (err) {
    toastFailure(toastService, 'Failed to activate tab', err);
    throw err;
  }
}

/** Paint the switch first. `writeShell` without rollback, since this is the most frequent write. */
export async function activateTabOptimistically(
  trpc: TrpcClient,
  vars: { id: string }
): Promise<void> {
  writeShell(bindFor(trpc, getShellQuery), (shell) => activateTabOptimistic(shell, vars.id));
  await activateTab(trpc, vars).catch(() => {});
}

/** The new tab arrives through `workspace:tab-added`, so nothing is invalidated. */
export async function cloneTab(trpc: TrpcClient, vars: { id: string }): Promise<void> {
  try {
    await trpc.tab.clone.mutate(vars);
  } catch (err) {
    toastFailure(toastService, 'Failed to clone tab', err);
  }
}

/** The "open a tab" writes create the tab, prefill `tab.get` and reject after toasting. */
type AddQueryTabInput = Parameters<TrpcClient['tab']['addQuery']['mutate']>[0];
type AddMarkdownTabInput = Parameters<TrpcClient['tab']['addMarkdown']['mutate']>[0];
type AddClusterMonitorTabInput = Parameters<TrpcClient['tab']['addClusterMonitor']['mutate']>[0];
type AddUserManagementTabInput = Parameters<TrpcClient['tab']['addUserManagement']['mutate']>[0];
type OpenDatabaseMapTabInput = Parameters<TrpcClient['tab']['openDatabaseMap']['mutate']>[0];

type CreatedQueryTab = Awaited<ReturnType<TrpcClient['tab']['addQuery']['mutate']>>;
type CreatedMarkdownTab = Awaited<ReturnType<TrpcClient['tab']['addMarkdown']['mutate']>>;
type CreatedClusterMonitorTab = Awaited<
  ReturnType<TrpcClient['tab']['addClusterMonitor']['mutate']>
>;
type CreatedUserManagementTab = Awaited<
  ReturnType<TrpcClient['tab']['addUserManagement']['mutate']>
>;

/** `connection:database:collection`, without a nameless connection's part. */
export function collectionTabTitle(
  connectionName: string | undefined,
  dbName: string,
  collectionName: string
): string {
  return [connectionName, dbName, collectionName].filter(Boolean).join(':');
}

/**
 * `allowAutorun` marks this window; `autorun` asks the sidecar to mark the main window. Never both.
 */
type AutorunChoice =
  { allowAutorun?: boolean; autorun?: never } | { allowAutorun?: never; autorun: true };

/**
 * Open a query tab with formatted code. Only user-initiated opens pass `allowAutorun`, so a
 * generated delete never runs itself.
 */
export async function addQueryTab(
  trpc: TrpcClient,
  input: Omit<AddQueryTabInput, 'autorun'> & AutorunChoice
): Promise<CreatedQueryTab> {
  const { allowAutorun, ...vars } = input;
  let { code } = vars;
  if (code) {
    try {
      code = await formatCode(code);
    } catch {}
  }

  let created: CreatedQueryTab;
  try {
    created = await trpc.tab.addQuery.mutate({ ...vars, code });
  } catch (err) {
    const message = errorMessage(err, 'Unknown error');
    // The only one of the four that logs. Kept: a failed tab creation is the app's most common
    // "nothing happened when I double-clicked" report.
    logger.error('Failed to create tab', err, { errorMessage: message });
    toastFailure(toastService, 'Failed to create tab', err);
    throw err;
  }

  bindFor(trpc, tabGetQuery).replace(created.id, created);
  // The push marks a tab that carries `autorun`; a second mark here would outlive its mount.
  if (allowAutorun && vars.autorun !== true) markTabAsFreshlyCreated(created.id);
  return created;
}

/** `errorPrefix` words the failure per call site. */
export async function addMarkdownTab(
  trpc: TrpcClient,
  input: AddMarkdownTabInput,
  opts: { errorPrefix: string }
): Promise<CreatedMarkdownTab> {
  return createTab(trpc, () => trpc.tab.addMarkdown.mutate(input), opts.errorPrefix);
}

export async function addClusterMonitorTab(
  trpc: TrpcClient,
  input: AddClusterMonitorTabInput
): Promise<CreatedClusterMonitorTab> {
  // `createTab` throws on a failure, so this line is only passed when the tab opens.
  const opened = await createTab(
    trpc,
    () => trpc.tab.addClusterMonitor.mutate(input),
    'Failed to open cluster monitor'
  );
  trackEvent('cluster_monitor:opened', {});
  return opened;
}

export async function addUserManagementTab(
  trpc: TrpcClient,
  input: AddUserManagementTabInput
): Promise<CreatedUserManagementTab> {
  const opened = await createTab(
    trpc,
    () => trpc.tab.addUserManagement.mutate(input),
    'Failed to open user management'
  );
  trackEvent('users:opened', {});
  return opened;
}

/** One map per database; the shell learns of the open or focus from the push. */
export async function openDatabaseMapTab(
  trpc: TrpcClient,
  input: OpenDatabaseMapTabInput
): Promise<{ id: string; existed: boolean }> {
  let existed = false;
  const tab = await createTab(
    trpc,
    async () => {
      const opened = await trpc.tab.openDatabaseMap.mutate(input);
      existed = opened.existed;
      return opened.tab;
    },
    'Failed to open the database map'
  );
  return { id: tab.id, existed };
}

/** The body the three non-query creators share. */
async function createTab<T extends Tab>(
  trpc: TrpcClient,
  run: () => Promise<T>,
  errorPrefix: string
): Promise<T> {
  let created: T;
  try {
    created = await run();
  } catch (err) {
    toastFailure(toastService, errorPrefix, err);
    throw err;
  }
  bindFor(trpc, tabGetQuery).replace(created.id, created);
  return created;
}

/** Always optimistic, and nothing invalidated: the broadcast order matches the patch. */
export async function reorderTabs(
  trpc: TrpcClient,
  vars: { panelId: string; tabIds: string[] }
): Promise<void> {
  const snapshot = patchShell(bindFor(trpc, getShellQuery), (shell) =>
    reorderTabsOptimistic(shell, vars.panelId, vars.tabIds)
  );
  try {
    await trpc.tab.reorder.mutate(vars);
  } catch (err) {
    snapshot.rollback();
    toastFailure(toastService, 'Failed to reorder tabs', err);
  } finally {
    snapshot.finalize();
  }
}

/** Refreshes on settle, since a linked favourite renames too. */
export async function updateTabTitle(
  trpc: TrpcClient,
  vars: { id: string; title: string }
): Promise<void> {
  const snapshot = patchShell(bindFor(trpc, getShellQuery), (shell) =>
    renameTabOptimistic(shell, vars.id, vars.title)
  );
  try {
    await trpc.tab.updateTitle.mutate(vars);
  } catch (err) {
    snapshot.rollback();
    toastFailure(toastService, 'Failed to update tab title', err);
  } finally {
    snapshot.finalize();
    // The sidebar's favourites section is olas-owned.
    await bindFor(trpc, favoriteQueriesQuery).invalidate();
    await refreshSidebarSection(trpc, 'favorites');
  }
}

/** Optimistic with rollback; a panel the move empties collapses. */
export async function moveTabToPanel(
  trpc: TrpcClient,
  vars: { tabId: string; targetPanelId: string; insertIndex?: number }
): Promise<void> {
  const snapshot = patchShell(bindFor(trpc, getShellQuery), (shell) =>
    moveTabToPanelOptimistic(shell, vars.tabId, vars.targetPanelId, vars.insertIndex)
  );
  try {
    await trpc.tab.moveToPanel.mutate(vars);
  } catch (err) {
    snapshot.rollback();
    toastFailure(toastService, 'Failed to move tab', err);
  } finally {
    snapshot.finalize();
  }
}

/** Cancel the shell query first: a refetch after the patch would paint the pre-split layout. */
export async function splitAndMoveTab(
  trpc: TrpcClient,
  vars: {
    panelId: string;
    tabId: string;
    direction: 'horizontal' | 'vertical';
    newPanelId?: string;
    /** `before` for a left or top edge drop; menu splits get `after`. */
    placement?: SplitPlacement;
  }
): Promise<void> {
  const { panelId: srcPanelId, tabId, direction, placement } = vars;
  const newPanelId = vars.newPanelId || crypto.randomUUID();

  bindFor(trpc, getShellQuery).cancel();
  const snapshot = patchShell(bindFor(trpc, getShellQuery), (shell) =>
    splitAndMoveTabOptimistic(shell, { srcPanelId, tabId, direction, newPanelId, placement })
  );
  try {
    await trpc.panel.splitAndMoveTab.mutate({ ...vars, newPanelId });
    // Tracked on SUCCESS. A split the sidecar refused and this rolled back is not a split.
    trackEvent('panel:split', { direction });
    tipsService.show('split-panel');
  } catch (err) {
    snapshot.rollback();
    toastFailure(toastService, 'Failed to split panel', err);
  } finally {
    snapshot.finalize();
  }
}

/** The sidecar allocates the window; the URL carries the tab id. Answers whether it moved. */
export async function detachTab(trpc: TrpcClient, vars: { tabId: string }): Promise<boolean> {
  trackEvent('window:detached', {});
  let result: { id: string; tabId: string } | null | undefined;
  try {
    result = await trpc.window.detachTab.mutate(vars);
  } catch (err) {
    toastFailure(toastService, 'Failed to detach tab', err);
    return false;
  }
  if (!result) return false;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  new WebviewWindow(result.id, detachedWindowOptions(result.tabId));
  return true;
}

/** Rejects after toasting: the detached window decides whether to close on the result. */
export async function reattachTab(
  trpc: TrpcClient,
  vars: { tabId: string }
): Promise<{ closedWindowId?: string | null } | null | undefined> {
  try {
    return await trpc.window.reattachTab.mutate(vars);
  } catch (err) {
    toastFailure(toastService, 'Failed to reattach tab', err);
    throw err;
  }
}
