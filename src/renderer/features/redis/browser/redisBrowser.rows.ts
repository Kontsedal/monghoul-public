/**
 * The key browser's rows, as data. The list is
 * flat items that the view's virtualizer counts; for the rows in view only, `sidebarRowOf` gives
 * the sidebar's `SidebarRow`, which the tree's own row component draws. So the key list looks and
 * reads as the connection tree does, and a large list costs one small record a key.
 *
 * A key's identity is its bytes as base64: its row ID is `k:` and the base64. Its label is
 * `redisBytesTokens` text: UTF-8 where it is valid, `\xNN` for every other byte, cut at 256 tokens
 * with the title holding up to 4,096.
 */

import {
  type SidebarRow,
  type StatusLine,
  statusRow
} from '@renderer/features/sidebar/rows/sidebar.rows';
import { redisBytesTokens } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import { rowFacts } from '../redisKeyLook';
import type { RedisFactEntry } from './redisBrowser.facts';
import { type RedisGroupNode, sortedGroups } from './redisBrowser.groups';

/** The most tokens a key's label shows, and its title holds. */
const LABEL_TOKENS = 256;
const TITLE_TOKENS = 4_096;
/** The bytes read for a label: four bytes a token at most, so the title's tokens fit. */
const LABEL_BYTES = TITLE_TOKENS * 4;

/** What a key shows, computed once a key. */
export interface RedisKeyText {
  label: string;
  title: string;
  /** The key holds a byte that is not text: it draws in the binary colour. */
  binary: boolean;
}

/** The label, the title and the binary mark of a key. */
export function redisKeyText(base64: string): RedisKeyText {
  const bytes = bytesOfBase64(base64);
  const cut = bytes.length > LABEL_BYTES;
  const tokens = redisBytesTokens(cut ? bytes.subarray(0, LABEL_BYTES) : bytes);
  const join = (limit: number) =>
    tokens.length > limit || cut ? `${tokens.slice(0, limit).join('')}…` : tokens.join('');
  return {
    label: bytes.length === 0 ? '(empty key)' : join(LABEL_TOKENS),
    title: bytes.length === 0 ? 'The empty key' : join(TITLE_TOKENS),
    binary: tokens.some((token) => /^\\x[0-9a-f]{2}$/.test(token))
  };
}

export interface RedisKeyItem {
  kind: 'key';
  id: string;
  base64: string;
  /** The row's level: 0 in the list mode, the group depth in the grouped mode. */
  depth: number;
  /** The text after the group's prefix, in the grouped mode; else the key's own label. */
  label?: string;
  parentId?: string;
}

/** A group of the grouped mode: its prefix, its loaded keys and whether it is open. */
export interface RedisGroupItem {
  kind: 'group';
  id: string;
  depth: number;
  label: string;
  prefix: string;
  count: number;
  open: boolean;
  parentId?: string;
}

export interface RedisStatusItem {
  kind: 'status';
  id: string;
  line: StatusLine;
}

export type RedisListItem = RedisKeyItem | RedisGroupItem | RedisStatusItem;

/** The list's ID, which its status row names as its parent. */
export const KEY_LIST_ID = 'redis-keys';

export const keyRowId = (base64: string) => `k:${base64}`;

/**
 * Each item's place among its siblings, for `aria-posinset` and `aria-setsize`: the
 * items under one group, or the top level with the status line.
 */
export function itemPositions(
  items: readonly RedisListItem[]
): Map<string, { pos: number; size: number }> {
  const positions = new Map<string, { pos: number; size: number }>();
  /** The sibling IDs at each depth of the path the walk is on. */
  const open: string[][] = [];
  const close = (depth: number) => {
    while (open.length > depth) {
      const siblings = open.pop() ?? [];
      siblings.forEach((id, i) => {
        positions.set(id, { pos: i + 1, size: siblings.length });
      });
    }
  };
  for (const item of items) {
    const depth = item.kind === 'status' ? 0 : item.depth;
    close(depth + 1);
    while (open.length < depth + 1) open.push([]);
    open[depth]?.push(item.id);
  }
  close(0);
  return positions;
}

/** The flat items of the list mode: the keys in scan order, then the status line. */
export function listItems(keys: readonly string[], line: StatusLine): RedisListItem[] {
  const items: RedisListItem[] = keys.map((base64) => ({
    kind: 'key',
    id: keyRowId(base64),
    base64,
    depth: 0
  }));
  const status = statusRow(KEY_LIST_ID, line);
  items.push({ kind: 'status', id: status.id, line });
  return items;
}

/**
 * The flat items of the grouped mode: each node's groups by their text, an open
 * group's rows under it, then the node's keys in scan order; the status line last.
 */
export function groupedItems(
  root: RedisGroupNode,
  open: ReadonlySet<string>,
  line: StatusLine
): RedisListItem[] {
  const items: RedisListItem[] = [];
  const walk = (node: RedisGroupNode, depth: number, parentId?: string) => {
    for (const group of sortedGroups(node)) {
      const isOpen = open.has(group.id);
      items.push({
        kind: 'group',
        id: group.id,
        depth,
        label: group.label,
        prefix: group.prefix,
        count: group.count,
        open: isOpen,
        ...(parentId ? { parentId } : {})
      });
      if (isOpen) walk(group, depth + 1, group.id);
    }
    for (const key of node.keys) {
      items.push({
        kind: 'key',
        id: keyRowId(key.base64),
        base64: key.base64,
        depth,
        label: key.label,
        ...(parentId ? { parentId } : {})
      });
    }
  };
  walk(root, 0);
  const status = statusRow(KEY_LIST_ID, line);
  items.push({ kind: 'status', id: status.id, line });
  return items;
}

/**
 * The length of a name's prefix: the text up to its last separator, with the separator. A name
 * that ends with the separator, or has none, has no prefix.
 */
export function dimLength(text: string, separator: string): number {
  const at = text.lastIndexOf(separator);
  if (at < 0 || at + separator.length >= text.length) return 0;
  return at + separator.length;
}

/** The row the tree's row component draws for an item in view. */
export function sidebarRowOf(
  item: RedisListItem,
  textOf: (base64: string) => RedisKeyText,
  color?: string,
  /** The key's facts, once read; a key never read shows none. */
  factOf?: (base64: string) => RedisFactEntry | undefined,
  /** The separator whose last place ends a key's dim prefix; none or empty dims nothing. */
  separator?: string
): SidebarRow {
  if (item.kind === 'status') return statusRow(KEY_LIST_ID, item.line);
  if (item.kind === 'group') {
    // A group has no menu and no action: it shows its loaded keys only.
    return {
      id: item.id,
      label: { kind: 'name', text: item.label, term: '', spoken: 'group' },
      title: `${item.count.toLocaleString('en-US')} loaded ${item.count === 1 ? 'key' : 'keys'} under ${item.prefix}`,
      icon: { kind: 'catalog', catalog: 'group', ...(color ? { color } : {}) },
      expandable: true,
      suffix: { count: item.count },
      stickyLevel: null
    };
  }
  const text = textOf(item.base64);
  const entry = factOf?.(item.base64);
  // The type is the row's first column, and the facts at its end keep the TTL or the note.
  const { type, token, ...facts } = entry ? rowFacts(entry) : { title: '' };
  const shown = item.label ?? text.label;
  // A group's row shows the text after its prefix already, so only a whole name has a dim part.
  const dim = item.label === undefined && separator ? dimLength(shown, separator) : 0;
  return {
    id: item.id,
    label: {
      kind: 'name',
      text: shown,
      term: '',
      // The type is read with the name, because the badge comes before it on the row.
      spoken: type ? `${type} key` : 'key',
      ...(text.binary ? { binary: true } : {}),
      ...(dim > 0 ? { dim } : {})
    },
    title: text.title,
    icon: { kind: 'keyType', ...(type ? { type } : {}), ...(token ? { token } : {}) },
    ...(entry ? { suffix: { keyFacts: facts } } : {}),
    stickyLevel: null
  };
}

/** The keys that move the cursor, as the tree's container takes them. */
export type CursorKey = 'ArrowUp' | 'ArrowDown' | 'Home' | 'End' | 'ArrowRight' | 'ArrowLeft';

/**
 * The cursor's next row: Up and Down by one, Home and End to the ends, Right to an open group's
 * first row, Left to a row's group, as the tree does; null with no rows. Opening and closing a
 * group with Right and Left is the controller's.
 */
export function moveCursor(
  items: readonly RedisListItem[],
  current: string | null,
  key: CursorKey
): string | null {
  if (items.length === 0) return null;
  const at = current === null ? -1 : items.findIndex((item) => item.id === current);
  const here = items[at];
  if (key === 'ArrowRight') {
    return here?.kind === 'group' && here.open
      ? (items[at + 1]?.id ?? here.id)
      : (here?.id ?? null);
  }
  if (key === 'ArrowLeft') {
    return here && 'parentId' in here && here.parentId ? here.parentId : (here?.id ?? null);
  }
  const last = items.length - 1;
  const next =
    key === 'Home'
      ? 0
      : key === 'End'
        ? last
        : key === 'ArrowDown'
          ? Math.min(at + 1, last)
          : at === -1
            ? 0
            : Math.max(at - 1, 0);
  return items[next]?.id ?? null;
}
