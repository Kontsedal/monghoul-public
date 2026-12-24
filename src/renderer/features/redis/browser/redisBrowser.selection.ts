/**
 * The key list's selection for bulk actions: a set of base64 keys beside the cursor, this window's
 * only, never saved. A click selects one, Ctrl or Cmd toggles one, Shift selects the range from the
 * anchor in list order. Select All takes the key rows shown (after the loaded-keys filter and
 * closed groups). `shown` is the selected keys the list shows, which the actions write; a hidden
 * selected key counts again when it shows. A new scan or profile edit clears it (`reset`); a
 * removed key leaves it (`remove`).
 */
import { computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { RedisListItem } from './redisBrowser.rows';

export type RedisSelectMode = 'only' | 'toggle' | 'range';

export interface RedisKeySelection {
  /** Every selected key, shown or not. */
  readonly selected: ReadSignal<ReadonlySet<string>>;
  /** The selected keys the list shows, in list order. */
  readonly shown: ReadSignal<readonly string[]>;
  /** The selected row IDs the list shows, for the rows' look. */
  readonly shownIds: ReadSignal<ReadonlySet<string>>;
  select(base64: string, mode: RedisSelectMode): void;
  /** A click or Space on a row; false when the row is not a key. */
  selectRow(id: string, mode: RedisSelectMode): boolean;
  /**
   * Shift with an arrow from row `from` to row `to`: the range from the anchor, and the old row is
   * the anchor when nothing is selected.
   */
  extend(from: string | null, to: string | null): void;
  /** Ctrl+A: every key row the list shows. */
  selectAll(): void;
  clear(): void;
  /** Keys that left the list. */
  remove(keys: Iterable<string>): void;
}

/**
 * `itemsOf` gives the list's rows; it is read only when the selection is, so the controller can
 * make the selection before its rows.
 */
export function createRedisKeySelection(
  itemsOf: () => ReadSignal<readonly RedisListItem[]>
): RedisKeySelection {
  const selected = signal<ReadonlySet<string>>(new Set());
  /** The key a range starts from: the last key clicked alone or with Ctrl. */
  let anchor: string | null = null;

  const keyRows = () =>
    itemsOf()
      .peek()
      .flatMap((item) => (item.kind === 'key' ? [item.base64] : []));

  const shown = computed<readonly string[]>(() => {
    const set = selected.value;
    if (set.size === 0) return [];
    return itemsOf().value.flatMap((item) =>
      item.kind === 'key' && set.has(item.base64) ? [item.base64] : []
    );
  });

  const keyOf = (id: string | null) => {
    const item =
      id === null
        ? undefined
        : itemsOf()
            .peek()
            .find((one) => one.id === id);
    return item?.kind === 'key' ? item.base64 : null;
  };

  const api: RedisKeySelection = {
    selected,
    shown,
    shownIds: computed(() => new Set(shown.value.map((base64) => `k:${base64}`))),
    select(base64, mode) {
      if (mode === 'only') {
        anchor = base64;
        selected.set(new Set([base64]));
        return;
      }
      if (mode === 'toggle') {
        anchor = base64;
        const next = new Set(selected.peek());
        if (next.has(base64)) next.delete(base64);
        else next.add(base64);
        selected.set(next);
        return;
      }
      const rows = keyRows();
      const to = rows.indexOf(base64);
      if (to < 0) return;
      const from = anchor === null ? -1 : rows.indexOf(anchor);
      if (from < 0) {
        anchor = base64;
        selected.set(new Set([base64]));
        return;
      }
      const [low, high] = from <= to ? [from, to] : [to, from];
      selected.set(new Set(rows.slice(low, high + 1)));
    },
    selectRow(id, mode) {
      const key = keyOf(id);
      if (key === null) return false;
      api.select(key, mode);
      return true;
    },
    extend(from, to) {
      const old = keyOf(from);
      if (old !== null && selected.peek().size === 0) api.select(old, 'only');
      const next = keyOf(to);
      if (next !== null) api.select(next, 'range');
    },
    selectAll() {
      selected.set(new Set(keyRows()));
    },
    clear() {
      anchor = null;
      if (selected.peek().size > 0) selected.set(new Set());
    },
    remove(keys) {
      const next = new Set(selected.peek());
      let changed = false;
      for (const key of keys) {
        if (next.delete(key)) changed = true;
        if (key === anchor) anchor = null;
      }
      if (changed) selected.set(next);
    }
  };
  return api;
}
