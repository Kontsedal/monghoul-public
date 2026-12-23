import {
  dimLength,
  itemPositions,
  KEY_LIST_ID,
  keyRowId,
  listItems,
  moveCursor,
  type RedisListItem,
  redisKeyText,
  sidebarRowOf
} from '@renderer/features/redis/browser/redisBrowser.rows';
import { statusRowId } from '@renderer/features/sidebar/utils/statusRowIds';
import { describe, expect, it } from 'vitest';

/**
 * The key browser's rows: a key's text and its binary mark, the flat items of the list mode, the
 * row data the tree's row component draws, and the keyboard cursor.
 */

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
const LINE = { kind: 'note' as const, text: 'Scan to list the keys.', actions: [] };

describe('redisKeyText', () => {
  it('shows UTF-8 as text, another byte as \\xNN, and marks the key binary', () => {
    expect(redisKeyText(btoa('session:42'))).toEqual({
      label: 'session:42',
      title: 'session:42',
      binary: false
    });
    expect(redisKeyText(b64([0x63, 0x3a, 0xff, 0xfe]))).toEqual({
      label: 'c:\\xff\\xfe',
      title: 'c:\\xff\\xfe',
      binary: true
    });
    expect(redisKeyText('')).toEqual({
      label: '(empty key)',
      title: 'The empty key',
      binary: false
    });
  });

  it('cuts the label at 256 tokens and the title at 4,096, each with an ellipsis', () => {
    const long = redisKeyText(btoa('a'.repeat(5000)));
    expect(long.label).toBe(`${'a'.repeat(256)}…`);
    expect(long.title).toBe(`${'a'.repeat(4096)}…`);
    // A key past the bytes the label reads is cut too.
    expect(redisKeyText(btoa('b'.repeat(20_000))).title.endsWith('…')).toBe(true);
  });
});

describe('listItems and sidebarRowOf', () => {
  it('lists the keys in scan order, then the status line', () => {
    const items = listItems([btoa('b'), btoa('a')], LINE);
    expect(items.map((item) => item.id)).toEqual([
      keyRowId(btoa('b')),
      keyRowId(btoa('a')),
      statusRowId(KEY_LIST_ID)
    ]);
  });

  it("draws a key as the tree's row, and the status line as its status row", () => {
    const [key, status] = listItems([btoa('user:1')], LINE);
    if (!key || !status) throw new Error('two items');
    // The connection colour is not used for a key, and the name's prefix draws dim.
    expect(sidebarRowOf(key, redisKeyText, '#ef4444', undefined, ':')).toEqual({
      id: keyRowId(btoa('user:1')),
      label: { kind: 'name', text: 'user:1', term: '', spoken: 'key', dim: 5 },
      title: 'user:1',
      icon: { kind: 'keyType' },
      stickyLevel: null
    });
    // With no separator the name has no dim part.
    expect(sidebarRowOf(key, redisKeyText).label).toEqual({
      kind: 'name',
      text: 'user:1',
      term: '',
      spoken: 'key'
    });
    expect(sidebarRowOf(status, redisKeyText)).toMatchObject({
      id: statusRowId(KEY_LIST_ID),
      label: { kind: 'status', line: LINE }
    });
  });
});

describe('dimLength', () => {
  it('is 0 when the text has no separator', () => {
    expect(dimLength('user1', ':')).toBe(0);
  });

  it('is 0 when the text ends with the separator', () => {
    expect(dimLength('user:', ':')).toBe(0);
  });

  it('counts a separator of several characters', () => {
    expect(dimLength('user::1', '::')).toBe(6);
    expect(dimLength('user::', '::')).toBe(0);
  });

  it('ends at the last separator when there are several', () => {
    expect(dimLength('a:b:c', ':')).toBe(4);
  });
});

describe('itemPositions', () => {
  it('numbers each row among its siblings: a group with its keys, the top level with the line', () => {
    const items = [
      { kind: 'group', id: 'g1', depth: 0 },
      { kind: 'key', id: 'k1', depth: 1 },
      { kind: 'key', id: 'k2', depth: 1 },
      { kind: 'group', id: 'g2', depth: 0 },
      { kind: 'key', id: 'k3', depth: 1 },
      { kind: 'key', id: 'k4', depth: 0 },
      { kind: 'status', id: 's' }
    ] as unknown as RedisListItem[];
    expect(Object.fromEntries(itemPositions(items))).toEqual({
      g1: { pos: 1, size: 4 },
      k1: { pos: 1, size: 2 },
      k2: { pos: 2, size: 2 },
      g2: { pos: 2, size: 4 },
      k3: { pos: 1, size: 1 },
      k4: { pos: 3, size: 4 },
      s: { pos: 4, size: 4 }
    });
  });
});

describe('moveCursor', () => {
  const items = listItems([btoa('a'), btoa('b')], LINE);
  const ids = items.map((item) => item.id);

  it('moves by one and to the ends, and stays at an end', () => {
    expect(moveCursor(items, null, 'ArrowDown')).toBe(ids[0]);
    expect(moveCursor(items, null, 'ArrowUp')).toBe(ids[0]);
    expect(moveCursor(items, ids[0] ?? null, 'ArrowDown')).toBe(ids[1]);
    expect(moveCursor(items, ids[2] ?? null, 'ArrowDown')).toBe(ids[2]);
    expect(moveCursor(items, ids[1] ?? null, 'ArrowUp')).toBe(ids[0]);
    expect(moveCursor(items, ids[0] ?? null, 'ArrowUp')).toBe(ids[0]);
    expect(moveCursor(items, ids[1] ?? null, 'End')).toBe(ids[2]);
    expect(moveCursor(items, ids[2] ?? null, 'Home')).toBe(ids[0]);
    expect(moveCursor([], null, 'ArrowDown')).toBeNull();
  });
});
