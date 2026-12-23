/**
 * The columns of the SQL result grid: widths, pins and order, this window's over the saved ones,
 * and the save of the tab's table state. A saved state counts only for its own column signature.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type {
  ProviderQueryTab,
  ProviderResultView,
  ProviderTableState
} from '@shared/providers/providerTab';
import type { SqlColumn, TabularPayload } from '@shared/providers/sql/sqlResult';
import type { ResultFullscreenMode } from '@shared/types';
import { cellText } from '../providerGrid';

/** How long a width change waits before it saves. */
export const WIDTH_SAVE_DEBOUNCE_MS = 500;

/** A column's narrowest width, MongoDB's `MIN_COL_WIDTH`. */
export const MIN_COLUMN_WIDTH = 60;

/** The widths Fit column width can give, and the width of one character of the grid's font. */
const FIT_MIN = MIN_COLUMN_WIDTH;
const FIT_MAX = 600;
const CHAR_PX = 7.2;

export function createGridColumns(
  ctx: Ctx,
  {
    tabId,
    record,
    columns,
    rows,
    signatureKey
  }: {
    tabId: string;
    record: ReadSignal<ProviderQueryTab | undefined>;
    columns: ReadSignal<readonly SqlColumn[]>;
    rows: ReadSignal<TabularPayload['rows']>;
    /** The signature of the shown columns, or null with none. */
    signatureKey: ReadSignal<string | null>;
  }
) {
  /** MongoDB's measured auto-fit; `false` falls back to the text estimate. */
  let viewFit: ((columnId: string) => boolean) | null = null;

  let widthTimer: ReturnType<typeof setTimeout> | undefined;
  // The pins: the saved ones of this signature, then this window's changes over them.
  const pinnedLocal = signal<readonly string[] | null>(null);
  const pinned = computed<readonly string[]>(() => {
    if (pinnedLocal.value !== null) return pinnedLocal.value;
    const table = record.value?.table;
    return table && table.columnSignature === signatureKey.value ? table.pinnedColumns : [];
  });
  // The column order: the saved one of this signature, then this window's drag.
  const orderLocal = signal<readonly string[] | null>(null);
  const order = computed<readonly string[]>(() => {
    const ids = columns.value.map((column) => column.id);
    const table = record.value?.table;
    const candidate =
      orderLocal.value ??
      (table && table.columnSignature === signatureKey.value ? table.columnOrder : []);
    // A saved order of these columns, or the ordinal one.
    return candidate.length === ids.length && ids.every((id) => candidate.includes(id))
      ? candidate
      : ids;
  });
  /** The columns as the grid shows them: the pinned ones first, each group in the column order. */
  const displayColumns = computed<readonly SqlColumn[]>(() => {
    const pins = new Set(pinned.value);
    const byId = new Map(columns.value.map((column) => [column.id, column]));
    const ordered = order.value.map((id) => byId.get(id)!).filter(Boolean);
    return [
      ...ordered.filter((column) => pins.has(column.id)),
      ...ordered.filter((column) => !pins.has(column.id))
    ];
  });

  // The widths: the saved ones of this signature, then this window's drags over them.
  const dragged = signal<Readonly<Record<string, number>>>({});
  const widths = computed<Readonly<Record<string, number>>>(() => {
    const table = record.value?.table;
    const saved =
      table && table.columnSignature !== undefined && table.columnSignature === signatureKey.value
        ? table.columnWidths
        : {};
    return { ...saved, ...dragged.value };
  });
  let shownKey = signatureKey.peek();
  ctx.effect(() => {
    const key = signatureKey.value;
    void record.value?.table;
    // Another signature: this window's drags and pins belong to the old columns, and so does a
    // width save that waits; they all go.
    if (key !== shownKey) {
      shownKey = key;
      if (widthTimer !== undefined) clearTimeout(widthTimer);
      widthTimer = undefined;
    } else if (widthTimer !== undefined) {
      // A drag waits for its save: the stored table does not replace it yet.
      return;
    }
    // A stored table from any window, this one's own save too, replaces them: the last save wins.
    dragged.set({});
    pinnedLocal.set(null);
    orderLocal.set(null);
  });

  function saveView(
    patch: {
      table?: ProviderTableState;
      view?: ProviderResultView;
      resultLimit?: number;
      resultFullscreen?: ResultFullscreenMode | null;
    },
    /** No toast: the tab may be gone (a dispose's save). */
    quiet = false
  ): Promise<void> {
    return ctx.deps.trpc.providerTabs.updateView
      .mutate({ tabId, patch })
      .then(() => undefined)
      .catch((error: unknown) => {
        if (quiet) return;
        ctx.deps.toast.error('Could not save the table settings', {
          detail: error instanceof Error ? error.message : String(error)
        });
      });
  }

  /** The table state to save: the stored one, with the signature and `change` over it. */
  function tableWith(change: Partial<ProviderTableState>): ProviderTableState | null {
    const table = record.peek()?.table;
    if (!table) return null;
    const key = signatureKey.peek();
    const sameColumns = key !== null && table.columnSignature === key;
    // The widths and pins this window shows: the stored ones of these columns with this window's
    // changes over them, so one save never drops another's change.
    return {
      columnOrder: orderLocal.peek()
        ? [...orderLocal.peek()!]
        : sameColumns
          ? table.columnOrder
          : [],
      columnWidths: { ...widths.peek() },
      pinnedColumns: [...pinned.peek()],
      pageSize: table.pageSize,
      ...(key !== null ? { columnSignature: key } : {}),
      ...change
    };
  }

  /** The width save that waits for the drag to end; a dispose sends it at once. */
  function saveWidths(quiet = false): void {
    widthTimer = undefined;
    const table = tableWith({});
    if (table) void saveView({ table }, quiet);
  }
  ctx.onDispose(() => {
    if (widthTimer === undefined) return;
    clearTimeout(widthTimer);
    saveWidths(true);
  });

  /** A width for a column: this window's at once, the save 500 ms after the last change. */
  function resize(columnId: string, width: number): void {
    const next = { ...dragged.peek(), [columnId]: Math.max(MIN_COLUMN_WIDTH, Math.round(width)) };
    dragged.set(next);
    if (widthTimer !== undefined) clearTimeout(widthTimer);
    widthTimer = setTimeout(() => saveWidths(), WIDTH_SAVE_DEBOUNCE_MS);
  }

  return {
    displayColumns,
    pinned,
    widths,
    saveView,
    tableWith,
    resizeColumn: resize,
    /** Use the view's Fit Column Width, MongoDB's auto-fit. */
    setViewFit(fit: ((columnId: string) => boolean) | null): void {
      viewFit = fit;
    },
    /** The column order after a drag of a header, and its save. */
    setColumnOrder(ids: readonly string[]): void {
      const known = new Set(columns.peek().map((column) => column.id));
      if (ids.length !== known.size || !ids.every((id) => known.has(id))) return;
      orderLocal.set([...ids]);
      const table = tableWith({});
      if (table) void saveView({ table });
    },
    /** Pin or unpin a column, and save the pins with the signature. */
    togglePin(columnId: string): void {
      const now = pinned.peek();
      const next = now.includes(columnId)
        ? now.filter((id) => id !== columnId)
        : [...now, columnId];
      pinnedLocal.set(next);
      const table = tableWith({});
      if (table) void saveView({ table });
    },
    /** Fit a column to its name and its loaded values (the longest, up to 600 px). */
    fitColumn(columnId: string): void {
      if (viewFit?.(columnId)) return;
      const ordinal = columns.peek().findIndex((column) => column.id === columnId);
      if (ordinal < 0) return;
      const column = columns.peek()[ordinal]!;
      let longest = Math.max(column.name.length, column.typeName.length);
      for (const row of rows.peek()) {
        const text = row[ordinal];
        const length = text === null || text === undefined ? 4 : (cellText(text) ?? '').length;
        if (length > longest) longest = length;
      }
      resize(columnId, Math.min(FIT_MAX, Math.max(FIT_MIN, longest * CHAR_PX + 24)));
    }
  };
}
