/**
 * The favourite writes a tab can make, and `openFavorite`, shared for their cache effects. All
 * throw after their side effects, so callers can toast success.
 */

import { toastFailure } from '@renderer/data/mutations';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery, writeShell } from '@renderer/data/queries/workspace';
import {
  savedCredentialMessage,
  savedCredentialNotice
} from '@renderer/data/writes/savedQueryCredentials';
import type { TrpcClient } from '@renderer/platform/deps';
import { modalService, toastService } from '@renderer/platform/services';
import { markTabAsFreshlyCreated } from '@renderer/utils/freshTabs';
import { renameTabOptimistic } from './shellPatches';
import { activateTabOptimistically, addMarkdownTab, addQueryTab } from './tabs';

/**
 * `favoriteId` is a body field and the title a strip field, hence two writes; the rename is
 * fire-and-forget.
 */
export async function addFavoriteFromTab(
  trpc: TrpcClient,
  vars: { tabId: string; name: string }
): Promise<{ id: string; name: string }> {
  let favorite: { id: string; name: string; code?: string };
  try {
    favorite = await trpc.favoriteQueries.addFromTab.mutate(vars);
  } catch (err) {
    toastFailure(toastService, 'Failed to save favorite', err);
    throw err;
  }

  // Body: a canonical `write` — the server has confirmed the favourite, so there is nothing to
  // roll back and no snapshot to settle.
  bindFor(trpc, tabGetQuery).write(vars.tabId, (prev) =>
    prev ? ({ ...prev, favoriteId: favorite.id, title: favorite.name } as typeof prev) : prev
  );
  writeShell(bindFor(trpc, getShellQuery), (shell) =>
    renameTabOptimistic(shell, vars.tabId, favorite.name)
  );
  void trpc.tab.updateTitle.mutate({ id: vars.tabId, title: favorite.name }).catch(() => {});

  await bindFor(trpc, favoriteQueriesQuery).invalidate();
  await refreshSidebarSection(trpc, 'favorites');
  // The sidecar hands back the saved favourite, code included, so the check runs on what was
  // actually stored rather than on what the editor held a moment ago.
  warnAboutSavedCredential('favorite', favorite.code);
  return favorite;
}

/** Warn about a saved credential; favourites are not redacted, since the user runs them again. */
function warnAboutSavedCredential(kind: 'favorite' | 'snippet', code: string | undefined): void {
  const notice = savedCredentialNotice(kind, code);
  if (notice) toastService.warning(notice);
}

/** Push the tab's current content into the favourite it is linked to. */
export async function syncFavoriteFromTab(
  trpc: TrpcClient,
  vars: { favoriteId: string; tabId: string }
): Promise<void> {
  // A sync sends two ids and the text stays on the sidecar, so the sidecar answers the
  // credential question rather than the renderer re-deriving it from a body it may not hold.
  const result = await trpc.favoriteQueries.syncFromTab.mutate(vars);
  await bindFor(trpc, favoriteQueriesQuery).invalidate();
  await refreshSidebarSection(trpc, 'favorites');
  if (result.containsCredential) toastService.warning(savedCredentialMessage('favorite'));
}

/** The server reports which tab bodies it unlinked; a client scan would miss cached closed tabs. */
export async function removeFavorite(trpc: TrpcClient, vars: { id: string }): Promise<void> {
  let cleared: { tabIds: string[] };
  try {
    cleared = await trpc.favoriteQueries.remove.mutate(vars);
  } catch (err) {
    toastFailure(toastService, 'Failed to remove favorite', err);
    throw err;
  }
  invalidateUnlinkedTabs(trpc, cleared.tabIds);
  await bindFor(trpc, favoriteQueriesQuery).invalidate();
  // The only refresh the sidebar's favourites section gets after a removal — the Sidebar
  // controller toasts as soon as this resolves, which is after this await.
  await refreshSidebarSection(trpc, 'favorites');
}

/**
 * Refetch exactly the tab bodies the sidecar unlinked. An empty array means the favourite had no
 * linked tabs, which is the common case, so nothing reads again.
 */
export function invalidateUnlinkedTabs(trpc: TrpcClient, tabIds: string[]): void {
  for (const tabId of tabIds) bindFor(trpc, tabGetQuery).invalidate(tabId);
}

/**
 * A favourite as `favoriteQueries.getAll` returns it — everything an open needs, including
 * the view configuration a query favourite carries.
 */
export type FavoriteQueryRecord = Awaited<
  ReturnType<TrpcClient['favoriteQueries']['getAll']['query']>
>[number];

/** The procedure's own input, so the two enum narrows below cannot drift from the schema. */
type AddQueryTabInput = Parameters<TrpcClient['tab']['addQuery']['mutate']>[0];

/**
 * Open a favourite: reuse its open tab or create one with its whole view, and record the use. The
 * sidebar and the palette both open through this.
 */
export async function openFavorite(
  trpc: TrpcClient,
  favorite: FavoriteQueryRecord,
  opts: { onPending?: (pending: boolean) => void; inMainWindow?: boolean } = {}
): Promise<'tab' | 'picker'> {
  opts.onPending?.(true);
  // The user has not seen a query an assistant saved, so its tab waits for Run.
  const runs = favorite.savedBy !== 'assistant';
  try {
    // A real round-trip, not a cache read: `favoriteId` lives on the tab BODY, and the shell only
    // carries `tabMeta`. The tabs map excludes execution results.
    const workspace = await trpc.workspace.get.query();
    const existing = Object.values(workspace?.tabs ?? {}).find(
      (t) => 'favoriteId' in t && t.favoriteId === favorite.id
    );

    if (existing) {
      // The OPTIMISTIC activate, same as the tab strip's and the hotkeys': a click that had to
      // wait on a `workspace.get` before it even knew which tab to activate is the one that most
      // needs the switch painted immediately.
      await activateTabOptimistically(trpc, { id: existing.id });
    } else if (favorite.unavailable) {
      // A payload a newer version saved, or another database type: nothing opens.
      toastService.error(UNAVAILABLE_FAVORITE_TEXT);
      return 'tab';
    } else if (favorite.type !== 'markdown' && !favorite.connectionId) {
      modalService.openRegistry('pick-connection', { purpose: 'open', favoriteId: favorite.id });
      return 'picker';
    } else if (favorite.type === 'markdown') {
      await addMarkdownTab(
        trpc,
        { content: favorite.code, title: favorite.name, favoriteId: favorite.id },
        // The sidebar words this failure as an *open*, where the tab strip's "New Markdown Tab"
        // words it as a create. Both strings are user-visible.
        { errorPrefix: 'Failed to open markdown tab' }
      );
    } else if (favorite.request?.kind === 'command') {
      // A Redis favorite opens a console with its text, linked to it, and runs nothing.
      await openRedisFavorite(
        trpc,
        favorite,
        favorite.connectionId ?? '',
        favorite.request.database
      );
    } else if (favorite.request) {
      // A SQL favorite opens as a draft with its view and runs once on open, as a
      // MongoDB favorite does: the sidecar runs only a read.
      await openSqlDraft(
        trpc,
        favorite,
        favorite.connectionId ?? '',
        favorite.request.database,
        !runs ? 'none' : opts.inMainWindow ? 'main' : 'here'
      );
    } else {
      await addQueryTab(trpc, {
        ...queryTabOf(favorite, favorite.connectionId ?? '', favorite.dbName ?? ''),
        ...(!runs ? {} : opts.inMainWindow ? { autorun: true as const } : { allowAutorun: true })
      });
    }

    // Bookkeeping, and the tab is open either way — a failure here is not worth a toast that
    // would claim the favourite did not open.
    await trpc.favoriteQueries.updateLastUsed.mutate({ id: favorite.id }).catch(() => {});
    return 'tab';
  } finally {
    opts.onPending?.(false);
  }
}

/** What a favorite this build cannot read says when it is opened. */
export const UNAVAILABLE_FAVORITE_TEXT =
  'This saved query was saved by a newer version of Monghoul, or for a database type this version does not open.';

/** A Redis favourite as a console; one on another connection is not linked. */
async function openRedisFavorite(
  trpc: TrpcClient,
  favorite: FavoriteQueryRecord,
  connectionId: string,
  database: string
): Promise<void> {
  const linked = connectionId === favorite.connectionId;
  try {
    await trpc.redisTabs.openConsole.mutate({
      connectionId,
      database: Number(database),
      text: favorite.request?.text ?? favorite.code,
      title: favorite.name,
      ...(linked ? { favoriteId: favorite.id } : {})
    });
  } catch (err) {
    toastFailure(toastService, 'Failed to open the saved command', err);
    throw err;
  }
}

/** A SQL favourite as a draft; `autorun` says where it runs once. */
async function openSqlDraft(
  trpc: TrpcClient,
  favorite: FavoriteQueryRecord,
  connectionId: string,
  database: string,
  autorun: 'here' | 'main' | 'none' = 'none'
): Promise<void> {
  const request = favorite.request;
  if (!request) return;
  try {
    const tab = await trpc.providerTabs.create.mutate({
      connectionId,
      request: { ...request, database },
      title: favorite.name,
      favoriteId: favorite.id,
      // A favorite opens formatted, as MongoDB's favorite through `addQueryTab`.
      format: true,
      ...(favorite.providerView ? favorite.providerView : {}),
      ...(autorun === 'main' ? { autorun: true as const } : {})
    });
    if (autorun === 'here') markTabAsFreshlyCreated(tab.id);
  } catch (err) {
    toastFailure(toastService, 'Failed to open the saved query', err);
    throw err;
  }
}

/** A query favourite's tab input on a connection and database, its view settings restored. */
function queryTabOf(
  favorite: FavoriteQueryRecord,
  connectionId: string,
  dbName: string
): Omit<AddQueryTabInput, 'autorun'> {
  return {
    connectionId,
    dbName,
    code: favorite.code,
    title: favorite.name,
    favoriteId: favorite.id,
    // The two enum narrows the sidebar carried: the row's columns are plain strings.
    viewType: (favorite.viewType as AddQueryTabInput['viewType']) ?? undefined,
    pinnedColumns: favorite.pinnedColumns ?? undefined,
    tableConfig: favorite.tableConfig ?? undefined,
    treeConfig: favorite.treeConfig ?? undefined,
    readPreference: (favorite.readPreference as AddQueryTabInput['readPreference']) ?? undefined,
    chartConfig: favorite.chartConfig ?? undefined,
    pageSize: favorite.pageSize ?? undefined
  };
}

/**
 * The label of a saved query with no connection, with the one it lost when that is known: the
 * sidebar row and the Ctrl+K row both show it.
 */
export function noConnectionLabel(favorite: { formerConnectionName?: string | null }): string {
  return favorite.formerConnectionName
    ? `No connection (was ${favorite.formerConnectionName})`
    : 'No connection';
}

/** The connection picker's open; it never runs, since the query is new on that connection. */
export async function openFavoriteOn(
  trpc: TrpcClient,
  favorite: FavoriteQueryRecord,
  connectionId: string,
  dbName: string
): Promise<void> {
  if (favorite.request?.kind === 'command') {
    await openRedisFavorite(trpc, favorite, connectionId, dbName);
  } else if (favorite.request) await openSqlDraft(trpc, favorite, connectionId, dbName);
  else await addQueryTab(trpc, queryTabOf(favorite, connectionId, dbName));
  await trpc.favoriteQueries.updateLastUsed.mutate({ id: favorite.id }).catch(() => {});
}
