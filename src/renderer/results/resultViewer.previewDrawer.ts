/**
 * The result viewer's preview drawer: open or closed, its width, the document it shows, and the
 * persist of the first two to the tab (`tab.setPreviewDrawer`). It is split out of the
 * controller: the block has its own state and its own dispose.
 *
 * The width persist waits 300 ms after the last drag step, and FLUSHES on dispose through the
 * direct procedure: `run()` rejects after dispose, and a dropped flush is a lost resize. The
 * controller seeds the state once, from the first loaded record (`seed`).
 */
import { type Ctx, createMutation, signal } from '@kontsedal/olas-core';

const DEFAULT_PREVIEW_WIDTH = 300;

type DrawerState = { open: boolean; width: number };

export function createResultViewerPreviewDrawer(ctx: Ctx, deps: { tabId: () => string }) {
  const previewOpen = signal(false);
  const previewWidth = signal(DEFAULT_PREVIEW_WIDTH);
  const previewDoc = signal<Record<string, unknown> | null>(null);
  const previewDocIndex = signal<number | null>(null);

  /** Plain `let`s — nothing renders them, so they stay out of the reactive graph. */
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: DrawerState | null = null;

  const setPreviewDrawerMutation = createMutation(ctx, {
    id: 'tab.setPreviewDrawer',
    mutate: (vars: { id: string; previewDrawer: DrawerState }, { signal: sig }) =>
      ctx.deps.trpc.tab.setPreviewDrawer.mutate(vars, { signal: sig })
  });

  function persist(next: DrawerState): void {
    setPreviewDrawerMutation.run({ id: deps.tabId(), previewDrawer: next }).catch(() => {});
  }
  function handleTogglePreview(): void {
    const next = !previewOpen.peek();
    previewOpen.set(next);
    persist({ open: next, width: previewWidth.peek() });
  }
  function handlePreviewWidthChange(width: number): void {
    previewWidth.set(width);
    const open = previewOpen.peek();
    if (persistTimer) clearTimeout(persistTimer);
    pending = { open, width };
    persistTimer = setTimeout(() => {
      persistTimer = null;
      const p = pending;
      pending = null;
      if (p) persist(p);
    }, 300);
  }
  function handleFocusedDocChange(
    doc: Record<string, unknown> | null,
    docIndex: number | null
  ): void {
    previewDoc.set(doc);
    previewDocIndex.set(docIndex);
  }
  /** The persisted state of the first loaded record. */
  function seed(saved: Partial<DrawerState> | undefined): void {
    previewOpen.set(saved?.open ?? false);
    previewWidth.set(saved?.width ?? DEFAULT_PREVIEW_WIDTH);
  }

  ctx.onDispose(() => {
    // FLUSH, not cancel: a resize made inside the 300ms debounce would otherwise be lost.
    // `run()` rejects after dispose, so the flush goes through the DIRECT procedure.
    if (persistTimer) {
      clearTimeout(persistTimer);
      if (pending) {
        ctx.deps.trpc.tab.setPreviewDrawer
          .mutate({ id: deps.tabId(), previewDrawer: pending })
          .catch(() => {});
      }
    }
  });

  return {
    previewOpen,
    previewWidth,
    previewDoc,
    previewDocIndex,
    handleTogglePreview,
    handlePreviewWidthChange,
    handleFocusedDocChange,
    seed
  };
}
