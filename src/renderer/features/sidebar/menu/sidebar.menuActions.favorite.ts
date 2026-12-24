/**
 * The context menu of a row in the Favorites section.
 *
 * The menu names a favorite by its ID, and each action reads the favorite from the list the
 * section renders, at the click. A favorite another window deleted in between does nothing: the
 * menu closes, because `isMenuTargetLive` no longer finds it.
 *
 * Open, Edit and Delete are the row's own click and hover buttons, so they call the same
 * handlers. Assign Connection opens the connection picker, which keeps the pick and opens no tab.
 */

import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import type { FavoriteQueryRecord } from '@renderer/data/writes/favorites';
import type { FavoriteMenuTarget } from '../sidebar.types';
import type { ContextMenuActions } from './sidebar.menu';

export type FavoriteMenuActions = Pick<
  ContextMenuActions,
  | 'openFavorite'
  | 'assignFavoriteConnection'
  | 'copyFavoriteQuery'
  | 'editFavorite'
  | 'deleteFavorite'
>;

export interface FavoriteMenuActionsCollaborators {
  favoriteQueries: ReadSignal<readonly FavoriteQueryRecord[]>;
  closeMenu: () => void;
  onOpenQuery: (favorite: FavoriteQueryRecord) => Promise<void>;
  onEditFavorite: (favorite: FavoriteQueryRecord) => void;
  onRemoveFavorite: (id: string) => Promise<void>;
}

export function createFavoriteMenuActions(
  ctx: Ctx,
  collaborators: FavoriteMenuActionsCollaborators
): FavoriteMenuActions {
  const { favoriteQueries, closeMenu, onOpenQuery, onEditFavorite, onRemoveFavorite } =
    collaborators;

  /** The favorite at the click, or `undefined` when it went after the menu opened. */
  function favoriteOf(target: FavoriteMenuTarget): FavoriteQueryRecord | undefined {
    closeMenu();
    return favoriteQueries.peek().find((favorite) => favorite.id === target.favoriteId);
  }

  return {
    openFavorite(target) {
      const favorite = favoriteOf(target);
      // The open toasts its own failure.
      if (favorite) onOpenQuery(favorite).catch(() => {});
    },
    assignFavoriteConnection(target) {
      const favorite = favoriteOf(target);
      if (favorite)
        ctx.deps.modals.openRegistry('pick-connection', {
          purpose: 'assign',
          favoriteId: favorite.id
        });
    },
    copyFavoriteQuery(target) {
      const favorite = favoriteOf(target);
      if (!favorite) return;
      void ctx.deps.clipboard
        .writeText(favorite.code)
        .then(() => ctx.deps.toast.success('Copied to clipboard'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    },
    editFavorite(target) {
      const favorite = favoriteOf(target);
      if (favorite) onEditFavorite(favorite);
    },
    deleteFavorite(target) {
      const favorite = favoriteOf(target);
      // The remove toasts its own failure.
      if (favorite) onRemoveFavorite(favorite.id).catch(() => {});
    }
  };
}
