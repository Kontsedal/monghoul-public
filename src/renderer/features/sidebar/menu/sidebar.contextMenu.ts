/**
 * The Sidebar's context menu model: the action handlers behind it (`sidebar.menuActions.ts`),
 * and `menuSections`, the `computed` the view renders.
 *
 * It is a sibling module of `sidebar.controller.ts` and runs on the controller's `ctx`. The
 * controller keeps `activeMenu` and `openMenu`/`closeMenu`, because the tree's row gestures open
 * a menu before this module is constructed.
 *
 * The file header of `sidebar.controller.ts` explains why `menuSections` is a `computed` over the
 * menu target and not a pushed value.
 */

import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed } from '@kontsedal/olas-core';
import type { ConnectionStatusMap } from '@renderer/data/queries/connections/connectionTree';
import type { FavoriteQueryRecord } from '@renderer/data/writes/favorites';
import { profileUsesOidc } from '@renderer/features/oidcSignIn/oidcProfile';
import type { TreeConnection } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.catalog';
import type { ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import { connectSqlRoot } from '@renderer/workspace/providers/sql/sqlConnect';
import { getSnippetListFor } from '@renderer/workspace/snippetCode';
import type { SqlTrees } from '../providerTrees/sidebar.sqlTrees';
import type { RowVisibility } from '../rows/sidebar.hiddenRows';
import type { TreeVisibility } from '../rows/sidebar.visibility';
import type { ContextMenuTarget } from '../sidebar.types';
import { isClickhouseTarget } from './sidebar.clickhouseMenu';
import { createClickhouseMenu } from './sidebar.clickhouseMenuActions';
import {
  buildContextMenuSections,
  type ContextMenuActions,
  isMenuTargetLive,
  isMenuTargetOnline,
  type SnippetTemplate
} from './sidebar.menu';
import {
  createSidebarMenuActions,
  type SidebarMenuActionsCollaborators,
  type SidebarMenuActionsResult
} from './sidebar.menuActions';
import {
  createFavoriteMenuActions,
  type FavoriteMenuActionsCollaborators
} from './sidebar.menuActions.favorite';
import { createOidcSignOut } from './sidebar.oidcSignOut';
import { isPostgresqlTarget } from './sidebar.postgresqlMenu';
import {
  createPostgresqlMenu,
  type PostgresqlMenuCollaborators
} from './sidebar.postgresqlMenuActions';
import { isRedisTarget } from './sidebar.redisMenu';
import { createRedisMenu } from './sidebar.redisMenuActions';
import { isSqliteTarget } from './sidebar.sqliteMenu';
import { createSqliteMenu } from './sidebar.sqliteMenuActions';
import { createTableDesignMenu } from './sidebar.tableDesignMenu';

const NO_MENU_SECTIONS: ActionMenuSection[] = [];
const NO_SNIPPETS: SnippetTemplate[] = [];

export interface SidebarContextMenuCollaborators
  extends SidebarMenuActionsCollaborators,
    Omit<FavoriteMenuActionsCollaborators, 'closeMenu'> {
  menuTarget: ReadSignal<ContextMenuTarget | null>;
  /** The tree's data (`treeConnectionsOf`): what the menu checks its target against. */
  treeConnections: ReadSignal<readonly TreeConnection[]>;
  connectionStatuses: ReadSignal<ConnectionStatusMap>;
  /** The `snippets.getAll` subscription: the collection menu lists its snippets. */
  snippetsSub: { data: ReadSignal<Parameters<typeof getSnippetListFor>[0]> };
  /** The SQL rows' menu parts: every engine's menu reads the same trees and pins. */
  sql: Omit<
    PostgresqlMenuCollaborators,
    'closeMenu' | 'editConnection' | 'deleteConnection' | 'tree'
  > & { tree: SqlTrees };
  /** The tree's Hide and Show Again. */
  treeVisibility: TreeVisibility;
}

export type SidebarContextMenu = Omit<SidebarMenuActionsResult, 'actions'> & {
  /** The handlers, for the tree projection, which reads them at click time. */
  menuActions: ContextMenuActions;
  menuSections: ReadSignal<ActionMenuSection[]>;
};

const visibilityInput = (visibility: RowVisibility | undefined) =>
  visibility ? { visibility } : {};

export function createSidebarContextMenu(
  ctx: Ctx,
  collaborators: SidebarContextMenuCollaborators
): SidebarContextMenu {
  const {
    menuTarget,
    treeConnections,
    connectionStatuses,
    snippetsSub,
    favoriteQueries,
    onOpenQuery,
    onEditFavorite,
    onRemoveFavorite,
    sql,
    treeVisibility,
    ...actionCollaborators
  } = collaborators;

  /**
   * What Hide and Show Again read of a tree row's target, read when the menu opens. A pinned
   * collection's menu offers neither: the Pinned section shows its pins whatever the tree hides.
   */
  const visibilityOf = (target: ContextMenuTarget): RowVisibility | undefined => {
    if (target.type === 'collection' && target.pinned) return undefined;
    if (target.type === 'database' || target.type === 'collection') {
      return treeVisibility.mongoTargetVisibility(target);
    }
    if (isPostgresqlTarget(target)) return sql.tree.postgresql.visibilityOf(target);
    if (isClickhouseTarget(target)) return sql.tree.clickhouse.visibilityOf(target);
    return undefined;
  };

  const { actions, isCollectionPinned, needsConnectPrompt, connectWithPrompts } =
    createSidebarMenuActions(ctx, actionCollaborators);
  const signOutOidc = createOidcSignOut(ctx, actionCollaborators.closeMenu);
  /** The SQL rows' menus: the profile rows reuse the MongoDB handlers by ID. */
  const sqlMenuParts = {
    ...sql,
    closeMenu: actionCollaborators.closeMenu,
    editConnection: (target: Parameters<typeof actions.editConnection>[0]) =>
      actions.editConnection(target),
    deleteConnection: (target: Parameters<typeof actions.deleteConnection>[0]) =>
      actions.deleteConnection(target)
  };
  const postgresqlMenu = createPostgresqlMenu(ctx, sqlMenuParts);
  const clickhouseMenu = createClickhouseMenu(ctx, sqlMenuParts);
  const sqliteMenu = createSqliteMenu(ctx, sqlMenuParts);
  const redisMenu = createRedisMenu(ctx, sqlMenuParts);
  const tableDesignMenu = createTableDesignMenu(ctx, {
    profileName: (connectionId) => sql.tree.profileOf(connectionId)?.name ?? '',
    closeMenu: sqlMenuParts.closeMenu
  });
  const menuActions: ContextMenuActions = {
    ...actions,
    ...createFavoriteMenuActions(ctx, {
      favoriteQueries,
      closeMenu: actionCollaborators.closeMenu,
      onOpenQuery,
      onEditFavorite,
      onRemoveFavorite
    }),
    connectSqlRoot(target) {
      actionCollaborators.closeMenu();
      void connectSqlRoot(ctx.deps, target);
    },
    signOutOidc: (target) => void signOutOidc(target),
    changeVisibility(target, action) {
      actionCollaborators.closeMenu();
      const visibility = visibilityOf(target);
      if (visibility) void treeVisibility.change(visibility, action);
    },
    postgresql: postgresqlMenu.actions,
    clickhouse: clickhouseMenu.actions,
    sqlite: sqliteMenu.actions,
    redis: redisMenu.actions,
    tableDesign: tableDesignMenu
  };
  const hasFavoriteIn =
    (favorites: readonly FavoriteQueryRecord[]) =>
    (favoriteId: string): boolean =>
      favorites.some((favorite) => favorite.id === favoriteId);

  /**
   * Whether the menu's target is still in the sidebar: read by the computed below, by the
   * close effect and by every row's dispatch at its click. A list the tree has not loaded reads
   * as empty, so the first check of a target records whether its row was there, and only a target
   * that was there and then left counts as gone.
   */
  const presentAtOpen = new WeakMap<ContextMenuTarget, boolean>();
  const isLiveIn = (
    target: ContextMenuTarget,
    connections: readonly TreeConnection[],
    favorites: readonly FavoriteQueryRecord[]
  ): boolean => {
    const now = isMenuTargetLive(
      target,
      connections,
      isCollectionPinned,
      hasFavoriteIn(favorites),
      (target) =>
        isClickhouseTarget(target)
          ? clickhouseMenu.isLive(target)
          : isSqliteTarget(target)
            ? sqliteMenu.isLive(target)
            : isRedisTarget(target)
              ? redisMenu.isLive(target)
              : postgresqlMenu.isLive(target)
    );
    const atOpen = presentAtOpen.get(target);
    if (atOpen === undefined) {
      presentAtOpen.set(target, now);
      return true;
    }
    return !atOpen || now;
  };
  /** Tracked: the boolean computed below re-runs when the tree's data changes. */
  const isLive = (target: ContextMenuTarget): boolean => {
    // The SQL rows and pins are tracked too, so a menu on a row that left closes.
    if (
      isPostgresqlTarget(target) ||
      isClickhouseTarget(target) ||
      isSqliteTarget(target) ||
      isRedisTarget(target)
    ) {
      void sql.tree.roots.value;
      void sql.resourcePins.value;
    }
    return isLiveIn(target, treeConnections.value, favoriteQueries.value);
  };
  /**
   * Untracked, for the rows the menu builds and for their dispatch: a refreshed tree that leaves
   * the target in place must not rebuild the menu.
   */
  const isLiveUntracked = (target: ContextMenuTarget): boolean =>
    isLiveIn(target, treeConnections.peek(), favoriteQueries.peek());

  /**
   * The menu **model**, a `computed` — see the file header for why a pushed value could not work.
   *
   * The closed case returns one stable empty array rather than a fresh `[]`, so nothing
   * re-renders the view while no menu is open. A target that left shows no row.
   */
  // A boolean of its own, so a refreshed connection list that leaves the target in place does
  // not rebuild the menu.
  const targetIsLive = computed(() => {
    const target = menuTarget.value;
    return !!target && isLive(target);
  });

  const menuSections = computed<ActionMenuSection[]>(() => {
    const target = menuTarget.value;
    if (!target) return NO_MENU_SECTIONS;
    return buildContextMenuSections(
      target,
      {
        isOnline: isMenuTargetOnline(target, connectionStatuses.value),
        usesOidc:
          target.type === 'connection' &&
          profileUsesOidc(
            actionCollaborators.connections.value?.find((c) => c.id === target.connectionId)
          ),
        isPinned:
          target.type === 'collection' &&
          isCollectionPinned(target.connectionId, target.dbName, target.collectionName),
        snippets:
          target.type === 'collection'
            ? getSnippetListFor(snippetsSub.data.value, target.collectionName)
            : NO_SNIPPETS,
        ...(isPostgresqlTarget(target) ? { postgresql: postgresqlMenu.inputsOf(target) } : {}),
        ...(isClickhouseTarget(target) ? { clickhouse: clickhouseMenu.inputsOf(target) } : {}),
        ...(isSqliteTarget(target) ? { sqlite: sqliteMenu.inputsOf(target) } : {}),
        ...(isRedisTarget(target) ? { redis: redisMenu.inputsOf(target) } : {}),
        ...visibilityInput(visibilityOf(target))
      },
      menuActions,
      isLiveUntracked,
      ctx.deps.toast
    );
  });

  // A menu whose row left the tree closes: a refresh, a drop elsewhere or a
  // disconnect can take it while the menu is open.
  ctx.effect(() => {
    if (menuTarget.value && !targetIsLive.value) actionCollaborators.closeMenu();
  });

  return { menuActions, menuSections, isCollectionPinned, needsConnectPrompt, connectWithPrompts };
}
