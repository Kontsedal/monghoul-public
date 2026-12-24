/**
 * The band of a MongoDB result's staged edits (`resultViewer.staging.ts`) and the line of its last
 * apply (`resultViewer.stagedApply.ts`), on every engine's parts (`PendingChangesStrip`,
 * `OutcomeStrip`, `ChangeOutcomeList`). The band shows while the draft holds changes: the count,
 * Discard, Review and "Apply N changes" (a draft with a delete opens the review); while applying it
 * says Applying with Stop. Copy draft shows only for a draft that cannot apply as is (stale, or
 * left over after a partial apply). The line stays after the draft empties. It reads its own
 * signals, so a staged edit redraws only the band.
 */
import { signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import { OutcomeStrip } from '@renderer/features/sqlQuery/edit/outcomeStrip';
import { PendingChangesStrip } from '@renderer/features/sqlQuery/edit/pendingChangesStrip';
import { ChangeOutcomeList } from '@renderer/features/sqlQuery/edit/providerChangeOutcomes';
import { Button } from '@renderer/primitives/form/button';
import type { ResultViewerStagedApply } from '@renderer/results/resultViewer.stagedApply';
import {
  BUSY_MONGO_DRAFT_TEXT,
  type ResultViewerStaging
} from '@renderer/results/resultViewer.staging';

type StripStaging = Pick<
  ResultViewerStaging,
  'count' | 'staleText' | 'busy' | 'copyDraft' | 'discard'
>;
type StripApply = Pick<
  ResultViewerStagedApply,
  'flow' | 'outcome' | 'review' | 'applyNow' | 'stop' | 'dismissOutcome'
>;

const NO_OUTCOME = signal(null);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function MongoDraftStrip({ staging, apply }: { staging: StripStaging; apply?: StripApply }) {
  const count = useValue(staging.count);
  const outcome = useValue(apply?.outcome ?? NO_OUTCOME);
  return (
    <>
      {outcome && apply && (
        <>
          <OutcomeStrip
            tone={outcome.kind === 'applied' ? 'success' : 'error'}
            text={
              outcome.kind === 'applied'
                ? `${plural(outcome.count, 'change', 'changes')} applied.`
                : outcome.text
            }
            onDismiss={() => apply.dismissOutcome()}
          />
          {outcome.kind === 'partial' && <ChangeOutcomeList partial={outcome.partial} />}
        </>
      )}
      {count > 0 && <PendingBand staging={staging} apply={apply} count={count} />}
    </>
  );
}

function PendingBand({
  staging,
  apply,
  count
}: {
  staging: StripStaging;
  apply: StripApply | undefined;
  count: number;
}) {
  const staleText = useValue(staging.staleText);
  const busy = useValue(staging.busy);
  const outcome = useValue(apply?.outcome ?? NO_OUTCOME);
  // A draft that cannot be applied as it is keeps its changes as text.
  const copyable = staleText !== undefined || outcome?.kind === 'partial';
  return (
    <PendingChangesStrip
      count={count}
      title="Not written yet. Copy, export, the chart and the raw view use the documents as the database returned them."
      busy={busy}
      busyText={BUSY_MONGO_DRAFT_TEXT}
      {...(staleText ? { staleText } : {})}
      {...(copyable ? { onCopy: () => void staging.copyDraft() } : {})}
      onDiscard={() => staging.discard()}
      controls={apply && <ApplyControls apply={apply} count={count} stale={!!staleText} />}
    />
  );
}

/** Review and Apply, or the apply's state and Stop while it runs, as the SQL band's. */
function ApplyControls({
  apply,
  count,
  stale
}: {
  apply: StripApply;
  count: number;
  stale: boolean;
}) {
  const flow = useValue(apply.flow);
  if (flow === 'applying') {
    return (
      <span className="flex items-center gap-1" data-testid="apply-state">
        <span>Applying…</span>
        <Button size="2xs" variant="ghost" onClick={() => apply.stop()} data-testid="apply-stop">
          Stop
        </Button>
      </span>
    );
  }
  // A stale draft offers only Copy draft and Discard.
  if (stale) return null;
  const off = flow !== 'idle';
  return (
    <>
      <Button
        size="2xs"
        variant="ghost"
        disabled={off}
        onClick={() => void apply.review()}
        title="See the statements before they are written"
        data-testid="draft-review"
      >
        Review
      </Button>
      <Button
        size="2xs"
        variant="tint"
        disabled={off}
        onClick={() => void apply.applyNow()}
        data-testid="draft-apply"
      >
        Apply {plural(count, 'change', 'changes')}
      </Button>
    </>
  );
}
