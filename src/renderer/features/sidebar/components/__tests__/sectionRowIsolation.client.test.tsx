import type { SidebarTreeNode } from '@renderer/components/dndShared';
import { FavoriteQueriesSection } from '@renderer/features/sidebar/components/favoriteQueriesSection';
import { PinnedCollectionsSection } from '@renderer/features/sidebar/components/pinnedCollectionsSection';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A row's open affordance is a `<button>` and its action button (Remove from favorites, Unpin
 * collection) is its sibling, so a click on the action cannot bubble into the open handler. The
 * cases are at the component level with plain spies: through the bridge, opening a favorite goes
 * through an async `workspace.get` first, so "no addQuery call" stays true even with the bug.
 */

// Both sections declare their own local item/connection shapes rather than importing from
// `@shared/types`, so these fixtures are structural.
const CONNECTION = { id: 'c1', name: 'Local', color: '#22c55e' };
const FAVORITE = {
  id: 'f1',
  type: 'query' as const,
  name: 'Active orders',
  connectionId: 'c1',
  code: 'db.orders.find({})',
  createdAt: '2026-08-22T00:00:00.000Z'
};
const PINNED = { id: 'p1', connectionId: 'c1', dbName: 'shop', collectionName: 'orders' };

/** The sections render from the sidebar TREE, not from the item list: each row needs a node. */
const node = (
  section: SidebarTreeNode['section'],
  nodeType: SidebarTreeNode['nodeType'],
  itemId: string
): SidebarTreeNode => ({
  id: `n-${itemId}`,
  section,
  nodeType,
  parentId: null,
  sortOrder: 0,
  name: null,
  isCollapsed: false,
  itemId,
  createdAt: '2026-08-22T00:00:00.000Z'
});

describe('sidebar section rows keep their action buttons out of the open handler', () => {
  it('neither removing nor editing a favourite opens it', () => {
    const onOpenQuery = vi.fn(() => Promise.resolve());
    const onRemove = vi.fn(() => Promise.resolve());
    const onEdit = vi.fn();
    render(
      <FavoriteQueriesSection
        favoriteQueries={[FAVORITE]}
        treeNodes={[node('favorites', 'favorite_query', 'f1')]}
        connections={[CONNECTION]}
        searchTerm=""
        onOpenQuery={onOpenQuery}
        onEdit={onEdit}
        onRemove={onRemove}
      />
    );

    const row = screen.getByText('Active orders').closest('.group') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Remove from favorites' }));

    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onOpenQuery).not.toHaveBeenCalled();

    // Rename is the second sibling action.
    fireEvent.click(within(row).getByRole('button', { name: 'Edit favorite' }));
    expect(onEdit).toHaveBeenCalledWith(FAVORITE);
    expect(onOpenQuery).not.toHaveBeenCalled();

    // …and the row still opens when the row itself is clicked.
    fireEvent.click(within(row).getByText('Active orders'));
    expect(onOpenQuery).toHaveBeenCalledTimes(1);
  });

  it('unpinning a collection does not open it', () => {
    const onOpenCollection = vi.fn(() => Promise.resolve());
    const onUnpin = vi.fn(() => Promise.resolve());
    render(
      <PinnedCollectionsSection
        pinnedCollections={[PINNED]}
        treeNodes={[node('pinned', 'pinned_collection', 'p1')]}
        connections={[CONNECTION]}
        searchTerm=""
        onOpenCollection={onOpenCollection}
        onUnpin={onUnpin}
      />
    );

    const row = screen.getByText('orders').closest('[data-pinned-collection]') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Unpin collection' }));

    expect(onUnpin).toHaveBeenCalledTimes(1);
    expect(onOpenCollection).not.toHaveBeenCalled();

    fireEvent.click(within(row).getByText('orders'));
    expect(onOpenCollection).toHaveBeenCalledTimes(1);
  });
});
