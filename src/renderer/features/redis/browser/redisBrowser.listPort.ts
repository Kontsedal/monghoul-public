/**
 * The key list's port for the key actions: a key New key made or a rename named joins the list, and
 * a key Delete removed or a rename moved leaves it. The
 * controller (`redisBrowser.controller.ts`) makes one and gives it to the draft's wiring.
 *
 * - A key joins only a scanned list whose pattern and type filter match it.
 * - A key leaves with its row: a keyboard cursor on that row goes to the next row, or to the new
 *   name of a rename when the list shows it.
 * - A page of a scan that was running at the removal can hold the key again. The key stays out of
 *   that page; the next action starts with no such key.
 */
import type { Signal } from '@kontsedal/olas-core';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import { keyRowId, type RedisListItem } from './redisBrowser.rows';
import { type RedisScanState, withKey, withoutKey, withoutKeys } from './redisBrowser.scan';
import { redisGlobMatch } from './redisGlob';

export interface RedisListPort {
  add(key: string, type: string): void;
  remove(key: string): void;
  /** Many keys out at once (a bulk delete); the cursor goes as for one. */
  removeMany(keys: readonly string[]): void;
  /** A rename: `from` leaves, `to` joins, and a cursor on `from` follows to `to`. */
  move(from: string, to: string, type: string): void;
  /** The keys of a page less the ones removed while it was in flight. */
  pageKeys(keys: string[]): string[];
  /** An action starts: a removal before it holds no key out of its pages. */
  startAction(): void;
}

/** The row the cursor takes when its row at `at` goes: the row now there, else the one before. */
function rowAfter(items: readonly RedisListItem[], at: number): string | null {
  const here = items[Math.min(at, items.length - 1)];
  const before = items[Math.min(at, items.length - 1) - 1];
  // The status row ends the list; a key before it is the nearer row.
  if (here?.kind === 'status' && before) return before.id;
  return here?.id ?? null;
}

export function createRedisListPort(args: {
  scan: Signal<RedisScanState>;
  /** The loaded keys, beside the state. */
  seen: Set<string>;
  cursorId: Signal<string | null>;
  /** The list's rows now. */
  items(): readonly RedisListItem[];
  /** The pattern and the type of the last new scan. */
  filters(): { pattern: string; type: string };
  /** The trie is built again: a rename keeps the count, so an old group would stay. */
  newEpoch(): void;
}): RedisListPort {
  const { scan, seen, cursorId, items } = args;
  const removed = new Set<string>();

  const add = (key: string, type: string): void => {
    removed.delete(key);
    const state = scan.peek();
    const { pattern, type: scanned } = args.filters();
    if (!state.started || (scanned !== '' && scanned !== type)) return;
    if (redisGlobMatch(new TextEncoder().encode(pattern), bytesOfBase64(key))) {
      scan.set(withKey(state, seen, key));
    }
  };

  /** Takes the key out; true when the cursor was on its row. */
  const remove = (key: string): boolean => {
    removed.add(key);
    const onRow = cursorId.peek() === keyRowId(key);
    const at = items().findIndex((item) => item.id === cursorId.peek());
    args.newEpoch();
    scan.set(withoutKey(scan.peek(), seen, key));
    if (onRow) cursorId.set(rowAfter(items(), at));
    return onRow;
  };

  return {
    add,
    remove(key) {
      remove(key);
    },
    removeMany(keys) {
      if (keys.length === 0) return;
      const gone = new Set(keys);
      for (const key of gone) removed.add(key);
      const here = cursorId.peek();
      const at = items().findIndex((item) => item.id === here);
      const onRow = here?.startsWith('k:') === true && gone.has(here.slice(2));
      args.newEpoch();
      scan.set(withoutKeys(scan.peek(), seen, gone));
      if (onRow) cursorId.set(rowAfter(items(), at));
    },
    move(from, to, type) {
      const onRow = remove(from);
      add(to, type);
      const id = keyRowId(to);
      if (onRow && items().some((item) => item.id === id)) cursorId.set(id);
    },
    pageKeys: (keys) => (removed.size === 0 ? keys : keys.filter((key) => !removed.has(key))),
    startAction() {
      removed.clear();
    }
  };
}
