import { describe, expect, it } from 'bun:test';
import type { SidebarTreeNode } from '@shared/tree/sidebarTypes';
import { sectionItemIds } from '@sidecar/sidebar/sidebarItems';
import {
  parsePlaceholder,
  placeholderId,
  projectSection
} from '@sidecar/sidebar/sidebarProjection';

/** What a sidebar read shows. */

const node = (
  id: string,
  itemId: string | null,
  sortOrder: number,
  parentId: string | null = null
): SidebarTreeNode => ({
  id,
  section: 'favorites',
  nodeType: itemId ? 'favorite_query' : 'folder',
  parentId,
  sortOrder,
  name: itemId ? null : 'Folder',
  isCollapsed: false,
  itemId,
  createdAt: '2026-10-09T00:00:00.000Z'
});

describe('projectSection', () => {
  it('leaves out an orphan and a second node of one item, keeping the first by order', () => {
    const shown = projectSection(
      'favorites',
      [node('n1', 'a', 0), node('n2', 'gone', 1), node('n3', 'a', 2), node('f', null, 3)],
      ['a']
    );
    expect(shown.map((n) => n.id)).toEqual(['n1', 'f']);
  });

  it('adds a placeholder for each item with no node, after the root, in the items order', () => {
    const shown = projectSection(
      'favorites',
      [node('n1', 'a', 4), node('child', 'b', 9, 'f'), node('f', null, 1)],
      ['c', 'a', 'd', 'b']
    );
    expect(shown.map((n) => [n.id, n.sortOrder, n.parentId])).toEqual([
      ['n1', 4, null],
      ['child', 9, 'f'],
      ['f', 1, null],
      // After the highest root order (4); a child's order (9) is not the root's.
      [placeholderId('favorites', 'c'), 5, null],
      [placeholderId('favorites', 'd'), 6, null]
    ]);
    expect(shown.at(-1)).toMatchObject({ nodeType: 'favorite_query', itemId: 'd', name: null });
  });

  it("a PostgreSQL pin's placeholder is a pinned_resource node", () => {
    expect(projectSection('pinned', [], ['p', 'pp:abc']).map((n) => n.nodeType)).toEqual([
      'pinned_collection',
      'pinned_resource'
    ]);
  });

  it('an item listed twice gets one placeholder', () => {
    expect(projectSection('pinned', [], ['p', 'p']).map((n) => n.id)).toEqual([
      placeholderId('pinned', 'p')
    ]);
  });
});

describe('placeholder IDs', () => {
  it('round-trip, an item ID with colons included, and a stored ID is not one', () => {
    expect(parsePlaceholder(placeholderId('connections', 'c:1:x'))).toEqual({
      section: 'connections',
      itemId: 'c:1:x'
    });
    expect(parsePlaceholder('3f2c-uuid')).toBeUndefined();
    expect(parsePlaceholder('item:other:x')).toBeUndefined();
  });
});

describe('sectionItemIds', () => {
  it('reads each section from its own source, every row of the connections', async () => {
    const sources = {
      connectionService: { allIds: async () => ['c1', 'kv1'] },
      favoriteQueriesModel: { getAll: async () => [{ id: 'f1' }] },
      pinnedCollectionsModel: { getAll: async () => [{ id: 'p1' }, { id: 'p2' }] }
    };
    expect(await sectionItemIds(sources, 'connections')).toEqual(['c1', 'kv1']);
    expect(await sectionItemIds(sources, 'favorites')).toEqual(['f1']);
    expect(await sectionItemIds(sources, 'pinned')).toEqual(['p1', 'p2']);
  });
});
