import {
  addKeys,
  GROUP_DEPTH,
  newGroupRoot,
  type RedisGroupNode,
  sortedGroups
} from '@renderer/features/redis/browser/redisBrowser.groups';
import { groupedItems, moveCursor } from '@renderer/features/redis/browser/redisBrowser.rows';
import { describe, expect, it } from 'vitest';

/**
 * The grouped key list: groups by the separator's bytes, each with its loaded count; odd
 * segments; the depth bound; a large list built as keys arrive; the rows and the cursor of the
 * grouped mode.
 */

const COLON = ':'.charCodeAt(0);
const b64 = (text: string) => btoa(text);
const LINE = { kind: 'note' as const, text: '3 keys loaded.', actions: [] };

const tree = (...keys: string[]) => {
  const root = newGroupRoot();
  addKeys(root, keys.map(b64), COLON);
  return root;
};
const shape = (node: RedisGroupNode): unknown => ({
  groups: Object.fromEntries(
    sortedGroups(node).map((group) => [`${group.label} (${group.count})`, shape(group)])
  ),
  keys: node.keys.map((key) => key.label)
});

describe('addKeys', () => {
  it('groups keys under their prefixes with loaded counts; a key with no separator stays at the root', () => {
    const root = tree('user:1', 'user:2', 'user:1:orders', 'session:42', 'config');
    expect(root.count).toBe(5);
    expect(shape(root)).toEqual({
      groups: {
        'session (1)': { groups: {}, keys: ['42'] },
        'user (3)': { groups: { '1 (1)': { groups: {}, keys: ['orders'] } }, keys: ['1', '2'] }
      },
      keys: ['config']
    });
  });

  it('names an empty segment (empty) and shows a key that ends with the separator whole', () => {
    expect(shape(tree('a::b', ':x', 'a:'))).toEqual({
      groups: {
        '(empty) (1)': { groups: {}, keys: ['x'] },
        'a (1)': { groups: { '(empty) (1)': { groups: {}, keys: ['b'] } }, keys: [] }
      },
      // A key that ends with the separator makes no group with nothing under it.
      keys: ['a:']
    });
    // The empty key reads as the list mode reads it.
    expect(shape(tree(''))).toEqual({ groups: {}, keys: ['(empty key)'] });
  });

  it('keys two prefixes by their bytes, so text that looks alike stays apart', () => {
    const root = newGroupRoot();
    // `\xff:` and the text `\xff:` (a backslash and three characters) are two prefixes.
    addKeys(root, [btoa(String.fromCharCode(0xff, 0x3a, 0x61)), b64('\\xff:b')], COLON);
    const groups = sortedGroups(root);
    expect(groups.length).toBe(2);
    expect(new Set(groups.map((group) => group.id)).size).toBe(2);
  });

  it('stops at 8 levels, and the rest stays in the leaf label', () => {
    const deep = Array.from({ length: 12 }, (_, i) => `s${i}`).join(':');
    let node = tree(deep);
    for (let level = 0; level < GROUP_DEPTH; level++) {
      const [next] = sortedGroups(node);
      if (!next) throw new Error(`level ${level}`);
      node = next;
    }
    expect(node.groups.size).toBe(0);
    expect(node.keys.map((key) => key.label)).toEqual(['s8:s9:s10:s11']);
  });

  it('builds 50,000 keys under ten prefixes as they arrive, with the counts and a short flat list', () => {
    const root = newGroupRoot();
    for (let batch = 0; batch < 50; batch++) {
      const keys = Array.from({ length: 1000 }, (_, i) =>
        b64(`p${(batch * 1000 + i) % 10}:${batch * 1000 + i}`)
      );
      addKeys(root, keys, COLON);
    }
    expect(root.count).toBe(50_000);
    expect(sortedGroups(root).map((group) => group.count)).toEqual(Array(10).fill(5000));
    // Ten closed groups and the status line.
    expect(groupedItems(root, new Set(), LINE).length).toBe(11);
    const first = sortedGroups(root)[0]?.id ?? '';
    expect(groupedItems(root, new Set([first]), LINE).length).toBe(5011);
  });
});

describe('the grouped rows and cursor', () => {
  it('orders groups by their text, not by when their first key came', () => {
    const items = groupedItems(tree('user:1', 'app:1', 'cart:1'), new Set(), LINE);
    expect(items.map((item) => (item.kind === 'group' ? item.label : item.kind))).toEqual([
      'app',
      'cart',
      'user',
      'status'
    ]);
  });

  it('lists groups first by text, an open group under it, then the keys, then the status line', () => {
    const root = tree('user:1', 'user:2', 'app');
    const [user] = sortedGroups(root);
    const closed = groupedItems(root, new Set(), LINE);
    expect(closed.map((item) => item.kind)).toEqual(['group', 'key', 'status']);
    const open = groupedItems(root, new Set([user?.id ?? '']), LINE);
    expect(open.map((item) => (item.kind === 'key' ? item.label : item.kind))).toEqual([
      'group',
      '1',
      '2',
      'app',
      'status'
    ]);
    expect(open[1]).toMatchObject({ depth: 1, parentId: user?.id });
  });

  it('Right goes into an open group and Left to the row group', () => {
    const root = tree('user:1', 'user:2');
    const [user] = sortedGroups(root);
    const items = groupedItems(root, new Set([user?.id ?? '']), LINE);
    const [group, first] = items;
    expect(moveCursor(items, group?.id ?? null, 'ArrowRight')).toBe(first?.id);
    expect(moveCursor(items, first?.id ?? null, 'ArrowLeft')).toBe(group?.id);
    expect(moveCursor(items, group?.id ?? null, 'ArrowLeft')).toBe(group?.id);
  });
});
