/** The toolbar's favorite buttons: save the query, update the favorite it came from, remove it. */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import {
  addFavoriteFromTab,
  removeFavorite,
  syncFavoriteFromTab
} from '@renderer/data/writes/favorites';
import type { QueryTab } from '@shared/types';

export interface ToolbarFavoritesCollaborators {
  tabId: string;
  tab: ReadSignal<QueryTab | undefined>;
  /** The editor's text, which a save must find not empty. */
  currentCode: ReadSignal<string>;
}

export function createToolbarFavorites(ctx: Ctx, collaborators: ToolbarFavoritesCollaborators) {
  const { tabId, tab, currentCode } = collaborators;

  /** The flags belong to whoever renders the buttons; the writes are shared functions. */
  const isSavingFavorite = signal(false);
  const isSyncingFavorite = signal(false);
  const isRemovingFavorite = signal(false);

  /** A favorite takes the stored code, so wait for the save lane; nothing if it did not save. */
  async function codeSaved(failure: string): Promise<boolean> {
    try {
      await ctx.deps.commands.saveLanes().flush(tabId);
      return true;
    } catch (error) {
      ctx.deps.toast.error(failure, {
        detail: error instanceof Error ? error.message : String(error)
      });
      return false;
    }
  }

  async function onSaveFavorite(): Promise<void> {
    const t = tab.peek();
    if (!t || !currentCode.peek().trim()) {
      ctx.deps.toast.error('Cannot save empty query as favorite');
      return;
    }
    if (isSavingFavorite.peek()) return;
    isSavingFavorite.set(true);
    try {
      if (!(await codeSaved('The favorite was not saved'))) return;
      await addFavoriteFromTab(ctx.deps.trpc, { tabId, name: t.title || 'Untitled' });
    } finally {
      isSavingFavorite.set(false);
    }
    ctx.deps.toast.success('Saved to favorites');
    ctx.deps.tips.show('save-favorite');
  }

  async function onUpdateFavorite(): Promise<void> {
    const favId = tab.peek()?.favoriteId;
    if (favId) {
      isSyncingFavorite.set(true);
      try {
        if (!(await codeSaved('The favorite was not updated'))) return;
        await syncFavoriteFromTab(ctx.deps.trpc, { favoriteId: favId, tabId });
      } finally {
        isSyncingFavorite.set(false);
      }
      ctx.deps.toast.success('Favorite updated');
    }
  }

  async function onRemoveFavorite(): Promise<void> {
    const favId = tab.peek()?.favoriteId;
    if (favId) {
      isRemovingFavorite.set(true);
      try {
        await removeFavorite(ctx.deps.trpc, { id: favId });
      } finally {
        isRemovingFavorite.set(false);
      }
      ctx.deps.toast.success('Favorite removed');
    }
  }

  return {
    isSavingFavorite,
    isSyncingFavorite,
    isRemovingFavorite,
    onSaveFavorite,
    onUpdateFavorite,
    onRemoveFavorite
  };
}
