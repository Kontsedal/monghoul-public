/**
 * Saves the size of the editor panel 500ms after the last drag of the split. The controller's
 * dispose flushes a save that still waits.
 */
import { type Ctx, createMutation } from '@kontsedal/olas-core';

export function createSplitSizeSave(ctx: Ctx, tabId: string) {
  let splitSaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** The size a pending (un-fired) debounce holds, for the dispose flush. */
  let pendingSplitSize: number | null = null;

  const splitSizeMutation = createMutation(ctx, {
    id: 'tab.setEditorSplitSize',
    mutate: (vars: { id: string; editorSplitSize: number }, { signal }) =>
      ctx.deps.trpc.tab.setEditorSplitSize.mutate(vars, { signal })
  });

  function onLayoutChange(layout: Record<string, number>): void {
    const editorSize = layout['editor-panel'];
    if (editorSize == null) return;
    // 500ms debounce, re-armed on every call. On dispose the pending save is FLUSHED via the
    // direct procedure — see `flush` below.
    if (splitSaveTimer) clearTimeout(splitSaveTimer);
    pendingSplitSize = Math.round(editorSize);
    splitSaveTimer = setTimeout(() => {
      splitSaveTimer = null;
      const size = pendingSplitSize;
      pendingSplitSize = null;
      if (size !== null) {
        splitSizeMutation.run({ id: tabId, editorSplitSize: size }).catch(() => {});
      }
    }, 500);
  }

  function flush(): void {
    // FLUSH, not cancel: an olas `mutation.run()` post-dispose rejects `Mutation disposed`, so
    // the flush calls the procedure DIRECTLY. `.catch` reproduces the wrapper's silence.
    if (splitSaveTimer) {
      clearTimeout(splitSaveTimer);
      if (pendingSplitSize !== null) {
        ctx.deps.trpc.tab.setEditorSplitSize
          .mutate({ id: tabId, editorSplitSize: pendingSplitSize })
          .catch(() => {});
      }
    }
  }

  return { onLayoutChange, flush };
}
