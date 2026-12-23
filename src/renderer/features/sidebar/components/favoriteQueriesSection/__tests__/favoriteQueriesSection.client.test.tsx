import type { SidebarTreeNode } from '@renderer/components/dndShared';
import { FavoriteQueriesSection } from '@renderer/features/sidebar/components/favoriteQueriesSection';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * Favorites in the sidebar. A deleted connection keeps its favorites with no connection, and the
 * section shows such a query as "No connection (was Prod)", finds it by the connection it lost,
 * and gives each row a context menu.
 */

const CONNECTION = { id: 'c1', name: 'Local', color: '#22c55e' };

const favorite = (
  name: string,
  type: 'query' | 'markdown',
  connectionId?: string,
  formerConnectionName?: string
) => ({
  id: name,
  name,
  type,
  connectionId,
  formerConnectionName,
  code: 'db.orders.find({})',
  createdAt: '2026-10-07T00:00:00.000Z'
});

const node = (itemId: string, sortOrder: number): SidebarTreeNode => ({
  id: `n-${itemId}`,
  section: 'favorites',
  nodeType: 'favorite_query',
  parentId: null,
  sortOrder,
  name: null,
  isCollapsed: false,
  itemId,
  createdAt: '2026-10-07T00:00:00.000Z'
});

const FAVORITES = [
  favorite('Listed query', 'query', 'c1'),
  favorite('Query with no connection', 'query'),
  favorite('Refunds', 'query', undefined, 'Prod'),
  favorite('Shop notes', 'markdown')
];

function renderSection(searchTerm = '', onContextMenu = vi.fn()) {
  render(
    <FavoriteQueriesSection
      favoriteQueries={FAVORITES}
      treeNodes={FAVORITES.map((f, index) => node(f.id, index))}
      connections={[CONNECTION]}
      searchTerm={searchTerm}
      onOpenQuery={vi.fn(() => Promise.resolve())}
      onEdit={vi.fn()}
      onRemove={vi.fn(() => Promise.resolve())}
      onContextMenu={onContextMenu}
    />
  );
  return onContextMenu;
}

describe('the sidebar Favorites section', () => {
  it('shows a query with no connection as "No connection", with the one it lost', () => {
    renderSection();
    expect(screen.getByText('Listed query')).toBeTruthy();
    expect(screen.getByText('Shop notes')).toBeTruthy();
    expect(screen.getByTestId('favorite-no-connection-Query with no connection')).toHaveTextContent(
      /^No connection$/
    );
    expect(screen.getByTestId('favorite-no-connection-Refunds')).toHaveTextContent(
      'No connection (was Prod)'
    );
    expect(screen.queryByTestId('favorite-no-connection-Listed query')).toBeNull();
    expect(screen.queryByTestId('favorite-no-connection-Shop notes')).toBeNull();
    const header = screen.getByTitle('Favorites').closest('button') as HTMLElement;
    expect(header.textContent).toBe('Favorites4');
  });

  it('finds a query with no connection by the connection it lost', () => {
    renderSection('prod');
    // The name does not hold the term: only the lost connection's name matches.
    expect(screen.getByTitle('Refunds')).toBeTruthy();
    expect(screen.queryByTitle('Listed query')).toBeNull();
  });

  it('opens the row menu with the favorite', () => {
    const onContextMenu = renderSection();
    fireEvent.contextMenu(screen.getByText('Refunds'));
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(onContextMenu.mock.calls[0]![1]).toMatchObject({ id: 'Refunds' });
  });
});
