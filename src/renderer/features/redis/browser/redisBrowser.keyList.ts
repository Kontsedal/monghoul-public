/**
 * The key browser's list of the loaded keys: its rows in the List or the Grouped mode, the filter
 * of loaded keys, the status row at the end, and the keyboard cursor's moves. The controller
 * (`redisBrowser.controller.ts`) makes one; the row builders are the pure `redisBrowser.rows.ts`.
 *
 * - The filter applies 100 ms after the last key press, in any case, and reads nothing.
 * - The group trie grows inside one scan only: a new scan, an edit or a removed key builds it
 *   again (`newEpoch`).
 */
import { type Ctx, computed, type ReadSignal, type Signal, signal } from '@kontsedal/olas-core';
import type { StatusLine, StatusLineAction } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { RedisKeyListMode } from '@shared/providers/redis/redisTab';
import { addKeys, createGroupTrie, newGroupRoot } from './redisBrowser.groups';
import {
  type CursorKey,
  groupedItems,
  keyRowId,
  listItems,
  moveCursor,
  type RedisKeyText,
  type RedisListItem,
  redisKeyText
} from './redisBrowser.rows';
import { type RedisScanLine, type RedisScanState, scanLine } from './redisBrowser.scan';
import type { RedisKeySelection } from './redisBrowser.selection';

const LINK_LABEL = { stop: 'Stop', more: 'Scan more', retry: 'Retry', scan: 'Scan' } as const;

export interface RedisKeyList {
  /** The rows: the shown keys or their groups, then the status row. */
  readonly items: ReadSignal<readonly RedisListItem[]>;
  readonly line: ReadSignal<RedisScanLine>;
  readonly openGroups: ReadSignal<ReadonlySet<string>>;
  /** The filter of loaded keys, as typed. */
  readonly filterText: ReadSignal<string>;
  setFilter(text: string): void;
  textOf(base64: string): RedisKeyText;
  /** Opens or closes a group. */
  toggle(id: string): void;
  closeGroups(): void;
  /** Moves the cursor; `extend` (Shift) selects from the anchor to the new row. */
  moveCursor(key: CursorKey, extend?: boolean): void;
  /** The cursor goes to a key's row when the list shows it. */
  cursorToKey(base64: string): void;
  /** After Scan more from the status row, the cursor goes to the first new key. */
  cursorToNewKey(before: number): void;
  /** The group trie is built again: a removed key or a rename keeps the count. */
  newEpoch(): void;
  /** A new scan or an edit: the group trie and the keys' texts start again. */
  forget(): void;
}

export function createRedisKeyList(
  ctx: Ctx,
  args: {
    scan: ReadSignal<RedisScanState>;
    listMode: ReadSignal<RedisKeyListMode>;
    /** The separator the Grouped mode splits on; empty when the profile has none. */
    separator: ReadSignal<string>;
    cursorId: Signal<string | null>;
    /** Shift with an arrow extends it. */
    selection: RedisKeySelection;
    /** Runs the status line's link. */
    runLink(link: RedisScanLine['link']): void;
  }
): RedisKeyList {
  const { scan, listMode, separator, cursorId, selection } = args;
  const openGroups = signal<ReadonlySet<string>>(new Set());
  /** The filter as typed, and as applied 100 ms after the last key press. */
  const filterText = signal('');
  const filterApplied = signal('');
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  ctx.onDispose(() => {
    if (filterTimer !== undefined) clearTimeout(filterTimer);
  });
  /** The number of the scan the keys belong to; the group trie starts again for a new one. */
  let scanEpoch = 0;
  const texts = new Map<string, RedisKeyText>();
  const groupsOf = createGroupTrie();

  function textOf(base64: string): RedisKeyText {
    let text = texts.get(base64);
    if (!text) {
      text = redisKeyText(base64);
      texts.set(base64, text);
    }
    return text;
  }

  /** The loaded keys the filter shows, or all of them with no filter. */
  const shownKeysOf = computed(() => {
    const text = filterApplied.value.toLowerCase();
    const keys = scan.value.keys;
    // The empty key's title is words, not its name, so no filter text matches it.
    return text
      ? keys.filter((key) => key !== '' && textOf(key).title.toLowerCase().includes(text))
      : null;
  });
  const line = computed(() => scanLine(scan.value, shownKeysOf.value?.length));
  const items = computed<readonly RedisListItem[]>(() => {
    const shown = line.value;
    const run = () => args.runLink(shown.link);
    const actions: StatusLineAction[] = shown.link
      ? [{ label: LINK_LABEL[shown.link], title: LINK_LABEL[shown.link], run }]
      : [];
    const status: StatusLine = { kind: shown.kind, text: shown.text, actions };
    const filtered = shownKeysOf.value;
    const keys = filtered ?? scan.value.keys;
    const by = separator.value;
    // An empty separator splits nothing, so its grouped list is the list.
    if (listMode.value !== 'grouped') return listItems(keys, status);
    // A filtered list groups its matches alone: a group shows when a key under it matches.
    if (filtered) {
      const matches = newGroupRoot();
      addKeys(matches, filtered, by.charCodeAt(0));
      return groupedItems(matches, openGroups.value, status);
    }
    return groupedItems(groupsOf(keys, by, scanEpoch), openGroups.value, status);
  });

  const shows = (id: string) => items.peek().some((item) => item.id === id);

  function toggle(id: string): void {
    const next = new Set(openGroups.peek());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    openGroups.set(next);
    // A cursor on a row the close hid goes to the group, as the tree does.
    const here = cursorId.peek();
    if (here !== null && !shows(here)) cursorId.set(id);
  }

  return {
    items,
    line,
    openGroups,
    filterText,
    setFilter(text) {
      filterText.set(text);
      if (filterTimer !== undefined) clearTimeout(filterTimer);
      filterTimer = setTimeout(() => {
        filterTimer = undefined;
        filterApplied.set(text.trim());
      }, 100);
    },
    textOf,
    toggle,
    closeGroups() {
      openGroups.set(new Set());
    },
    moveCursor(key, extend = false) {
      const here = items.peek().find((item) => item.id === cursorId.peek());
      if (extend) {
        const next = moveCursor(items.peek(), cursorId.peek(), key);
        selection.extend(cursorId.peek(), next);
        cursorId.set(next);
        return;
      }
      // Right opens a closed group and Left closes an open one, as the tree does.
      if (here?.kind === 'group') {
        const opens = key === 'ArrowRight' && !here.open;
        const closes = key === 'ArrowLeft' && here.open;
        if (opens || closes) {
          toggle(here.id);
          return;
        }
      }
      cursorId.set(moveCursor(items.peek(), cursorId.peek(), key));
    },
    cursorToKey(base64) {
      const id = keyRowId(base64);
      if (shows(id)) cursorId.set(id);
    },
    cursorToNewKey(before) {
      const here = cursorId.peek();
      if (here === null) return;
      if (!items.peek().some((item) => item.id === here && item.kind === 'status')) return;
      const first = scan.peek().keys[before];
      const id = first === undefined ? null : keyRowId(first);
      if (id !== null && shows(id)) cursorId.set(id);
    },
    newEpoch() {
      scanEpoch++;
    },
    forget() {
      scanEpoch++;
      texts.clear();
    }
  };
}
