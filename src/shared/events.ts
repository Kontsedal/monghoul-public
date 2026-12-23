// Atomic event system for broadcasting UI side-effects from background tasks.
// Each event represents a single, reusable action (show toast, invalidate cache, navigate).
// The backend composes arrays of these per-operation instead of using operation-specific event types.

import type { MCPActivityEntry } from './mcp/mcpActivity';
import type { MCPApprovalEvent } from './mcp/mcpApprovals';
import type { OidcSignInEnded, OidcSignInStarted } from './oidcSignIn';
import type { OperationInfo } from './operations';
import type { SqlSessionSnapshot } from './providers/sql/sqlSession';
import type { Tab } from './types';

export type AtomicEvent =
  | {
      type: 'toast:show';
      payload: {
        message: string;
        /** `warning`: something may need the user's action, such as a write with no answer. */
        level: 'success' | 'error' | 'info' | 'warning';
        /** Stays until dismissed, for a message too long for four seconds. */
        persist?: true;
        /** `mcp` toasts carry an AI marker. Absent means `user`. */
        source?: 'user' | 'mcp';
      };
    }
  | {
      type: 'workspace:tab-added';
      payload: {
        tab: Tab;
        panelId: string;
        /** Insert after this tab instead of appending, so a clone lands beside its source. */
        insertAfterTabId?: string;
        /** Only `user` tabs may auto-run on open. */
        source?: 'user' | 'mcp';
      };
    }
  | {
      type: 'workspace:tab-removed';
      payload: {
        tabId: string;
        panelId: string;
        newActiveTabId?: string;
        newActivePanelId?: string;
      };
    }
  | {
      type: 'workspace:tab-activated';
      payload: { tabId: string; panelId: string };
    }
  | {
      type: 'workspace:tab-updated';
      payload: { tabId: string; changes: Record<string, unknown> };
    }
  | {
      type: 'workspace:tabs-reordered';
      payload: { panelId: string; tabIds: string[] };
    }
  // Full workspace invalidation, for layout changes. `closedTabId` names a tab whose close
  // emptied a panel, so the renderer can drop its editor buffers.
  | { type: 'workspace:invalidate'; payload?: { closedTabId?: string; reattachedTabId?: string } }
  // The connection tree is invalidated whole: local SQLite makes a refetch fast.
  | { type: 'connectionTree:invalidate' }
  // A PostgreSQL pin was added or removed.
  | { type: 'providerPins:changed'; payload: { connectionId: string } }
  // One committed catalog listing or stats write. `database` names the
  // parent of a collections listing; `database` and `collection` name an indexes listing's.
  | {
      type: 'providerCatalog:invalidate';
      payload:
        | {
            connectionId: string;
            listing: 'databases' | 'collections' | 'indexes';
            database?: string;
            collection?: string;
          }
        | {
            connectionId: string;
            /** Which engine's listing changed the cache under this parent. */
            listing: 'postgresql' | 'clickhouse' | 'sqlite' | 'redis';
            parentKey: string;
            /** A DDL marked every listing stale; the tree relists its open levels. */
            ddl?: true;
          };
    }
  // A SQL listing ended and changed the cache's coverage with no event above: it failed or was
  // cancelled, or it was a SQLite listing. Only the palette's cached
  // objects read the cache again.
  | { type: 'providerCatalog:coverage'; payload: { connectionId: string } }
  // A tab's result data is invalidated, not pushed: a result can be large.
  | { type: 'tab:invalidate'; payload: { tabId: string } }
  // Carry the post-write tab, so the renderer patches its caches. Absent when the tab could not
  // be read back; the renderer then invalidates `tab.get`.
  | { type: 'tab:execute-start'; payload: { tabId: string; operationId?: string; tab?: Tab } }
  // `operationId` names the run that wrote the result; only the newest run of a
  // tab writes, so a toolbar clears its Stop target only for its own run.
  | {
      type: 'tab:execute-complete';
      payload: { tabId: string; operationId?: string; tab?: Tab };
    }
  // A provider tab's source changed: a result of a lower request revision is a `Previous result`.
  | { type: 'providerResults:stale'; payload: { tabId: string; requestRevision: number } }
  // A write committed, or may have, in this database: a result read there before it may be out of
  // date. Nothing runs again. No database: a ClickHouse write, which can reach every database of
  // the connection.
  | {
      type: 'providerData:changed';
      payload: { connectionId: string; database?: string; operationId: string };
    }
  // A tab's open transaction opened, ran a statement, or ended: the tab's toolbar
  // shows it, also when the sidecar ended it (idle, a lost connection, a connection edit).
  | {
      type: 'providerSession:changed';
      payload: { tabId: string; snapshot: SqlSessionSnapshot };
    }
  // A grid batch's apply ended: the tab's draft reads the receipt by the
  // operation ID. `outcome` is the write outcome; the RETURNING rows never ride on the event.
  | {
      type: 'providerMutations:complete';
      payload: {
        operationId: string;
        tabId: string;
        snapshotId: string;
        outcome: 'committed' | 'rolled-back' | 'not-dispatched' | 'unknown';
      };
    }
  | {
      type: 'pinnedCollections:added';
      payload: {
        connectionId: string;
        dbName: string;
        collectionName: string;
        pinnedAt: string;
      };
    }
  | {
      type: 'pinnedCollections:removed';
      payload: {
        connectionId: string;
        dbName: string;
        collectionName: string;
      };
    }
  | { type: 'pinnedCollections:invalidate' }
  | {
      type: 'favoriteQueries:added';
      payload: {
        id: string;
        name: string;
        connectionId: string;
        dbName: string;
        code: string;
        createdAt: string;
      };
    }
  | {
      type: 'favoriteQueries:removed';
      // The tabs whose `favoriteId` the removal cleared: `favoriteQueries.remove` and the MCP tool.
      payload: { id: string; tabIds: string[] };
    }
  | { type: 'favoriteQueries:invalidate' }
  // A profile was saved or deleted: every window reads its profiles again, and after a delete its
  // favorites and pins.
  | { type: 'providerProfiles:invalidate'; payload?: { deleted: true } }
  | { type: 'sidebarFolders:invalidate' }
  | { type: 'operationLogs:invalidate' }
  /** Log row ids only, coalesced to 250 ms; an end goes at once. */
  | { type: 'operationLogs:changed'; payload: { operationIds: string[] } }
  | { type: 'themes:invalidate' }
  // The keybinding overrides changed: every window reads them again.
  | { type: 'uiState:keybindingOverrides' }
  // A connection's provider UI state changed, such as its Explain choice: every window reads it
  // again.
  | { type: 'uiState:providerState'; payload: { connectionId: string } }
  // A Hide or a Show Again in the tree changed a connection's tree filter: every window reads the
  // MongoDB profiles, or the SQL connection's tree options, again.
  | { type: 'uiState:treeVisibility'; payload: { connectionId: string; providerId: string } }
  | {
      type: 'navigate-to-collection';
      payload: { connectionId: string; dbName: string; collectionName: string };
    }
  /** A Database Map changed: a scan moved on, or a verdict or a relationship was written. */
  | { type: 'databaseMap:updated'; payload: { connectionId: string; dbName: string } }
  /**
   * A Redis browser tab's first action. `windowId` is the detached window holding it, or null for
   * the main one, since a shell can be stale right after a detach.
   */
  | {
      type: 'redisBrowser:intent';
      payload: {
        tabId: string;
        intent: { kind: 'scan' } | { kind: 'goTo'; key: string };
        windowId: string | null;
      };
    }
  /** Select a collection or a relationship in an open map tab: MCP's `mongodb_map_open`. */
  | {
      type: 'databaseMap:focus';
      payload: { tabId: string; collection?: string; relationshipId?: string };
    }
  // MCP approvals and audit. `mcp:approval-resolved` fires on every transition with the full
  // summary, so the renderer upserts by `id`: a reconnect can deliver a later one first.
  | MCPApprovalEvent
  /** The recorded row — upsert by `id`; `resolve()` re-broadcasts the same entry. */
  | { type: 'mcp:activity'; payload: { activity: MCPActivityEntry } }
  /** A client connected or disconnected — the renderer re-reads the session count. */
  | { type: 'mcp:sessions-changed' }
  | {
      type: 'window:set-bounds';
      payload: { windowId: string; x: number; y: number; width: number; height: number };
    }
  | {
      type: 'navigate-to-database';
      payload: { connectionId: string; dbName: string };
    }
  | {
      type: 'navigate-to-connection';
      payload: { connectionId: string };
    }
  | {
      type: 'sidebar:expand';
      payload: { connectionId: string; dbName?: string; collectionName?: string };
    }
  | {
      type: 'sidebar:collapse';
      payload: { connectionId: string; dbName?: string; collectionName?: string };
    }
  | { type: 'sidebar:toggle' }
  | { type: 'sidebar:show' }
  | { type: 'sidebar:hide' }
  // Operation lifecycle from `OperationsModel`, with the full `OperationInfo` so clients can upsert
  // in any order. `operation:updated` is throttled to one per 200ms per operation.
  | { type: 'operation:started'; payload: { operation: OperationInfo } }
  | { type: 'operation:updated'; payload: { operation: OperationInfo } }
  | { type: 'operation:settled'; payload: { operation: OperationInfo } }
  /** The registry dropped the row after its linger window — the client can too. */
  | { type: 'operation:removed'; payload: { operationId: string } }
  | {
      type: 'connectionStatus:changed';
      payload: { connectionId: string; status: 'online' | 'offline' };
    }
  // A MONGODB-OIDC sign-in waits for the person: the renderer opens the authorization URL in the
  // browser. `ended` follows every `started`, with the outcome. No token is in either payload.
  | { type: 'oidcSignIn:started'; payload: OidcSignInStarted }
  | { type: 'oidcSignIn:ended'; payload: OidcSignInEnded };
