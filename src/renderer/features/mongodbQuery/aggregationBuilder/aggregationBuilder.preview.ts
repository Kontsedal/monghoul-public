/**
 * The freshness rules of a stage preview, pure over the stage list. A preview is the pipeline run
 * down to that stage, so it depends on every stage above. An edit after it landed is handled by
 * `dropStalePreviews` (`aggregationBuilder.stageActions.ts`), an edit while it ran by
 * `previewArrival`. The one soft case is a body edit on the stage itself: the preview stays so the
 * card does not blank while typing, and `isPreviewStale` (derived from the body it ran with, so
 * typing the old body back clears it) marks it.
 */
import type { PreviewResult } from './aggregationBuilder.types';
import type { PipelineStage } from './codegen/pipelineCodegen';

/** Everything about a stage that the previews BELOW it depend on, body aside. */
export const sameStageShape = (a: PipelineStage, b: PipelineStage): boolean =>
  a.id === b.id && a.operator === b.operator && a.enabled === b.enabled;

/**
 * Whether a preview response still describes the pipeline, given the prefix it was REQUESTED for
 * and the stage list NOW. `drop` when the target is gone or moved, or when a stage above it
 * changed in any way. A changed body on the target itself is `keep`, and `isPreviewStale` marks it.
 */
export function previewArrival(
  requested: readonly PipelineStage[],
  current: readonly PipelineStage[]
): 'keep' | 'drop' {
  const target = requested[requested.length - 1];
  if (!target) return 'drop';
  const at = current.findIndex((s) => s.id === target.id);
  if (at !== requested.length - 1) return 'drop';
  for (let i = 0; i < at; i++) {
    const was = requested[i]!;
    const now = current[i]!;
    if (!sameStageShape(was, now) || was.body !== now.body) return 'drop';
  }
  return sameStageShape(target, current[at]!) ? 'keep' : 'drop';
}

/** Whether a stored preview ran with a different body from the one the stage has now. */
export function isPreviewStale(result: PreviewResult | undefined, stage: PipelineStage): boolean {
  return result?.forBody !== undefined && result.forBody !== stage.body;
}
