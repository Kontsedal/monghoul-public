/**
 * The Sidebar's sync behind a loading key, and the two things a failed sync must do. A row gets its
 * children two ways: the user expands it (`sidebar.rowInteraction.ts`), or something reveals a path
 * (`sidebar.navigation.ts`: the palette, a deep link, an MCP tool). Both run the same loads and
 * must fail the same way:
 *
 * - the sync mutations are `reportedByCaller`, so a caller with no `catch` gives an unhandled
 *   rejection and a row that opened onto nothing;
 * - a `savePassword: false` connection answers `PASSWORD_REQUIRED`, which must prompt on both
 *   paths.
 *
 * `connectWithPrompts` and `needsConnectPrompt` are passed in as wrappers, because
 * `sidebar.menuActions.ts` is constructed later in the controller; they are only called after that.
 */

import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { isRefreshCancelled } from '@renderer/data/queries/catalog/providerCatalog';
import type { TreeConnection } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import { encodeTreeId } from '@renderer/utils/treeIds';
import type { ConnectOutcome } from './sidebar.types';

export interface SidebarSyncCollaborators {
  /** The olas `profilesQuery` list — read for the connection's name in the prompt. */
  connections: ReadSignal<TreeConnection[]>;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  /** The details re-read every load is followed by (`SidebarCatalog.rereadDetails`). */
  rereadDetails: (itemId: string) => Promise<void>;
  expandItem: (itemId: string) => void;
  /** `sidebar.freshness.ts`: a list fetched with success, and one that failed. */
  markChecked: (itemId: string) => void;
  markProblem: (itemId: string, error: unknown) => void;
  /** `sidebar.connectPrompts.ts`'s pair, passed as wrappers — see the module note. */
  needsConnectPrompt: (error: unknown) => boolean;
  connectWithPrompts: (
    connectionId: string,
    connectionName: string,
    treeItemId: string,
    cause?: unknown
  ) => Promise<ConnectOutcome>;
}

/**
 * How `expandWithSync` ends.
 *
 * - `reveal`: expand the row when the sync is done. The bus listeners want this, because they
 *   are revealing a path. The tree's own expand does not: its row is already open, and expanding
 *   it again when the sync ends would re-open a row the user closed while it ran.
 * - `report`: how a failure is shown. `toast` for a reveal from elsewhere in the app, `inline` for
 *   the tree's own expand, where the open row shows the failure as its status line.
 */
export interface ExpandWithSyncOptions {
  reveal?: boolean;
  report?: 'toast' | 'inline';
}

export interface SidebarSync {
  /** Load (if needed) behind a loading key, re-read the details, expand the row if asked. Rejects. */
  syncWithLoading: (
    itemId: string,
    needsSync: boolean,
    syncFn: () => Promise<unknown>,
    reveal?: boolean
  ) => Promise<void>;
  /** `syncWithLoading` that prompts for a missing password and reports anything else. */
  expandWithSync: (
    itemId: string,
    connectionId: string,
    needsSync: boolean,
    failureLabel: string,
    syncFn: () => Promise<unknown>,
    options?: ExpandWithSyncOptions
  ) => Promise<void>;
}

export function createSidebarSync(ctx: Ctx, collaborators: SidebarSyncCollaborators): SidebarSync {
  const {
    connections,
    addLoadingKey,
    removeLoadingKey,
    rereadDetails,
    expandItem,
    markChecked,
    markProblem,
    needsConnectPrompt,
    connectWithPrompts
  } = collaborators;

  const syncWithLoading = async (
    itemId: string,
    needsSync: boolean,
    syncFn: () => Promise<unknown>,
    reveal = true
  ) => {
    if (needsSync) addLoadingKey(itemId);
    try {
      // `replaced`: a newer refresh of the same listing started, and it reports.
      if (needsSync && (await syncFn()) !== 'replaced') markChecked(itemId);
      await rereadDetails(itemId);
      if (reveal) expandItem(itemId);
    } finally {
      if (needsSync) removeLoadingKey(itemId);
    }
  };

  /**
   * `syncWithLoading`, plus what revealing a row must do on failure. It prompts for a missing
   * password: expanding is often the first thing done with a connection that does not save its
   * password, so it runs the same ask, connect, retry loop as Connect and then re-runs the sync. It
   * reports every other failure, which would otherwise be an unhandled rejection.
   */
  async function expandWithSync(
    itemId: string,
    connectionId: string,
    needsSync: boolean,
    failureLabel: string,
    syncFn: () => Promise<unknown>,
    options: ExpandWithSyncOptions = {}
  ): Promise<void> {
    const { reveal = true, report = 'toast' } = options;
    const fail = (error: unknown) => {
      // A stopped refresh wrote nothing, and nothing failed: no status line, no toast.
      if (isRefreshCancelled(error)) return;
      markProblem(itemId, error);
      if (report === 'toast') {
        ctx.deps.toast.error(`${failureLabel}`, { detail: errorMessage(error, 'Unknown error') });
      }
    };
    try {
      await syncWithLoading(itemId, needsSync, syncFn, reveal);
      return;
    } catch (error) {
      if (isRefreshCancelled(error) || !needsConnectPrompt(error)) {
        fail(error);
        return;
      }
      const name = connections.peek().find((c) => c.id === connectionId)?.name ?? 'This connection';
      const outcome = await connectWithPrompts(
        connectionId,
        name,
        encodeTreeId('connection', connectionId),
        error
      );
      if (outcome !== 'connected') {
        // The open row would otherwise sit over nothing, with no word about why. The reason is the
        // step the user cancelled, not the first failure: a password can come before a key.
        const reason =
          outcome === 'key-not-trusted'
            ? 'The SSH host key was not trusted'
            : 'The password was not entered';
        if (report === 'inline') markProblem(itemId, new Error(reason));
        return;
      }
      try {
        await syncWithLoading(itemId, true, syncFn, reveal);
      } catch (retryError) {
        fail(retryError);
      }
    }
  }

  return { syncWithLoading, expandWithSync };
}
