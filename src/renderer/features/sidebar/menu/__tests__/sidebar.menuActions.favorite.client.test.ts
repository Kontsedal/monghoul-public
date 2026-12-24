/**
 * A favorite row's menu. Each action reads the favorite at the click, so one another window deleted
 * after the menu opened does nothing.
 */
import { signal } from '@kontsedal/olas-core';
import { createFavoriteMenuActions } from '@renderer/features/sidebar/menu/sidebar.menuActions.favorite';
import type { FavoriteMenuTarget } from '@renderer/features/sidebar/sidebar.types';
import { describe, expect, it, vi } from 'vitest';

const FAVORITE = { id: 'f1', type: 'query', name: 'Orders', code: 'db.orders.find({})' };
const TARGET: FavoriteMenuTarget = {
  type: 'favorite',
  favoriteId: 'f1',
  favoriteType: 'query',
  name: 'Orders'
};

const OTHER = { id: 'f0', type: 'query', name: 'Users', code: 'db.users.find({})' };

function setup(favorites: unknown[] = [OTHER, FAVORITE]) {
  const deps = {
    modals: { openRegistry: vi.fn() },
    clipboard: { writeText: vi.fn(async () => {}) },
    toast: { success: vi.fn(), error: vi.fn() }
  };
  const handlers = {
    closeMenu: vi.fn(),
    onOpenQuery: vi.fn(async () => {}),
    onEditFavorite: vi.fn(),
    onRemoveFavorite: vi.fn(async () => {})
  };
  const actions = createFavoriteMenuActions({ deps } as never, {
    favoriteQueries: signal(favorites as never),
    ...handlers
  });
  return { actions, deps, handlers };
}

describe('createFavoriteMenuActions', () => {
  it('opens, edits and deletes through the row’s own handlers', () => {
    const { actions, handlers } = setup();
    actions.openFavorite(TARGET);
    actions.editFavorite(TARGET);
    actions.deleteFavorite(TARGET);
    expect(handlers.onOpenQuery).toHaveBeenCalledWith(FAVORITE);
    expect(handlers.onEditFavorite).toHaveBeenCalledWith(FAVORITE);
    expect(handlers.onRemoveFavorite).toHaveBeenCalledWith('f1');
    expect(handlers.closeMenu).toHaveBeenCalledTimes(3);
  });

  it('Assign Connection opens the picker to assign', () => {
    const { actions, deps } = setup();
    actions.assignFavoriteConnection(TARGET);
    expect(deps.modals.openRegistry).toHaveBeenCalledWith('pick-connection', {
      purpose: 'assign',
      favoriteId: 'f1'
    });
  });

  it('Copy Query copies the code', async () => {
    const { actions, deps } = setup();
    actions.copyFavoriteQuery(TARGET);
    expect(deps.clipboard.writeText).toHaveBeenCalledWith('db.orders.find({})');
    await vi.waitFor(() => expect(deps.toast.success).toHaveBeenCalledWith('Copied to clipboard'));
  });

  it('does nothing for a favorite that went after the menu opened', () => {
    const { actions, deps, handlers } = setup([]);
    actions.openFavorite(TARGET);
    actions.assignFavoriteConnection(TARGET);
    actions.copyFavoriteQuery(TARGET);
    actions.deleteFavorite(TARGET);
    expect(handlers.onOpenQuery).not.toHaveBeenCalled();
    expect(deps.modals.openRegistry).not.toHaveBeenCalled();
    expect(deps.clipboard.writeText).not.toHaveBeenCalled();
    expect(handlers.onRemoveFavorite).not.toHaveBeenCalled();
    expect(handlers.closeMenu).toHaveBeenCalledTimes(4);
  });
});
