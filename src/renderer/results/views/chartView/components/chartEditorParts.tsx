/**
 * The chart editor's smaller parts: the suggestions (a rail on a wide panel, a row of chips on a
 * narrow one), and the quiet lines under the strip: the rounding note, the notes of the drawn
 * chart and the warnings. The saved chart shows the rounding note and the chart notes too.
 */

import { Button } from '@renderer/primitives/form/button';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import type { ChartRounding } from '@renderer/results/views/chartView/chartRoundingNote';
import {
  listWords,
  noteWords,
  reasonWords,
  warningWords
} from '@renderer/results/views/chartView/chartWords';
import type {
  ChartNote,
  ProfileWarning,
  Recommendation
} from '@renderer/results/views/chartView/types';
import { cn } from '@renderer/utils/cn';
import { memo } from 'react';
import { MdInfoOutline, MdWarningAmber } from 'react-icons/md';
import { chartTypeIcon } from './chartIcons';

interface SuggestionsProps {
  recommendations: Recommendation[];
  appliedIndex: number | null;
  undoAvailable: boolean;
  onApply: (index: number) => void;
  onUndo: () => void;
}

const UndoButton = ({ onUndo }: { onUndo: () => void }) => (
  <Button variant="link" size="xs" onClick={onUndo} data-testid="chart-undo">
    Undo
  </Button>
);

/** The wide form: a rail of up to five cards, each the type, the title and why it fits. */
export const SuggestionRail = memo(function SuggestionRail({
  recommendations,
  appliedIndex,
  undoAvailable,
  onApply,
  onUndo
}: SuggestionsProps) {
  return (
    <aside
      aria-label="Suggested charts"
      className="w-60 shrink-0 border-r border-border overflow-y-auto p-2 flex flex-col gap-1"
      data-testid="chart-suggestions"
    >
      <div className="flex items-center justify-between gap-2 px-1 pt-0.5 pb-1 min-h-6">
        <h3 className="text-10 font-mono uppercase text-foreground-tertiary">
          Suggested for this result
        </h3>
        {undoAvailable && <UndoButton onUndo={onUndo} />}
      </div>
      {recommendations.map((r, index) => {
        const Icon = chartTypeIcon(r.config.chartType);
        const applied = index === appliedIndex;
        const reason = reasonWords(r);
        return (
          <Button
            key={index}
            variant="ghost"
            aria-current={applied ? true : undefined}
            onClick={() => onApply(index)}
            data-testid={`chart-suggestion-${index}`}
            className={cn(
              'h-auto w-full justify-start items-start gap-2 p-2 text-left whitespace-normal font-normal',
              applied
                ? 'bg-selection border-primary enabled:hover:bg-selection'
                : 'border-transparent'
            )}
          >
            <Icon
              size={18}
              aria-hidden
              className={cn(
                'shrink-0 mt-px',
                applied ? 'text-primary' : 'text-foreground-tertiary'
              )}
            />
            <span className="flex flex-col min-w-0 gap-0.5">
              <span className="text-12 font-medium text-foreground line-clamp-2" title={r.title}>
                {r.title}
              </span>
              {reason && (
                <span className="text-11 text-foreground-tertiary line-clamp-2" title={reason}>
                  {reason}
                </span>
              )}
            </span>
          </Button>
        );
      })}
    </aside>
  );
});

/** The narrow form: one row of chips, the title on each and the reason in its `title`. */
export const SuggestionChips = memo(function SuggestionChips({
  recommendations,
  appliedIndex,
  undoAvailable,
  onApply,
  onUndo
}: SuggestionsProps) {
  if (recommendations.length === 0) return null;
  return (
    <aside
      aria-label="Suggested charts"
      className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
      data-testid="chart-suggestions"
    >
      {recommendations.map((r, index) => {
        const Icon = chartTypeIcon(r.config.chartType);
        const applied = index === appliedIndex;
        const reason = reasonWords(r);
        return (
          <Button
            key={index}
            variant="secondary"
            size="xs"
            aria-current={applied ? true : undefined}
            title={reason ? `${r.title}: ${reason}` : r.title}
            onClick={() => onApply(index)}
            data-testid={`chart-suggestion-${index}`}
            className={cn('shrink-0 max-w-52', applied && 'bg-selection border-primary')}
          >
            <Icon size={13} aria-hidden className={applied ? 'text-primary' : undefined} />
            <span className="truncate">{r.title}</span>
          </Button>
        );
      })}
      {undoAvailable && <UndoButton onUndo={onUndo} />}
    </aside>
  );
});

/**
 * What the chart rounds, as one line, and the full note on request. The full note would wrap to
 * three or four lines above the chart and take a narrow chart's height.
 */
export const RoundingLine = memo(function RoundingLine({
  rounding,
  testId
}: {
  rounding: ChartRounding;
  testId: string;
}) {
  const names = listWords(rounding.fields.map((f) => `"${f}"`));
  return (
    <div role="note" data-testid={testId}>
      <Disclosure
        variant="inline"
        icon={MdInfoOutline}
        summary={<span>The chart rounds {names}. Details</span>}
      >
        <p className="text-11 text-foreground-tertiary max-w-prose">{rounding.note}</p>
      </Disclosure>
    </div>
  );
});

/**
 * One quiet line per warning, each with what to do. A category X with too many values also
 * offers the fix in one click: the top 10.
 */
export const WarningLines = memo(function WarningLines({
  warnings,
  onShowTop
}: {
  warnings: ProfileWarning[];
  /** Limit the chart to its top 10 categories. */
  onShowTop?: () => void;
}) {
  const lines = warnings.flatMap((w) => {
    const words = warningWords(w);
    return words ? [{ words, topFix: w.code === 'high-cardinality' }] : [];
  });
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5" data-testid="chart-warnings">
      {lines.map(({ words, topFix }) => (
        <li key={words} className="flex items-start gap-1.5 text-11 text-foreground-secondary">
          <MdWarningAmber size={13} aria-hidden className="shrink-0 mt-px text-warning" />
          <span>
            {words}
            {topFix && onShowTop && (
              <>
                {' '}
                <Button variant="link" size="xs" onClick={onShowTop} data-testid="chart-show-top">
                  Show the top 10
                </Button>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
});

/** More notes than this collapse behind one "N notes" line. */
const OPEN_NOTES = 2;

/**
 * The notes of the drawn chart, one quiet line each: why it draws less than, or other than, what
 * its config asks (`ChartNote`). More than two collapse behind one "N notes" line, so a narrow
 * chart keeps its height.
 */
export const ChartNotes = memo(function ChartNotes({
  notes,
  testId
}: {
  notes: readonly ChartNote[] | undefined;
  testId: string;
}) {
  const lines = (notes ?? []).flatMap((n) => noteWords(n) ?? []);
  if (lines.length === 0) return null;
  const list = (
    <ul className="flex flex-col gap-0.5">
      {lines.map((line) => (
        <li key={line} className="flex items-start gap-1.5 text-11 text-foreground-tertiary">
          <MdInfoOutline size={13} aria-hidden className="shrink-0 mt-px" />
          <span>{line}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <div role="note" data-testid={testId}>
      {lines.length <= OPEN_NOTES ? (
        list
      ) : (
        <Disclosure variant="inline" icon={MdInfoOutline} summary={`${lines.length} notes`}>
          {list}
        </Disclosure>
      )}
    </div>
  );
});
