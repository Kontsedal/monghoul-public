/**
 * The layout of a SQL draft kept with the tab, saved through `providerTabs.updateView`. The editor
 * height is set only by a drag (otherwise it fits its code) and saves 500 ms after the last step,
 * at once on dispose. The preview drawer toggles with Ctrl or Cmd+I and saves at once; its width
 * saves 300 ms after the last step; the focused row (by loaded index) is not saved. Each value is
 * this window's pending choice, else the stored one, and any stored change replaces the choice.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { ProviderPreviewDrawer, ProviderQueryTab } from '@shared/providers/providerTab';

/** How long a dragged editor height waits before it saves: a query tab's 500 ms. */
export const SPLIT_SAVE_DEBOUNCE_MS = 500;
/** How long a dragged drawer width waits before it saves: MongoDB's 300 ms. */
export const DRAWER_SAVE_DEBOUNCE_MS = 300;
/** MongoDB's drawer width before any drag. */
export const DEFAULT_PREVIEW_WIDTH = 300;

/** The grid's focused row: its index in the loaded rows, and the number its row header shows. */
export interface FocusedRow {
  rowIndex: number;
  rowNumber: number;
}

type ViewPatch = { editorSplitSize?: number; previewDrawer?: ProviderPreviewDrawer };

/** A value of the stored tab, with this window's choice over it until the stored one changes. */
function localOver<T>(ctx: Ctx, stored: ReadSignal<T>) {
  const local = signal<{ value: T } | null>(null);
  let last = stored.peek();
  ctx.effect(() => {
    const now = stored.value;
    if (now === last) return;
    last = now;
    local.set(null);
  });
  const value = computed<T>(() => {
    const choice = local.value;
    return choice ? choice.value : stored.value;
  });
  return { value, choose: (next: T) => local.set({ value: next }) };
}

/** One save that waits for the last step, and goes at once on dispose. */
function debouncedSave(ctx: Ctx, waitMs: number, send: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  ctx.onDispose(() => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    send();
  });
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      send();
    }, waitMs);
  };
}

export function createProviderLayout(
  ctx: Ctx,
  inputs: { tabId: string; record: ReadSignal<ProviderQueryTab | undefined> }
) {
  const { tabId, record } = inputs;

  // A layout save that fails costs a height or a width, never data: no toast, as on a query tab.
  function save(patch: ViewPatch): void {
    void ctx.deps.trpc.providerTabs.updateView.mutate({ tabId, patch }).catch(() => {});
  }

  const split = localOver<number | undefined>(
    ctx,
    computed(() => record.value?.editorSplitSize)
  );
  const saveSplit = debouncedSave(ctx, SPLIT_SAVE_DEBOUNCE_MS, () => {
    const size = split.value.peek();
    if (size !== undefined) save({ editorSplitSize: size });
  });

  const storedDrawer = computed(() => record.value?.previewDrawer);
  const drawer = localOver<ProviderPreviewDrawer | undefined>(ctx, storedDrawer);
  const drawerState = computed<ProviderPreviewDrawer>(
    () => drawer.value.value ?? { open: false, width: DEFAULT_PREVIEW_WIDTH }
  );
  const saveWidth = debouncedSave(ctx, DRAWER_SAVE_DEBOUNCE_MS, () =>
    save({ previewDrawer: drawerState.peek() })
  );

  /** The focused row of the grid; null with no focus. */
  const focusedRow = signal<FocusedRow | null>(null);

  return {
    /** The dragged editor height in percent; undefined: the editor fits its code. */
    editorSplitSize: split.value,
    /** A drag of the separator: kept at once, saved 500 ms after the last step. */
    setEditorSplitSize(size: number): void {
      const rounded = Math.round(Math.min(100, Math.max(0, size)) * 10) / 10;
      if (split.value.peek() === rounded) return;
      split.choose(rounded);
      saveSplit();
    },
    previewOpen: computed(() => drawerState.value.open),
    previewWidth: computed(() => drawerState.value.width),
    /** Ctrl or Cmd+I: opens or closes the drawer, saved at once. */
    togglePreview(): void {
      const next = { ...drawerState.peek(), open: !drawerState.peek().open };
      drawer.choose(next);
      save({ previewDrawer: next });
    },
    /** A drag of the drawer's edge: kept at once, saved 300 ms after the last step. */
    setPreviewWidth(width: number): void {
      const next = { ...drawerState.peek(), width: Math.round(width) };
      if (next.width === drawerState.peek().width) return;
      drawer.choose(next);
      saveWidth();
    },
    focusedRow: focusedRow as ReadSignal<FocusedRow | null>,
    setFocusedRow(row: FocusedRow | null): void {
      const now = focusedRow.peek();
      if (now?.rowIndex === row?.rowIndex && now?.rowNumber === row?.rowNumber) return;
      focusedRow.set(row);
    }
  };
}

export type ProviderLayout = ReturnType<typeof createProviderLayout>;
