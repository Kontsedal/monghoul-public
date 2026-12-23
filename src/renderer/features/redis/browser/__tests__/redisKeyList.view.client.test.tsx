import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import {
  KEY_LIST_ID,
  keyRowId,
  listItems,
  redisKeyText
} from '@renderer/features/redis/browser/redisBrowser.rows';
import { RedisKeyList } from '@renderer/features/redis/browser/redisKeyList.view';
import { statusRowId } from '@renderer/features/sidebar/utils/statusRowIds';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key list's view: the rows as tree items with their place in the set, the inspected key
 * selected, the cursor named only while its row is drawn; the keyboard and the key menu reach the
 * bridge. The virtualizer is a stand-in that draws the first `drawn` rows.
 */

const drawn = vi.hoisted(() => ({ count: 1000 }));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 26,
    getVirtualItems: () =>
      Array.from({ length: Math.min(count, drawn.count) }, (_, index) => ({
        index,
        start: index * 26,
        size: 26
      })),
    scrollToIndex: vi.fn()
  })
}));

const KEYS = ['user:1', 'user:2', 'cart:7'].map((key) => btoa(key));

function bridge(patch: Partial<RedisBrowserBridge> = {}): RedisBrowserBridge {
  const line = { kind: 'note' as const, text: '3 keys loaded.', actions: [] };
  return {
    database: 0,
    connectionId: 'rd1',
    items: listItems(KEYS, line),
    line: { kind: 'note', text: '3 keys loaded.', link: 'more' },
    openGroups: new Set<string>(),
    cursorId: null,
    inspector: null,
    color: undefined,
    textOf: redisKeyText,
    factOf: () => undefined,
    keyActions: {
      pinIds: { peek: () => new Set() } as never,
      isPinned: () => false,
      copyName: vi.fn(),
      copyBase64: vi.fn(),
      togglePin: vi.fn()
    },
    moveCursor: vi.fn(),
    setCursor: vi.fn(),
    toggleGroup: vi.fn(),
    showKeys: vi.fn(),
    refreshFacts: vi.fn(),
    runLine: vi.fn(),
    select: vi.fn(),
    selectKey: vi.fn(),
    selectedKeys: [],
    selectedIds: new Set<string>(),
    selection: { selectAll: vi.fn(), clear: vi.fn() },
    bulk: { deleteSelected: vi.fn(), openTtl: vi.fn(), deletePattern: vi.fn() },
    write: 'allowed',
    keyRequests: { request: vi.fn(), takeForm: vi.fn() },
    ...patch
  } as unknown as RedisBrowserBridge;
}

const rowOf = (base64: string) =>
  screen.getAllByRole('treeitem').find((row) => row.dataset['treeId'] === keyRowId(base64));

describe('the key list view', () => {
  it('numbers each row in its set and marks the selected key selected', () => {
    drawn.count = 1000;
    // A click selects the key it opens, so the inspected key is the selection.
    const c = bridge({
      inspector: { base64: KEYS[1] ?? '', phase: 'done', goTo: false },
      selectedKeys: [KEYS[1] ?? ''],
      selectedIds: new Set([keyRowId(KEYS[1] ?? '')]),
      cursorId: keyRowId(KEYS[0] ?? '')
    });
    render(<RedisKeyList c={c} />);
    const rows = screen.getAllByRole('treeitem');
    expect(rows.map((row) => row.getAttribute('aria-posinset'))).toEqual(['1', '2', '3', '4']);
    expect(rows.every((row) => row.getAttribute('aria-setsize') === '4')).toBe(true);
    expect(rowOf(KEYS[1] ?? '')?.getAttribute('aria-selected')).toBe('true');
    expect(rowOf(KEYS[0] ?? '')?.getAttribute('aria-selected')).toBe('false');
    const tree = screen.getByRole('tree');
    expect(tree.getAttribute('aria-activedescendant')).toBe(rowOf(KEYS[0] ?? '')?.id);
  });

  it('a row is selected by the selection only, not because the inspector shows it', () => {
    drawn.count = 1000;
    // Inspect A, Ctrl-select B, Ctrl-deselect A: B alone is selected while A is on view.
    const one = bridge({
      inspector: { base64: KEYS[0] ?? '', phase: 'done', goTo: false },
      selectedKeys: [KEYS[1] ?? ''],
      selectedIds: new Set([keyRowId(KEYS[1] ?? '')])
    });
    const { unmount } = render(<RedisKeyList c={one} />);
    expect(rowOf(KEYS[0] ?? '')?.getAttribute('aria-selected')).toBe('false');
    expect(rowOf(KEYS[1] ?? '')?.getAttribute('aria-selected')).toBe('true');
    unmount();
    // A cleared selection leaves no row selected, the inspected one included.
    const none = bridge({ inspector: { base64: KEYS[0] ?? '', phase: 'done', goTo: false } });
    render(<RedisKeyList c={none} />);
    expect(rowOf(KEYS[0] ?? '')?.getAttribute('aria-selected')).toBe('false');
  });

  it('names no cursor row that is not drawn', () => {
    drawn.count = 1;
    render(<RedisKeyList c={bridge({ cursorId: keyRowId(KEYS[2] ?? '') })} />);
    expect(screen.getByRole('tree').getAttribute('aria-activedescendant')).toBeNull();
  });

  it('sends the keys to the bridge: arrows, F5, Enter on a key and on the status line', () => {
    drawn.count = 1000;
    const onKey = bridge({ cursorId: keyRowId(KEYS[0] ?? '') });
    const { unmount } = render(<RedisKeyList c={onKey} />);
    const tree = screen.getByRole('tree');
    fireEvent.keyDown(tree, { key: 'ArrowDown' });
    fireEvent.keyDown(tree, { key: 'F5' });
    fireEvent.keyDown(tree, { key: 'Enter' });
    expect(onKey.moveCursor).toHaveBeenCalledWith('ArrowDown', false);
    expect(onKey.refreshFacts).toHaveBeenCalled();
    expect(onKey.select).toHaveBeenCalledWith(keyRowId(KEYS[0] ?? ''));
    unmount();
    const onLine = bridge({ cursorId: statusRowId(KEY_LIST_ID) });
    render(<RedisKeyList c={onLine} />);
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Enter' });
    expect(onLine.runLine).toHaveBeenCalled();
    expect(onLine.select).not.toHaveBeenCalled();
  });

  it("a key's menu copies and pins it; a click selects the row", () => {
    drawn.count = 1000;
    const c = bridge();
    render(<RedisKeyList c={c} />);
    const row = rowOf(KEYS[2] ?? '');
    if (!row) throw new Error('no row');
    fireEvent.click(row);
    expect(c.select).toHaveBeenCalledWith(keyRowId(KEYS[2] ?? ''));
    fireEvent.contextMenu(row);
    expect(c.setCursor).toHaveBeenCalledWith(keyRowId(KEYS[2] ?? ''));
    fireEvent.click(screen.getByText('Copy Name'));
    expect(c.keyActions.copyName).toHaveBeenCalledWith(KEYS[2]);
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByText('Pin'));
    expect(c.keyActions.togglePin).toHaveBeenCalledWith(KEYS[2]);
  });

  it("the menu key and Shift+F10 open the cursor key's menu; a status row has none", () => {
    drawn.count = 1000;
    const c = bridge({ cursorId: keyRowId(KEYS[1] ?? '') });
    const { unmount } = render(<RedisKeyList c={c} />);
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'ContextMenu' });
    fireEvent.click(screen.getByText('Copy Name as Base64'));
    expect(c.keyActions.copyBase64).toHaveBeenCalledWith(KEYS[1]);
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'F10', shiftKey: true });
    expect(screen.getByText('Copy Name')).toBeTruthy();
    unmount();
    render(<RedisKeyList c={bridge({ cursorId: statusRowId(KEY_LIST_ID) })} />);
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'ContextMenu' });
    expect(screen.queryByText('Copy Name')).toBeNull();
  });

  it('the menu holds Set TTL, Rename and Delete, each asked of the key; F2 and Delete too', () => {
    drawn.count = 1000;
    const c = bridge({ cursorId: keyRowId(KEYS[1] ?? '') });
    const { unmount } = render(<RedisKeyList c={c} />);
    const row = rowOf(KEYS[0] ?? '');
    if (!row) throw new Error('no row');
    fireEvent.contextMenu(row);
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual([
      'Copy Name',
      'Copy Name as Base64',
      'Pin',
      'Select All Loaded Keys',
      'Set TTL…',
      'Rename…',
      'Delete…',
      'Delete Keys Matching Pattern…'
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set TTL…' }));
    expect(c.keyRequests.request).toHaveBeenLastCalledWith(KEYS[0], 'ttl');
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    expect(c.keyRequests.request).toHaveBeenLastCalledWith(KEYS[0], 'delete');
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'F2' });
    expect(c.keyRequests.request).toHaveBeenLastCalledWith(KEYS[1], 'rename');
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Delete' });
    expect(c.keyRequests.request).toHaveBeenLastCalledWith(KEYS[1], 'delete');
    unmount();
    // A read-only tab shows the three off, each with its reason; the status row takes no F2.
    const readOnly = bridge({ write: 'read-only', cursorId: statusRowId(KEY_LIST_ID) });
    render(<RedisKeyList c={readOnly} />);
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'F2' });
    expect(readOnly.keyRequests.request).not.toHaveBeenCalled();
    const first = rowOf(KEYS[0] ?? '');
    if (!first) throw new Error('no row');
    fireEvent.contextMenu(first);
    expect(screen.getByRole('menuitem', { name: 'Rename…' }).getAttribute('aria-disabled')).toBe(
      'true'
    );
    expect(screen.getByTestId('menu-reason-delete').textContent).toBe(
      'Delete is off. This connection is read-only.'
    );
  });

  it('Ctrl and Shift clicks, Space, Shift+arrows, Ctrl+A and Escape reach the selection', () => {
    drawn.count = 1000;
    const c = bridge({ cursorId: keyRowId(KEYS[0] ?? '') });
    const { unmount } = render(<RedisKeyList c={c} />);
    const tree = screen.getByRole('tree');
    expect(tree.getAttribute('aria-multiselectable')).toBe('true');
    const second = rowOf(KEYS[1] ?? '');
    const third = rowOf(KEYS[2] ?? '');
    if (!second || !third) throw new Error('no row');
    fireEvent.click(second, { ctrlKey: true });
    expect(c.selectKey).toHaveBeenLastCalledWith(keyRowId(KEYS[1] ?? ''), 'toggle');
    fireEvent.click(third, { metaKey: true });
    expect(c.selectKey).toHaveBeenLastCalledWith(keyRowId(KEYS[2] ?? ''), 'toggle');
    fireEvent.click(third, { shiftKey: true });
    expect(c.selectKey).toHaveBeenLastCalledWith(keyRowId(KEYS[2] ?? ''), 'range');
    // A modifier click never opens the key in the inspector.
    expect(c.select).not.toHaveBeenCalled();
    fireEvent.keyDown(tree, { key: ' ' });
    expect(c.selectKey).toHaveBeenLastCalledWith(keyRowId(KEYS[0] ?? ''), 'toggle');
    fireEvent.keyDown(tree, { key: 'ArrowDown', shiftKey: true });
    expect(c.moveCursor).toHaveBeenLastCalledWith('ArrowDown', true);
    fireEvent.keyDown(tree, { key: 'ArrowRight', shiftKey: true });
    expect(c.moveCursor).toHaveBeenLastCalledWith('ArrowRight', false);
    fireEvent.keyDown(tree, { key: 'a', ctrlKey: true });
    expect(c.selection.selectAll).toHaveBeenCalled();
    // Escape with one key selected keeps its other uses.
    fireEvent.keyDown(tree, { key: 'Escape' });
    expect(c.selection.clear).not.toHaveBeenCalled();
    unmount();
    const two = [KEYS[0] ?? '', KEYS[2] ?? ''];
    const selected = bridge({
      selectedKeys: two,
      selectedIds: new Set(two.map(keyRowId)),
      inspector: { base64: KEYS[1] ?? '', phase: 'done', goTo: false }
    });
    render(<RedisKeyList c={selected} />);
    // Two or more selected: each row says whether it is one of them, the inspected key too.
    expect(rowOf(KEYS[0] ?? '')?.getAttribute('aria-selected')).toBe('true');
    expect(rowOf(KEYS[1] ?? '')?.getAttribute('aria-selected')).toBe('false');
    expect(rowOf(KEYS[2] ?? '')?.className).toContain('bg-selection');
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Escape' });
    expect(selected.selection.clear).toHaveBeenCalled();
  });

  it('a key of a selection takes the bulk rows; Delete asks the bulk delete; a key outside it selects alone', () => {
    drawn.count = 1000;
    const two = [KEYS[0] ?? '', KEYS[2] ?? ''];
    const c = bridge({
      cursorId: keyRowId(KEYS[0] ?? ''),
      selectedKeys: two,
      selectedIds: new Set(two.map(keyRowId))
    });
    render(<RedisKeyList c={c} />);
    const first = rowOf(KEYS[0] ?? '');
    if (!first) throw new Error('no row');
    fireEvent.contextMenu(first);
    expect(c.selectKey).not.toHaveBeenCalled();
    expect(screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual([
      'Copy Name',
      'Copy Name as Base64',
      'Pin',
      'Select All Loaded Keys',
      'Set TTL on 2 Keys…',
      'Rename…',
      'Delete 2 Keys…',
      'Delete Keys Matching Pattern…'
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete 2 Keys…' }));
    expect(c.bulk.deleteSelected).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(first);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set TTL on 2 Keys…' }));
    expect(c.bulk.openTtl).toHaveBeenCalled();
    fireEvent.contextMenu(first);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete Keys Matching Pattern…' }));
    expect(c.bulk.deletePattern).toHaveBeenCalled();
    fireEvent.contextMenu(first);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Select All Loaded Keys' }));
    expect(c.selection.selectAll).toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Delete' });
    expect(c.bulk.deleteSelected).toHaveBeenCalledTimes(2);
    expect(c.keyRequests.request).not.toHaveBeenCalled();
    const second = rowOf(KEYS[1] ?? '');
    if (!second) throw new Error('no row');
    fireEvent.contextMenu(second);
    expect(c.selectKey).toHaveBeenCalledWith(keyRowId(KEYS[1] ?? ''), 'only');
  });

  it('onOpenKey runs after a plain click or Enter on a key, and after nothing else', () => {
    drawn.count = 1000;
    const onOpenKey = vi.fn();
    const c = bridge({ cursorId: keyRowId(KEYS[0] ?? '') });
    const { unmount } = render(<RedisKeyList c={c} onOpenKey={onOpenKey} />);
    const first = rowOf(KEYS[0] ?? '');
    if (!first) throw new Error('no row');
    fireEvent.click(first);
    expect(c.select).toHaveBeenCalledWith(keyRowId(KEYS[0] ?? ''));
    expect(onOpenKey).toHaveBeenCalledTimes(1);
    // A modifier click selects with no open.
    fireEvent.click(first, { ctrlKey: true });
    fireEvent.click(first, { shiftKey: true });
    expect(onOpenKey).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Enter' });
    expect(onOpenKey).toHaveBeenCalledTimes(2);
    unmount();
    // A group and the status row open no key.
    const group = {
      kind: 'group' as const,
      id: 'g:user',
      depth: 0,
      label: 'user',
      prefix: 'user:',
      count: 2,
      open: false
    };
    const status = listItems([], { kind: 'note', text: '', actions: [] });
    const onGroup = bridge({ items: [group, ...status], cursorId: group.id });
    const other = vi.fn();
    render(<RedisKeyList c={onGroup} onOpenKey={other} />);
    const groupRow = screen
      .getAllByRole('treeitem')
      .find((row) => row.dataset['treeId'] === group.id);
    if (!groupRow) throw new Error('no group row');
    fireEvent.click(groupRow);
    expect(onGroup.select).toHaveBeenCalledWith(group.id);
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Enter' });
    expect(other).not.toHaveBeenCalled();
  });
});
