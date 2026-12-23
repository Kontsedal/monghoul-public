import { useSortableSection } from '@renderer/features/sidebar/hooks/useSortableSection';
import type { SidebarTreeNode } from '@shared/types';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  lastDropZoneRef: { current: 'before' as string | null },
  resetDragState: vi.fn(),
  handleTreeDragEnd: vi.fn(),
  activeDragId: null as string | null
}));

vi.mock('@renderer/components/dndShared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/components/dndShared')>();
  return {
    ...actual,
    handleTreeDragEnd: mocks.handleTreeDragEnd,
    useTreeDnd: () => ({
      dropTargetFolderId: null,
      dropTargetItemId: null,
      dropLine: null,
      activeDragId: mocks.activeDragId,
      lastDropZoneRef: mocks.lastDropZoneRef,
      handleDragStart: vi.fn(),
      handleDragOver: vi.fn(),
      handleDragCancel: vi.fn(),
      resetDragState: mocks.resetDragState
    })
  };
});

const node = (over: Partial<SidebarTreeNode> & { id: string }): SidebarTreeNode => ({
  section: 'favorites',
  nodeType: 'favorite_query',
  parentId: null,
  sortOrder: 0,
  name: null,
  isCollapsed: false,
  itemId: null,
  createdAt: '2026-01-01',
  ...over
});

interface Item {
  id: string;
  name: string;
}

const items: Item[] = [
  { id: 'q1', name: 'Recent orders' },
  { id: 'q2', name: 'Top customers' },
  { id: 'q3', name: 'Stale carts' }
];

/** folder-1 holds q2; q1 and q3 sit at the root. */
const treeNodes: SidebarTreeNode[] = [
  node({ id: 'n1', itemId: 'q1', sortOrder: 0 }),
  node({ id: 'f1', nodeType: 'folder', name: 'Reports', sortOrder: 1 }),
  node({ id: 'n2', itemId: 'q2', parentId: 'f1', sortOrder: 0 }),
  node({ id: 'n3', itemId: 'q3', sortOrder: 2 })
];

const filterFn = (item: Item, search: string) => item.name.toLowerCase().includes(search);

const setup = (over: Partial<Parameters<typeof useSortableSection<Item>>[0]> = {}) =>
  renderHook(() =>
    useSortableSection<Item>({
      items,
      treeNodes,
      searchTerm: '',
      filterFn,
      onMoveNode: vi.fn(),
      ...over
    })
  );

describe('useSortableSection', () => {
  beforeEach(() => {
    mocks.handleTreeDragEnd.mockClear();
    mocks.resetDragState.mockClear();
    mocks.activeDragId = null;
    mocks.lastDropZoneRef.current = 'before';
  });

  it('passes everything through when there is no search', () => {
    const { result } = setup();

    expect(result.current.normalizedSearch).toBe('');
    expect(result.current.filteredItems).toEqual(items);
    expect(result.current.visibleNodes).toEqual(treeNodes);
    expect(result.current.isSearchEmpty).toBe(false);
  });

  it('normalises the search term before matching', () => {
    const { result } = setup({ searchTerm: '  TOP  ' });

    expect(result.current.normalizedSearch).toBe('top');
    expect(result.current.filteredItems.map((i) => i.id)).toEqual(['q2']);
  });

  it('flattens the tree while searching, dropping folders', () => {
    const { result } = setup({ searchTerm: 'top' });

    // Only the node for the matching item survives — folders are not results.
    expect(result.current.visibleNodes.map((n) => n.id)).toEqual(['n2']);
    expect(result.current.visibleNodes.every((n) => n.nodeType !== 'folder')).toBe(true);
  });

  it('reports an empty section apart from an empty search', () => {
    const { result: populated } = setup();
    expect(populated.current.isEmpty).toBe(false);
    expect(populated.current.isSearchEmpty).toBe(false);

    const { result: noMatch } = setup({ searchTerm: 'zzz' });
    expect(noMatch.current.isEmpty).toBe(false);
    expect(noMatch.current.isSearchEmpty).toBe(true);

    const { result: empty } = setup({ items: [], treeNodes: [] });
    expect(empty.current.isEmpty).toBe(true);
    expect(empty.current.isSearchEmpty).toBe(false);
  });

  it('disables dragging while searching, and when reordering is not offered', () => {
    expect(setup().result.current.isDragEnabled).toBe(true);
    expect(setup({ searchTerm: 'top' }).result.current.isDragEnabled).toBe(false);
    expect(setup({ onMoveNode: undefined }).result.current.isDragEnabled).toBe(false);
  });

  it('builds sortable ids in visual order, descending into open folders', () => {
    const { result } = setup();
    expect(result.current.sortableIds).toEqual(['n1', 'f1', 'n2', 'n3']);
  });

  it('leaves a collapsed folder’s children out of the sortable set', () => {
    const collapsed = treeNodes.map((n) => (n.id === 'f1' ? { ...n, isCollapsed: true } : n));
    const { result } = setup({ treeNodes: collapsed });

    expect(result.current.sortableIds).toEqual(['n1', 'f1', 'n3']);
  });

  it('lists only the matching leaves as sortable while searching', () => {
    const { result } = setup({ searchTerm: 'top' });
    expect(result.current.sortableIds).toEqual(['n2']);
  });

  it('measures nesting depth from the root', () => {
    const { result } = setup();

    expect(result.current.getDepth(treeNodes[0]!)).toBe(0);
    expect(result.current.getDepth(treeNodes[1]!)).toBe(0);
    expect(result.current.getDepth(treeNodes[2]!)).toBe(1);
  });

  it('stops measuring depth at a parent that is not in the tree', () => {
    const orphan = node({ id: 'x', parentId: 'missing' });
    const { result } = setup({ treeNodes: [...treeNodes, orphan] });

    expect(result.current.getDepth(orphan)).toBe(1);
  });

  /**
   * `getDepth` runs during render, so a walk that never terminates freezes the window instead of
   * giving a wrong indent. The server refuses to write a cycle (`sidecar/sidebar/treeCycles.ts`), but
   * data written before that guard may still hold one.
   */
  it('stops measuring depth instead of spinning when the parents form a cycle', () => {
    const a = node({ id: 'cyc-a', parentId: 'cyc-b', nodeType: 'folder' });
    const b = node({ id: 'cyc-b', parentId: 'cyc-a', nodeType: 'folder' });
    const { result } = setup({ treeNodes: [...treeNodes, a, b] });

    expect(result.current.getDepth(a)).toBeGreaterThanOrEqual(0);
    expect(result.current.getDepth(b)).toBeGreaterThanOrEqual(0);
  });

  it('stops on a node that is its own parent', () => {
    const self = node({ id: 'self', parentId: 'self', nodeType: 'folder' });
    const { result } = setup({ treeNodes: [...treeNodes, self] });

    expect(result.current.getDepth(self)).toBe(1);
  });

  it('knows whether the item being dragged came out of a folder', () => {
    mocks.activeDragId = 'n2';
    expect(setup().result.current.isActiveDragInFolder).toBe(true);

    mocks.activeDragId = 'n1';
    expect(setup().result.current.isActiveDragInFolder).toBe(false);

    mocks.activeDragId = null;
    expect(setup().result.current.isActiveDragInFolder).toBe(false);
  });

  it('clears drag state and commits the move with the zone it ended on', () => {
    const onMoveNode = vi.fn();
    mocks.lastDropZoneRef.current = 'after';
    const { result } = setup({ onMoveNode });

    const event = { active: { id: 'n1' }, over: { id: 'n3' } } as never;
    result.current.handleDragEnd(event);

    expect(mocks.resetDragState).toHaveBeenCalled();
    expect(mocks.handleTreeDragEnd).toHaveBeenCalledWith(event, treeNodes, onMoveNode, 'after');
  });

  it('still resets drag state when there is nowhere to report the move', () => {
    const { result } = setup({ onMoveNode: undefined });

    result.current.handleDragEnd({ active: { id: 'n1' }, over: { id: 'n3' } } as never);

    expect(mocks.resetDragState).toHaveBeenCalled();
    expect(mocks.handleTreeDragEnd).not.toHaveBeenCalled();
  });
});
