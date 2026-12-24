/**
 * The strip under the breadcrumb: what the schema on screen was built from, whether it may be
 * out of date, and the control that builds a new one.
 *
 * The age is the fact that says whether to trust the rest.
 */
import {
  SAMPLE_PRESETS,
  sampleLabel
} from '@renderer/features/modals/collection/schemaModal/schemaModal.helpers';
import type { SchemaModalController as Controller } from '@renderer/features/modals/collection/schemaModal/schemaModal.types';
import { ProgressBar } from '@renderer/primitives/feedback/progressBar';
import { Button } from '@renderer/primitives/form/button';
import { Select } from '@renderer/primitives/form/select';
import { formatRelativeTime } from '@renderer/utils/formatters';
import { curationChangeCount } from '@shared/schemaCuration';

function freshnessDetail(ctrl: Controller): string | null {
  const { freshness, schema } = ctrl;
  if (!schema) return null;
  if (freshness.reason === 'written') return 'Monghoul wrote to this collection since.';
  const delta = freshness.documentDelta;
  if (freshness.reason === 'grown' && delta !== undefined) {
    return delta > 0
      ? `${delta.toLocaleString()} documents were added since.`
      : `${(-delta).toLocaleString()} documents were removed since.`;
  }
  if (freshness.reason === 'old') return 'It was analyzed over a week ago.';
  return null;
}

/** How a SQL table's sample was drawn: a first-rows sample can be biased. */
function samplingDetail(ctrl: Controller): string | null {
  const sampling = ctrl.schema?.sampling;
  if (!sampling) return null;
  const how =
    sampling.method === 'tablesample'
      ? `TABLESAMPLE read ${sampling.percent ?? 0}% of the table's pages.`
      : sampling.method === 'sample'
        ? "SAMPLE read the rows on the table's sampling key."
        : sampling.method === 'random'
          ? 'The rows were picked at random from the whole table.'
          : "These are the first rows in the server's order, so they may not stand for the whole table.";
  const parts = [how];
  if (sampling.stoppedAtBytes) parts.push('The read stopped at 16 MiB of values.');
  // What the server's values cannot show exactly, such as NaN sent as NULL.
  parts.push(...(ctrl.schema?.notices ?? []));
  return parts.join(' ');
}

function curationDetail(ctrl: Controller): string | null {
  const changes = curationChangeCount(ctrl.curation);
  if (changes === 0) return null;
  return `Your rules and edits: ${changes} ${changes === 1 ? 'change' : 'changes'}, kept through every analysis.`;
}

export const StatusStrip = ({ ctrl }: { ctrl: Controller }) => {
  const { schema } = ctrl;
  // A SQL table has rows, a collection documents.
  const unit = ctrl.sqlEngine ? 'rows' : 'documents';
  const options = [
    ...new Set([
      ...SAMPLE_PRESETS,
      ...(SAMPLE_PRESETS.includes(ctrl.sampleSize as never) ? [] : [ctrl.sampleSize])
    ])
  ]
    .sort((a, b) => a - b)
    .map((size) => ({
      value: String(size),
      label: `${sampleLabel(size)} ${unit}`
    }));
  const details = [samplingDetail(ctrl), freshnessDetail(ctrl), curationDetail(ctrl)].filter(
    Boolean
  );

  return (
    <div className="shrink-0 flex flex-col gap-2 rounded-lg border border-border bg-background-secondary px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* The basis makes the controls wrap under the text on a narrow modal. Without it the
            text column shrank to a few words' width beside them. */}
        <div className="flex flex-col gap-0.5 min-w-0 flex-1 basis-64">
          {schema && schema.fields.length > 0 ? (
            <span className="text-xs text-foreground">
              Sampled <b className="font-semibold">{schema.sampleSize.toLocaleString()}</b>
              {schema.documentCount !== undefined
                ? ` of ${schema.documentCount.toLocaleString()}${ctrl.sqlEngine ? ' (estimated)' : ''} ${unit}`
                : ` ${unit}`}
              <span className="text-foreground-tertiary"> · </span>
              <span title={new Date(schema.analyzedAt).toLocaleString()}>
                {formatRelativeTime(schema.analyzedAt)}
              </span>
            </span>
          ) : (
            <span className="text-xs text-foreground-secondary">No schema analyzed yet</span>
          )}
          {details.length > 0 && (
            <span className="text-11 text-foreground-tertiary">{details.join(' ')}</span>
          )}
        </div>
        {ctrl.freshness.reason && (
          <span
            className="px-2 py-0.5 rounded-full text-11 font-medium whitespace-nowrap"
            style={{
              color: 'var(--color-warning)',
              backgroundColor: 'color-mix(in srgb, var(--color-warning) 12%, transparent)',
              border: '1px solid color-mix(in srgb, var(--color-warning) 35%, transparent)'
            }}
          >
            May have changed
          </span>
        )}
        <div className="flex items-center gap-1.5 shrink-0">
          <Select
            data-testid="schema-sample-size"
            aria-label={ctrl.sqlEngine ? 'Rows to sample' : 'Documents to sample'}
            options={options}
            value={String(ctrl.sampleSize)}
            onChange={(value) => ctrl.setSampleSize(Number(value))}
            disabled={ctrl.isAnalyzing}
            selectSize="sm"
          />
          <Button
            data-testid="schema-analyze-btn"
            variant="primary"
            size="sm"
            onClick={ctrl.handleAnalyze}
            loading={ctrl.isAnalyzing}
            disabled={ctrl.isAnalyzing}
          >
            {ctrl.isAnalyzing ? 'Analyzing...' : schema ? 'Re-analyze' : 'Analyze'}
          </Button>
        </div>
      </div>

      {ctrl.isAnalyzing && ctrl.analysisProgress && (
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <ProgressBar
              progress={ctrl.analysisProgress.progress}
              description={ctrl.analysisProgress.description}
              variant="primary"
              compact
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={ctrl.handleCancel}
            disabled={ctrl.isCancelPending}
          >
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
};
