/**
 * The aggregation builder's pipeline edits and the undo stack they push onto: one closed system,
 * since only these call `pushHistory` and none reads the schema, code, preview or seed.
 *
 * 1. `handleUpdateStage` pushes history only for an `operator` or `enabled` change, not a body
 *    keystroke. Collapse and expand all push nothing. Everything else pushes; `handleDragEnd` only
 *    when a stage moves.
 * 2. `pushHistory` clears `future`. A body keystroke clears it too, because redo writes a whole
 *    snapshot and would restore the old body.
 * 3. The auto-preview timer lives here, armed only by `handleUpdateStage`. It captures the stage id
 *    and re-resolves the index when it fires.
 * 4. Every write to `stages` goes through `writeStages`, which drops the previews the edit made
 *    stale (`firstStalePreviewIndex`).
 */

import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import { arrayMove } from '@renderer/features/mongodbQuery/aggregationBuilder/arrayMove';
import type { SortEnd } from '@renderer/platform/viewTypes';
import { trackEvent } from '@renderer/utils/telemetry';
import { sameStageShape } from './aggregationBuilder.preview';
import type { PreviewResult } from './aggregationBuilder.types';
import type { PipelineStage } from './codegen/pipelineCodegen';
import { getStageDefinition } from './stageDefinitions';

/** The undo history cap. */
const MAX_HISTORY = 50;

/** An imperative timer, not a `debounced()` value-lag. */
const AUTO_PREVIEW_DELAY_MS = 1500;

export interface AggregationBuilderStageActionsCollaborators {
  /** The pipeline itself — every handler here writes it, nothing else does. */
  stages: Signal<PipelineStage[]>;
  /** Written by `writeStages`, which drops the entries each edit invalidated. */
  previewResults: Signal<Record<string, PreviewResult>>;
  /** The auto-preview toggle — read at edit time, so a `peek`. */
  autoPreview: ReadSignal<boolean>;
  /** The controller's preview execution, armed by the auto-preview timer. */
  runToStage: (stageIndex: number) => Promise<void>;
}

export function createAggregationBuilderStageActions(
  ctx: Ctx,
  collaborators: AggregationBuilderStageActionsCollaborators
) {
  const { stages, previewResults, autoPreview, runToStage } = collaborators;

  // Undo and redo are plain arrays, because nothing renders them.
  let history: PipelineStage[][] = [];
  let future: PipelineStage[][] = [];
  const historyCount = signal({ undo: 0, redo: 0 });

  const syncHistoryCount = () => {
    historyCount.set({ undo: history.length, redo: future.length });
  };
  const pushHistory = () => {
    history = [...history, structuredClone(stages.peek())].slice(-MAX_HISTORY);
    future = [];
    syncHistoryCount();
  };
  const undo = () => {
    if (history.length === 0) return;
    const current = structuredClone(stages.peek());
    const prev = history.pop()!;
    future.push(current);
    writeStages(prev);
    syncHistoryCount();
  };
  const redo = () => {
    if (future.length === 0) return;
    const current = structuredClone(stages.peek());
    const next = future.pop()!;
    history.push(current);
    writeStages(next);
    syncHistoryCount();
  };

  /**
   * The first index whose stored preview an edit made wrong, or `null`. A stage's preview runs the
   * pipeline down to it, so it depends on every stage above; without this, an insert, reorder,
   * delete, undo or upstream disable leaves stale counts shown as current, and with auto-preview
   * off nothing recomputes them.
   *
   * A body keystroke keeps the stage's own preview (dropping it would blank the card being typed
   * into) and drops those below; `isPreviewStale` marks the kept one out of date.
   */
  const firstStalePreviewIndex = (
    before: PipelineStage[],
    after: PipelineStage[]
  ): number | null => {
    const common = Math.min(before.length, after.length);
    for (let i = 0; i < common; i++) {
      const was = before[i]!;
      const now = after[i]!;
      if (!sameStageShape(was, now)) return i;
      if (was.body !== now.body) return i + 1;
    }
    return before.length === after.length ? null : common;
  };

  /** Keep the previews an edit left standing; drop the rest, orphans included. */
  const dropStalePreviews = (before: PipelineStage[], after: PipelineStage[]): void => {
    const results = previewResults.peek();
    if (Object.keys(results).length === 0) return;

    const from = firstStalePreviewIndex(before, after);
    if (from === null) return;

    const survives = new Set(after.slice(0, from).map((stage) => stage.id));
    const kept: Record<string, PreviewResult> = {};
    for (const [id, result] of Object.entries(results)) {
      if (survives.has(id)) kept[id] = result;
    }
    if (Object.keys(kept).length !== Object.keys(results).length) previewResults.set(kept);
  };

  /** The one write path for `stages`, so no edit can forget the invalidation. */
  const writeStages = (next: PipelineStage[] | ((prev: PipelineStage[]) => PipelineStage[])) => {
    const before = stages.peek();
    if (typeof next === 'function') stages.update(next);
    else stages.set(next);
    dropStalePreviews(before, stages.peek());
  };

  // A plain `let`, not a debounce: it targets the stage id captured at edit time.
  let autoPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  ctx.onDispose(() => {
    if (autoPreviewTimer) clearTimeout(autoPreviewTimer);
  });

  /** Returns the new stage's id, so the view can give that stage's editor the focus. */
  const handleAddStage = (operator: string): string => {
    // The stage OPERATOR only. It is MongoDB's vocabulary, and it is what says which stages are
    // worth building well. The body the user writes never travels.
    trackEvent('agg_builder:stage_added', { stage: operator });
    pushHistory();
    const def = getStageDefinition(operator);
    const newStage: PipelineStage = {
      id: crypto.randomUUID(),
      operator,
      body: def?.template || '{}',
      enabled: true,
      collapsed: false
    };
    writeStages((prev) => [...prev, newStage]);
    return newStage.id;
  };

  const handleAddStageAt = (operator: string, atIndex: number) => {
    trackEvent('agg_builder:stage_added', { stage: operator });
    pushHistory();
    const def = getStageDefinition(operator);
    const newStage: PipelineStage = {
      id: crypto.randomUUID(),
      operator,
      body: def?.template || '{}',
      enabled: true,
      collapsed: false
    };
    writeStages((prev) => {
      const next = [...prev];
      next.splice(atIndex, 0, newStage);
      return next;
    });
  };

  const handleUpdateStage = (id: string, updates: Partial<PipelineStage>) => {
    if ('operator' in updates || 'enabled' in updates) pushHistory();
    else if ('body' in updates && future.length > 0) {
      future = [];
      syncHistoryCount();
    }
    writeStages((prev) => prev.map((s) => (s.id === id ? { ...s, ...updates } : s)));

    if ('body' in updates && autoPreview.peek()) {
      if (autoPreviewTimer) clearTimeout(autoPreviewTimer);
      const stageId = id;
      autoPreviewTimer = setTimeout(() => {
        autoPreviewTimer = null;
        // Re-read at fire time: Auto can be switched off inside the delay, and this timer is
        // the only thing that knows it was armed.
        if (!autoPreview.peek()) return;
        const currentStages = stages.peek();
        const idx = currentStages.findIndex((s) => s.id === stageId);
        if (idx === -1 || !currentStages[idx]!.enabled) return;
        // An automatic preview never writes. A prefix that holds an enabled `$out` or `$merge`
        // runs only from Run to here, where a write-protected connection also confirms first.
        const prefix = currentStages.slice(0, idx + 1);
        if (prefix.some((s) => s.enabled && getStageDefinition(s.operator)?.destructive)) return;
        void runToStage(idx);
      }, AUTO_PREVIEW_DELAY_MS);
    }
  };

  const handleRemoveStage = (id: string) => {
    pushHistory();
    writeStages((prev) => prev.filter((s) => s.id !== id));
  };

  const handleDuplicateStage = (id: string) => {
    pushHistory();
    writeStages((prev) => {
      const index = prev.findIndex((s) => s.id === id);
      if (index === -1) return prev;
      const duplicate: PipelineStage = { ...prev[index]!, id: crypto.randomUUID() };
      const next = [...prev];
      next.splice(index + 1, 0, duplicate);
      return next;
    });
  };

  const handleMoveStage = (id: string, direction: 'up' | 'down') => {
    pushHistory();
    writeStages((prev) => {
      const index = prev.findIndex((s) => s.id === id);
      if (index === -1) return prev;
      const newIndex = direction === 'up' ? index - 1 : index + 1;
      if (newIndex < 0 || newIndex >= prev.length) return prev;
      return arrayMove(prev, index, newIndex);
    });
  };

  const handleDragEnd = (event: SortEnd) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      pushHistory();
      writeStages((items) => {
        const oldIndex = items.findIndex((i) => i.id === active.id);
        const newIndex = items.findIndex((i) => i.id === over.id);
        return arrayMove(items, oldIndex, newIndex);
      });
    }
  };

  const handleCollapseAll = () => {
    writeStages((prev) => prev.map((s) => ({ ...s, collapsed: true })));
  };
  const handleExpandAll = () => {
    writeStages((prev) => prev.map((s) => ({ ...s, collapsed: false })));
  };
  const handleEnableAll = () => {
    pushHistory();
    writeStages((prev) => prev.map((s) => ({ ...s, enabled: true })));
  };
  const handleDisableAll = () => {
    pushHistory();
    writeStages((prev) => prev.map((s) => ({ ...s, enabled: false })));
  };
  const handleClearAll = () => {
    pushHistory();
    // Emptying the list makes index 0 the first stale one, so `writeStages` drops every entry.
    writeStages([]);
  };

  const onApplyTemplate = (templateStages: Array<{ operator: string; body: string }>) => {
    pushHistory();
    writeStages(
      templateStages.map((s) => ({
        id: crypto.randomUUID(),
        operator: s.operator,
        body: s.body,
        enabled: true,
        collapsed: false
      }))
    );
  };

  return {
    /** The `canUndo` / `canRedo` gates read this; the two arrays stay private. */
    historyCount,
    undo,
    redo,
    handleAddStage,
    handleAddStageAt,
    handleUpdateStage,
    handleRemoveStage,
    handleDuplicateStage,
    handleMoveStage,
    handleDragEnd,
    handleCollapseAll,
    handleExpandAll,
    handleEnableAll,
    handleDisableAll,
    handleClearAll,
    onApplyTemplate
  };
}
