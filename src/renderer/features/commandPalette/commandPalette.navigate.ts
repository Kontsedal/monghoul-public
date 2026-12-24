/**
 * What choosing a palette row does, for every row that is not a command. The palette controller
 * runs it, in either root, so a detached window has a palette as well.
 *
 * In a detached window a row opens or shows its tab in the main window, through the
 * sidecar, and then focuses the main window. The database and connection rows only move the main
 * window's sidebar, so a detached window does not offer them (`offersRow`).
 */

import { openFavorite } from '@renderer/data/writes/favorites';
import {
  activateTabOptimistically,
  addQueryTab,
  collectionTabTitle,
  restoreTab
} from '@renderer/data/writes/tabs';
import type { AppDeps, TrpcClient } from '@renderer/platform/deps';
import type { AppEvents } from '@renderer/platform/events';
import { modalService } from '@renderer/platform/services';
import { openProviderDraft, openSqlDraft } from '@renderer/workspace/providers/openProviderDraft';
import {
  type OpenedRedisBrowser,
  openRedisBrowser
} from '@renderer/workspace/providers/redis/openRedisBrowser';
import { getDefaultCodeFor } from '@renderer/workspace/snippetCode';
import type { PostgresqlSchemaObjectLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { WorkspaceShell } from '@shared/types';
import type { PaletteActionId, PaletteCandidate } from './commandPalette.types';
import { browseLocatorOf } from './items/commandPalette.cached';

/** The label of the main window, which the sidecar and Tauri both use. */
export const MAIN_WINDOW_LABEL = 'main';

export interface NavigateEnv {
  trpc: TrpcClient;
  events: AppEvents;
  focusWindow(windowId: string): Promise<void>;
  /** The tab a detached window owns, or `null` in the main window. */
  detachedTabId: string | null;
  shell(): WorkspaceShell | undefined;
  /** The starter query of a collection tab. */
  defaultCode(collectionName: string): string;
  /** Browse of a SQL object: its draft, opened or reused; null when refused. */
  openSqlObject(connectionId: string, locator: BrowseLocator): Promise<string | null>;
  /** The same SELECT draft as Browse, which runs nothing; null when refused. */
  openSqlDraft(connectionId: string, locator: BrowseLocator): Promise<string | null>;
  /**
   * A PostgreSQL routine's, sequence's or type's details window, in this window.
   * The window reads the server's catalog; it invokes nothing.
   */
  openDetails(
    connectionId: string,
    connectionName: string,
    locator: PostgresqlSchemaObjectLocator
  ): void;
  /**
   * A Redis database's key browser, on a key when one is given: it reads that key only, or runs
   * one scan when the tab is new and has no key; null when refused.
   */
  openRedisKey(
    connectionId: string,
    database: number,
    keyBase64?: string
  ): Promise<OpenedRedisBrowser | null>;
}

/**
 * The env the palette's controller navigates with: the root's deps, the window's own tab, and
 * the shell and the snippets as they are at the moment of the choice.
 */
export function makeNavigateEnv(
  deps: Pick<AppDeps, 'trpc' | 'events' | 'platform' | 'toast' | 'editorBuffer' | 'modals'>,
  context: {
    detachedTabId: string | null;
    shell: () => WorkspaceShell | undefined;
    snippets: () => Parameters<typeof getDefaultCodeFor>[0];
  }
): NavigateEnv {
  return {
    trpc: deps.trpc,
    events: deps.events,
    focusWindow: (windowId) => deps.platform.focusWindow(windowId),
    // A detached window's Browse runs once in the main window, which shows it.
    openSqlObject: (connectionId, locator) =>
      openProviderDraft(deps, connectionId, locator, {
        inMainWindow: context.detachedTabId !== null
      }),
    openSqlDraft: (connectionId, locator) => openSqlDraft(deps, connectionId, locator),
    openDetails: (connectionId, connectionName, locator) =>
      deps.modals.openRegistry('postgresql-resource-details', {
        connectionId,
        connectionName,
        locator
      }),
    openRedisKey: (connectionId, database, key) =>
      openRedisBrowser(deps, { connectionId, database, ...(key ? { key } : {}) }),
    detachedTabId: context.detachedTabId,
    shell: context.shell,
    defaultCode: (collectionName) => getDefaultCodeFor(context.snippets(), collectionName)
  };
}

/** Whether a window offers `result`: a detached window has no sidebar to move. */
export function offersRow(result: PaletteCandidate, detachedTabId: string | null): boolean {
  if (detachedTabId === null) return true;
  return result.category !== 'database' && result.category !== 'connection';
}

export async function navigateTo(
  env: NavigateEnv,
  result: PaletteCandidate,
  action: PaletteActionId
): Promise<void> {
  const inDetached = env.detachedTabId !== null;
  /** The tab opened or shown in the main window; a detached window brings it forward. */
  const showMain = async (): Promise<void> => {
    if (inDetached) await env.focusWindow(MAIN_WINDOW_LABEL);
  };
  /**
   * A key browser tab: the open brought its detached window forward, so the main window comes
   * forward only for a tab in it. The sidecar's answer names the window, not the shell, which can
   * be stale.
   */
  const showRedisTab = async (opened: OpenedRedisBrowser): Promise<void> => {
    if (opened.windowId === null) await showMain();
  };

  switch (result.kind) {
    case 'openTab': {
      // A tab that lives in a detached window: focus that OS window instead of activating it in
      // the main layout.
      const detached = env
        .shell()
        ?.windows.find((w) => w.type === 'detached' && w.tabId === result.tabId);
      if (detached) {
        await env.focusWindow(detached.id);
        return;
      }
      await activateTabOptimistically(env.trpc, { id: result.tabId });
      await showMain();
      return;
    }

    case 'closedTab':
      // The one call that passes a tab id rather than a panel id: the palette restores a specific
      // recent tab where the hotkey restores the panel's last one.
      await restoreTab(env.trpc, { tabId: result.tabId });
      await showMain();
      return;

    case 'favorite': {
      if (action === 'secondary') {
        // The picker assigns the pick and opens no tab.
        modalService.openRegistry('pick-connection', {
          purpose: 'assign',
          favoriteId: result.favorite.id
        });
        return;
      }
      // The SHARED open (`data/writes/favorites.ts`), the same one the sidebar's favourites
      // section calls. Its writes already toast a failure and rethrow
      // only so a caller can stop; a second toast here would describe the same failure again.
      let opened: 'tab' | 'picker';
      try {
        // A detached window's open runs in the main window, which shows the tab.
        opened = await openFavorite(env.trpc, result.favorite, { inMainWindow: inDetached });
      } catch {
        return;
      }
      // The picker opens in this window; the main one comes forward once a tab opens there.
      if (opened === 'tab') await showMain();
      return;
    }

    case 'redisKey': {
      // A pinned key opens the key browser on the key, as the pin's Open does.
      const { database, base64 } = result.key;
      const opened = await env.openRedisKey(result.connectionId, database, base64);
      if (opened !== null) await showRedisTab(opened);
      return;
    }

    case 'redisDatabase': {
      const { database } = result;
      // Mod+Enter opens the key browser; Enter reveals the database and reads nothing.
      if (action === 'secondary') {
        const opened = await env.openRedisKey(result.connectionId, database);
        if (opened !== null) await showRedisTab(opened);
        return;
      }
      env.events.revealSqlObject.emit({
        connectionId: result.connectionId,
        locator: { version: 1, providerId: 'redis', kind: 'database', database },
        label: result.dbName
      });
      return;
    }

    case 'sqlObject': {
      const { object } = result;
      // A pinned object a listing found gone opens nothing.
      if (object.availability !== 'available') return;
      const browse = browseLocatorOf(object);
      if (!browse) {
        // A routine, a sequence or a type: its details, never an invocation, a nextval or a
        // refresh. The window opens where the palette is.
        if (action === 'primary' && object.locator.providerId === 'postgresql') {
          env.openDetails(result.connectionId, result.connectionName, object.locator);
        }
        return;
      }
      // Enter opens Browse as the sidebar does, and its draft runs once.
      // Mod+Enter opens the same draft and runs nothing. A refusal shows its own toast.
      const opened =
        action === 'secondary'
          ? await env.openSqlDraft(result.connectionId, browse)
          : await env.openSqlObject(result.connectionId, browse);
      if (opened !== null) await showMain();
      return;
    }

    case 'mongoCollection': {
      if (!result.dbName || !result.collectionName) return;
      try {
        await addQueryTab(env.trpc, {
          connectionId: result.connectionId,
          dbName: result.dbName,
          code: env.defaultCode(result.collectionName),
          title: collectionTabTitle(result.connectionName, result.dbName, result.collectionName),
          // The main window shows the tab, so a detached window asks the sidecar's push to mark
          // it fresh there. A mark in this webview would never be read.
          ...(inDetached ? { autorun: true as const } : { allowAutorun: true })
        });
      } catch {
        // `addQueryTab` owns the message.
        return;
      }
      if (inDetached) {
        await showMain();
        return;
      }
      // Reveal the new tab's collection in the sidebar tree, after the create, so a rejected one
      // moves nothing.
      env.events.navigateToCollection.emit({
        connectionId: result.connectionId,
        dbName: result.dbName,
        collectionName: result.collectionName
      });
      return;
    }

    case 'mongoDatabase': {
      if (!result.dbName) return;
      const { dbName } = result;
      // Mod+Enter refreshes through the sidebar's own refresh, as F5 and the menu do.
      if (action === 'secondary') {
        env.events.navigateToDatabase.emit({
          connectionId: result.connectionId,
          dbName,
          refresh: true
        });
        return;
      }
      // Enter reveals and loads nothing, listed or not. Mod+Enter is
      // the verb that loads the list, and the footer names it.
      env.events.navigateToDatabase.emit({ connectionId: result.connectionId, dbName });
      return;
    }

    case 'connection': {
      // Mod+Enter refreshes through the sidebar's own refresh, as F5 and the menu do: a
      // failure shows on the row, and a success shows as the new list. A SQL profile's row only
      // reveals: its root refreshes from its own row's button.
      const refresh = action === 'secondary' && result.providerId === undefined;
      env.events.navigateToConnection.emit({
        connectionId: result.connectionId,
        ...(refresh ? { refresh: true } : {})
      });
      return;
    }

    case 'command':
      // The controller runs a command (`dispatch`); it never navigates.
      return;
  }
}
