import { isPreviewStale } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.preview';
import type { PreviewResult } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.types';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import type { StageBodyProblem } from '@renderer/features/mongodbQuery/aggregationBuilder/stageCard/stageBodyCheck';
import { Badge } from '@renderer/primitives/display/badge';
import { MdErrorOutline } from 'react-icons/md';

/**
 * One word or number on the stage's row that says where the stage stands, in this order: skipped,
 * a problem with the body (`checkStageBody`), running, out of date, failed, or what the last preview returned.
 *
 * It is the row's one state mark, and it is text, so a collapsed stage still says it.
 */
export function StageStateSlot({
  stage,
  previewResult,
  isPreviewLoading,
  bodyProblem
}: {
  stage: PipelineStage;
  previewResult?: PreviewResult;
  isPreviewLoading: boolean;
  bodyProblem: StageBodyProblem | null;
}) {
  const common = 'shrink-0 whitespace-nowrap text-11';

  if (!stage.enabled) {
    return (
      <Badge title="Skipped: the pipeline runs as if this stage were not there.">Skipped</Badge>
    );
  }

  if (bodyProblem) {
    return (
      <span
        className={`${common} flex items-center gap-1 font-medium`}
        style={{ color: 'var(--color-error)' }}
        title={bodyProblem.message}
        data-testid="agg-stage-state"
      >
        <MdErrorOutline size={12} aria-hidden="true" />
        <span className="stage-description">{bodyProblem.label}</span>
      </span>
    );
  }

  if (isPreviewLoading) {
    return (
      <span
        className={`${common} flex items-center gap-1`}
        style={{ color: 'var(--color-foreground-secondary)' }}
        data-testid="agg-stage-state"
      >
        <span
          className="animate-spin w-2.5 h-2.5 border-2 border-current border-t-transparent rounded-full motion-reduce:animate-none"
          aria-hidden="true"
        />
        Running
      </span>
    );
  }

  if (!previewResult) return null;

  if (isPreviewStale(previewResult, stage)) {
    return (
      <span
        className={`${common} font-medium`}
        style={{ color: 'var(--color-warning)' }}
        title="You changed this stage after its preview ran."
        data-testid="agg-stage-state"
      >
        Out of date
      </span>
    );
  }

  if (!previewResult.success) {
    return (
      <span
        className={`${common} font-medium`}
        style={{ color: 'var(--color-error)' }}
        data-testid="agg-stage-state"
      >
        Failed
      </span>
    );
  }

  const count = previewResult.data?.length ?? 0;
  return (
    <span
      className={`${common} font-mono tabular-nums`}
      style={{ color: 'var(--color-foreground-secondary)' }}
      title={
        previewResult.capped
          ? `The preview stopped at ${count} documents. This stage returns at least that many.`
          : `This stage returned ${count} ${count === 1 ? 'document' : 'documents'}.`
      }
      data-testid="agg-stage-state"
    >
      {previewResult.capped ? `${count} · capped` : `${count} ${count === 1 ? 'doc' : 'docs'}`}
    </span>
  );
}
