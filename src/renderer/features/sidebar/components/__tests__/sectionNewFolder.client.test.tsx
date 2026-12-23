import type { SidebarTreeNode } from '@renderer/components/dndShared';
import { FavoriteQueriesSection } from '@renderer/features/sidebar/components/favoriteQueriesSection';
import { PinnedCollectionsSection } from '@renderer/features/sidebar/components/pinnedCollectionsSection';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * The New folder button in a section header is hidden until the pointer is over the section.
 * It shows through `group-hover/section`, so the section's own box must carry `group/section`.
 * An empty section draws its header from a second branch, and that branch needs the class too.
 */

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

const CONNECTIONS = [{ id: 'c1', name: 'Local' }];

const favorites = (empty: boolean) =>
  render(
    <FavoriteQueriesSection
      favoriteQueries={
        empty
          ? []
          : [
              {
                id: 'f1',
                type: 'query' as const,
                name: 'Active orders',
                connectionId: 'c1',
                code: 'db.orders.find({})',
                createdAt: '2026-08-22T00:00:00.000Z'
              }
            ]
      }
      treeNodes={empty ? [] : [node('favorites', 'favorite_query', 'f1')]}
      connections={CONNECTIONS}
      searchTerm=""
      onOpenQuery={() => Promise.resolve()}
      onEdit={() => {}}
      onRemove={() => Promise.resolve()}
      onCreateFolder={() => {}}
    />
  );

const pinned = (empty: boolean) =>
  render(
    <PinnedCollectionsSection
      pinnedCollections={
        empty ? [] : [{ id: 'p1', connectionId: 'c1', dbName: 'shop', collectionName: 'orders' }]
      }
      treeNodes={empty ? [] : [node('pinned', 'pinned_collection', 'p1')]}
      connections={CONNECTIONS}
      searchTerm=""
      onOpenCollection={() => Promise.resolve()}
      onUnpin={() => Promise.resolve()}
      onCreateFolder={() => {}}
    />
  );

/** The box whose hover shows the New folder button. */
const hoverGroupOf = (button: HTMLElement) => button.closest('.group\\/section');

describe('the New folder button shows when the pointer is over its section', () => {
  for (const empty of [false, true]) {
    const state = empty ? 'an empty' : 'a filled';

    it(`in ${state} Favorites section`, () => {
      favorites(empty);
      expect(hoverGroupOf(screen.getByTitle('New folder'))).toBe(
        screen.getByTestId('sidebar-section-favorites')
      );
    });

    it(`in ${state} Pinned section`, () => {
      pinned(empty);
      expect(hoverGroupOf(screen.getByTitle('New folder'))).toBe(
        screen.getByTestId('sidebar-section-pinned')
      );
    });
  }
});
