import type { SidebarTreeNode } from '@renderer/components/dndShared';
import { FavoriteQueriesSection } from '@renderer/features/sidebar/components/favoriteQueriesSection';
import { PinnedCollectionsSection } from '@renderer/features/sidebar/components/pinnedCollectionsSection';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * Colour in the sidebar's lists says which connection a row belongs to, and nothing else. The
 * icon's shape says the kind. With no connection colour the icon is `--color-foreground-tertiary`,
 * as in the tab strip: a status colour or primary there read like a connection that picked it.
 */

const TERTIARY = 'var(--color-foreground-tertiary)';
const PLAIN = { id: 'c1', name: 'Local' };
const COLOURED = { id: 'c1', name: 'Local', color: '#22c55e' };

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

/** The row's leading glyph: the first icon inside its open button. */
const iconStyle = (label: string): string =>
  screen.getByText(label).closest('button')?.querySelector('svg')?.getAttribute('style') ?? '';

const favorites = (connections: { id: string; name: string; color?: string }[]) =>
  render(
    <FavoriteQueriesSection
      favoriteQueries={[
        {
          id: 'f1',
          type: 'query' as const,
          name: 'Active orders',
          connectionId: 'c1',
          code: 'db.orders.find({})',
          createdAt: '2026-08-22T00:00:00.000Z'
        },
        {
          id: 'f2',
          name: 'Notes',
          type: 'markdown',
          code: '# Notes',
          createdAt: '2026-08-22T00:00:00.000Z'
        }
      ]}
      treeNodes={[
        node('favorites', 'favorite_query', 'f1'),
        node('favorites', 'favorite_query', 'f2')
      ]}
      connections={connections}
      searchTerm=""
      onOpenQuery={() => Promise.resolve()}
      onEdit={() => {}}
      onRemove={() => Promise.resolve()}
    />
  );

const pinned = (connections: { id: string; name: string; color?: string }[]) =>
  render(
    <PinnedCollectionsSection
      pinnedCollections={[
        { id: 'p1', connectionId: 'c1', dbName: 'shop', collectionName: 'orders' }
      ]}
      treeNodes={[node('pinned', 'pinned_collection', 'p1')]}
      connections={connections}
      searchTerm=""
      onOpenCollection={() => Promise.resolve()}
      onUnpin={() => Promise.resolve()}
    />
  );

describe('the sidebar lists colour an icon by its connection only', () => {
  it('a favourite takes its connection colour, else the neutral, and a markdown one the neutral', () => {
    const first = favorites([COLOURED]);
    expect(iconStyle('Active orders')).toContain('#22c55e');
    expect(iconStyle('Notes')).toContain(TERTIARY);
    first.unmount();

    favorites([PLAIN]);
    expect(iconStyle('Active orders')).toContain(TERTIARY);
  });

  it('a pinned collection takes its connection colour, else the neutral', () => {
    const first = pinned([COLOURED]);
    expect(iconStyle('orders')).toContain('#22c55e');
    first.unmount();

    pinned([PLAIN]);
    expect(iconStyle('orders')).toContain(TERTIARY);
  });
});
