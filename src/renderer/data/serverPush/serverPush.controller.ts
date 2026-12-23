/** The sidecar's SSE stream in the controller tree, one per document, so tests can observe it. */

import { type CtrlApi, defineController } from '@kontsedal/olas-core';
import { applyOperationEvent, type OperationLifecycleEvent } from '@renderer/data/operationsFeed';
import { connectionStatusesQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  databaseMapCompareQuery,
  databaseMapHintsQuery,
  databaseMapQuery,
  sqlMapLinksQuery
} from '@renderer/data/queries/databaseMap';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { mcpPendingApprovalsQuery } from '@renderer/data/queries/mcp';
import {
  activityCountQuery,
  activityFacetsQuery,
  activityPageQuery,
  operationLogsStorageSizeQuery
} from '@renderer/data/queries/operationLogs';
import { operationsQuery } from '@renderer/data/queries/operations';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { sidebarTreeQuery } from '@renderer/data/queries/sidebarTree';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  activeThemeIdQuery,
  activeThemeQuery,
  themesGetAllQuery
} from '@renderer/data/queries/themes';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { invalidateUnlinkedTabs } from '@renderer/data/writes/favorites';
import {
  markRedisIntent,
  type RedisBrowserIntent
} from '@renderer/features/redis/browser/redisBrowserIntents';
import type { DatabaseMapFocus } from '@renderer/platform/events';
import type { OidcSignInEnded, OidcSignInStarted } from '@shared/oidcSignIn';
import type { AtomicEvent, Tab } from '@shared/types';
import { applyCatalogEvent } from './serverPush.catalog';
import { applyMcpEvent } from './serverPush.mcp';
import { createLogChanges } from './serverPush.operationLogs';
import { applyUiStateEvent } from './serverPush.uiState';
import { applyWorkspaceEvent } from './serverPush.workspace';

export const serverPushController = defineController((ctx) => {
  const { editorBuffer, events, now, platform, toast } = ctx.deps;
  /** `operationLogs:changed`, throttled (`serverPush.operationLogs.ts`). */
  const logChanges = createLogChanges(ctx);

  /** (Re)connected: no replay, so invalidate what may have moved while away. */
  function onStarted(): void {
    bindFor(ctx.deps.trpc, getShellQuery).invalidateAll();
    bindFor(ctx.deps.trpc, tabGetQuery).invalidateAll();
    // No replay: a snapshot re-syncs operations both ways.
    bindFor(ctx.deps.trpc, operationsQuery).invalidate();
    // Nor for approvals.
    bindFor(ctx.deps.trpc, mcpPendingApprovalsQuery).invalidate();
    // The log events have no replay either.
    logChanges.reconnected();
  }

  function onData(event: { type: string; payload?: unknown }): void {
    const { type, payload } = event as AtomicEvent & { payload?: unknown };

    // The six `workspace:*` patches live in `serverPush.workspace.ts`.
    if (
      type.startsWith('workspace:') &&
      applyWorkspaceEvent(
        type,
        payload,
        editorBuffer,
        ctx.deps.trpc,
        (ctx.deps.detachedTabId ?? null) === null
      )
    )
      return;

    // The `uiState:*` reads again live in `serverPush.uiState.ts`.
    if (type.startsWith('uiState:') && applyUiStateEvent(type, payload, ctx.deps.trpc)) return;

    if (type === 'operationLogs:changed') {
      logChanges.changed(payload);
      return;
    }

    // The tree and catalog events live in `serverPush.catalog.ts`, the MCP ones in
    // `serverPush.mcp.ts`.
    if (applyCatalogEvent(type, payload, ctx.deps)) return;
    if (applyMcpEvent(type, payload, ctx.deps)) return;

    switch (type) {
      case 'toast:show': {
        const { message, level, source, persist } = payload as {
          message: string;
          level: 'success' | 'error' | 'info' | 'warning';
          source?: 'user' | 'mcp';
          persist?: true;
        };
        // Only `'mcp'` marks a toast.
        const opts = source === 'mcp' ? { source } : undefined;
        // A duration of 0 never expires: the toast stays until it is dismissed.
        const duration = persist === true ? 0 : undefined;
        if (level === 'error') toast.error(message, duration, opts);
        else if (level === 'success') toast.success(message, duration, opts);
        else if (level === 'warning') toast.warning(message, duration, opts);
        else toast.info(message, duration, opts);
        return;
      }

      case 'tab:invalidate': {
        const tabDetail = payload as { tabId: string } | undefined;
        if (tabDetail?.tabId) {
          bindFor(ctx.deps.trpc, tabGetQuery).invalidate(tabDetail.tabId);
        } else {
          bindFor(ctx.deps.trpc, tabGetQuery).invalidateAll();
        }
        return;
      }

      case 'tab:execute-start': {
        const { tabId, operationId, tab } = payload as {
          tabId: string;
          operationId?: string;
          tab?: Tab;
        };
        // Patch with the post-write tab, in case the complete event is lost; without one, reread.
        if (tab) {
          // `replace`, as below.
          bindFor(ctx.deps.trpc, tabGetQuery).replace(tabId, tab);
        } else {
          bindFor(ctx.deps.trpc, tabGetQuery).invalidate(tabId);
        }
        events.queryExecuteStart.emit({ tabId, operationId });
        return;
      }

      case 'tab:execute-complete': {
        const { tabId, operationId, tab } = payload as {
          tabId: string;
          operationId?: string;
          tab?: Tab;
        };
        // `replace`, not `write`, so an older `tab.get` cannot land after and empty the grid.
        if (tab) {
          bindFor(ctx.deps.trpc, tabGetQuery).replace(tabId, tab);
        } else {
          bindFor(ctx.deps.trpc, tabGetQuery).invalidate(tabId);
        }
        events.queryExecuteComplete.emit({ tabId, ...(operationId ? { operationId } : {}) });
        // A completed query means the connection pool was used — refresh statuses.
        bindFor(ctx.deps.trpc, connectionStatusesQuery).invalidate();
        return;
      }

      // A PostgreSQL write, and a grid batch's apply: a grid draft hears them.
      case 'providerData:changed': {
        events.providerDataChanged.emit(
          payload as { connectionId: string; database?: string; operationId: string }
        );
        return;
      }
      // A tab's open transaction: its toolbar hears it.
      case 'providerSession:changed': {
        events.providerSessionChanged.emit(
          payload as Parameters<typeof events.providerSessionChanged.emit>[0]
        );
        return;
      }
      case 'providerMutations:complete': {
        events.providerMutationComplete.emit(
          payload as Parameters<typeof events.providerMutationComplete.emit>[0]
        );
        return;
      }

      case 'favoriteQueries:added': {
        bindFor(ctx.deps.trpc, favoriteQueriesQuery).invalidate();
        bindFor(ctx.deps.trpc, sidebarTreeQuery).invalidate('favorites');
        return;
      }

      case 'favoriteQueries:removed': {
        bindFor(ctx.deps.trpc, favoriteQueriesQuery).invalidate();
        bindFor(ctx.deps.trpc, sidebarTreeQuery).invalidate('favorites');
        // Refetch only the named tab bodies; `tabMeta` does not carry `favoriteId`.
        invalidateUnlinkedTabs(ctx.deps.trpc, (payload as { tabIds: string[] }).tabIds);
        return;
      }

      case 'favoriteQueries:invalidate':
        bindFor(ctx.deps.trpc, favoriteQueriesQuery).invalidate();
        bindFor(ctx.deps.trpc, sidebarTreeQuery).invalidate('favorites');
        return;

      case 'sidebarFolders:invalidate':
        // Every section: an MCP folder write can move a node between them.
        bindFor(ctx.deps.trpc, sidebarTreeQuery).invalidateAll();
        return;

      case 'operationLogs:invalidate':
        // `activity_clear`: every read the modal shows refreshes.
        bindFor(ctx.deps.trpc, activityPageQuery).invalidateAll();
        bindFor(ctx.deps.trpc, activityCountQuery).invalidateAll();
        bindFor(ctx.deps.trpc, activityFacetsQuery).invalidateAll();
        bindFor(ctx.deps.trpc, operationLogsStorageSizeQuery).invalidate();
        return;

      case 'themes:invalidate':
        // The MCP push; `ThemeProvider` reads these.
        bindFor(ctx.deps.trpc, themesGetAllQuery).invalidate();
        bindFor(ctx.deps.trpc, activeThemeQuery).invalidate();
        bindFor(ctx.deps.trpc, activeThemeIdQuery).invalidate();
        return;

      /** The footer feed (`data/operationsFeed.ts`); full payloads, so order does not matter. */
      case 'operation:started':
      case 'operation:updated':
      case 'operation:settled':
      case 'operation:removed':
        applyOperationEvent({ type, payload } as OperationLifecycleEvent, now());
        return;

      case 'navigate-to-collection': {
        const detail = payload as {
          connectionId: string;
          dbName: string;
          collectionName: string;
        };
        events.navigateToCollection.emit(detail);
        return;
      }

      // `databaseMap.get`'s only invalidator; `databaseMap:focus` selects in an open map tab.
      case 'databaseMap:updated': {
        const target = payload as { connectionId: string; dbName: string };
        bindFor(ctx.deps.trpc, databaseMapQuery).invalidate(target.connectionId, target.dbName);
        bindFor(ctx.deps.trpc, databaseMapHintsQuery).invalidate(
          target.connectionId,
          target.dbName
        );
        bindFor(ctx.deps.trpc, sqlMapLinksQuery).invalidate(target.connectionId, target.dbName);
        void bindFor(ctx.deps.trpc, databaseMapCompareQuery).invalidateAll();
        return;
      }
      case 'databaseMap:focus':
        events.databaseMapFocus.emit(payload as DatabaseMapFocus);
        return;

      // Only the window holding the browser tab marks it; the sidecar names that window.
      case 'redisBrowser:intent': {
        const { tabId, intent, windowId } = payload as {
          tabId: string;
          intent: RedisBrowserIntent;
          windowId: string | null;
        };
        const detachedTabId = ctx.deps.detachedTabId ?? null;
        const shows =
          detachedTabId === null ? windowId === null : windowId !== null && detachedTabId === tabId;
        if (shows) markRedisIntent(tabId, intent);
        return;
      }

      case 'navigate-to-database': {
        const dbDetail = payload as { connectionId: string; dbName: string };
        events.navigateToDatabase.emit(dbDetail);
        return;
      }

      case 'navigate-to-connection': {
        const connDetail = payload as { connectionId: string };
        events.navigateToConnection.emit(connDetail);
        return;
      }

      case 'sidebar:expand': {
        const expandDetail = payload as {
          connectionId: string;
          dbName?: string;
          collectionName?: string;
        };
        events.sidebarExpand.emit(expandDetail);
        return;
      }

      case 'sidebar:collapse': {
        const collapseDetail = payload as {
          connectionId: string;
          dbName?: string;
          collectionName?: string;
        };
        events.sidebarCollapse.emit(collapseDetail);
        return;
      }

      case 'sidebar:toggle':
        events.sidebarToggle.emit();
        return;

      case 'sidebar:show':
        events.sidebarShow.emit();
        return;

      case 'sidebar:hide':
        events.sidebarHide.emit();
        return;
      case 'oidcSignIn:started': // The main window opens the page (`features/oidcSignIn/`).
        events.oidcSignInStarted.emit(payload as OidcSignInStarted);
        return;
      case 'oidcSignIn:ended':
        events.oidcSignInEnded.emit(payload as OidcSignInEnded);
        return;

      case 'window:set-bounds': {
        const bounds = payload as {
          windowId: string;
          x: number;
          y: number;
          width: number;
          height: number;
        };
        // The platform seam swallows every failure.
        void platform.setWindowBounds(bounds);
        return;
      }
    }
  }

  const subscription = ctx.deps.trpc.system.onTaskEvent.subscribe(undefined, {
    onStarted,
    onData: (event) => onData(event as { type: string; payload?: unknown })
  });
  ctx.onDispose(() => subscription.unsubscribe());

  return {
    /** Marker, matching `appController.ready` — there is nothing to read here. */
    ready: true as const
  };
});

export type ServerPushApi = CtrlApi<typeof serverPushController>;
