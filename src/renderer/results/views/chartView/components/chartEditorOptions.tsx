/**
 * The body of the chart editor's "More options": the options the kind registry applies to the
 * chart type (`@shared/chart/chartKinds`), and nothing else. A row per value holds the choices that are
 * per value: the right axis of a dual-axis chart, and "as a line" on a bar chart.
 */

import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { Select, type SelectOption } from '@renderer/primitives/form/select';
import {
  applies,
  dualAxisApplies,
  labelsShown,
  percentApplies,
  seriesTypesApply,
  stackedShown
} from '@renderer/results/views/chartView/chartDraft';
import { chartTitleWords } from '@renderer/results/views/chartView/chartWords';
import type { ChartEditorController } from '@renderer/results/views/chartView/components/chartEditor.types';
import { LIMIT_CHOICES } from '@renderer/results/views/chartView/constants';
import { getYFields } from '@renderer/results/views/chartView/types';
import { memo, type ReactNode } from 'react';

const SORT_OPTIONS: SelectOption[] = [
  { value: 'none', label: 'Data order' },
  { value: 'desc', label: 'Largest first' },
  { value: 'asc', label: 'Smallest first' }
];

/** What to rank by: the first value, the label, or one of several values. */
const sortFieldOptions = (values: string[]): SelectOption[] => [
  { value: 'value', label: 'Value', description: 'The first value' },
  { value: 'label', label: 'Name', description: 'The category, as text' },
  ...(values.length > 1 ? values.map((v) => ({ value: v, label: v, mono: true })) : [])
];

const limitOptions = (current: number | undefined): SelectOption[] => {
  const choices = [...LIMIT_CHOICES];
  if (current && !choices.includes(current)) choices.push(current);
  return [
    { value: '0', label: 'All' },
    ...choices.sort((a, b) => a - b).map((n) => ({ value: String(n), label: `Top ${n}` }))
  ];
};

/** The bins of a histogram: the chart's own count, or a number from 2 to 200. */
const BIN_CHOICES = [5, 10, 20, 30, 50, 100, 200];
const AUTO_BINS = 'auto';

const binOptions = (current: number | undefined): SelectOption[] => {
  const choices = [...BIN_CHOICES];
  if (current && !choices.includes(current)) choices.push(current);
  return [
    { value: AUTO_BINS, label: 'Auto', description: 'The chart picks the count from the values' },
    ...choices.sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} bins` }))
  ];
};

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center gap-1.5 min-w-0 max-w-full">
    <span className="text-11 text-foreground-secondary shrink-0">{label}</span>
    {children}
  </div>
);

/** One row per value: its name, and its right-axis and line choices. */
function PerValue({ controller }: { controller: ChartEditorController }) {
  const { draft, config, setRightAxis, setSeriesType } = controller;
  const values = getYFields(config);
  const right = draft.dualAxis?.rightAxisIndices ?? [];
  const rightAxis = dualAxisApplies(draft.chartType, values.length) && right.length > 0;
  const lines = seriesTypesApply(draft.chartType, values.length);
  if (!rightAxis && !lines) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="chart-per-value">
      {values.map((v, index) => (
        <div key={index} className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-11 font-mono text-foreground w-32 truncate" title={v}>
            {v}
          </span>
          {rightAxis && (
            <Checkbox
              size="sm"
              label="On the right axis"
              checked={right.includes(index)}
              onChange={(on) => setRightAxis(index, on)}
            />
          )}
          {lines && (
            <Checkbox
              size="sm"
              label="As a line"
              checked={draft.seriesTypes?.[index] === 'line'}
              onChange={(on) => setSeriesType(index, on ? 'line' : 'bar')}
            />
          )}
        </div>
      ))}
    </div>
  );
}

/** The options the chart type applies, by the kind registry (`chartDraft.ts`). */
export const MoreOptions = memo(function MoreOptions({
  controller
}: {
  controller: ChartEditorController;
}) {
  const {
    draft,
    config,
    setSort,
    setSortField,
    setLimit,
    setStacked,
    setPercent,
    setDualAxis,
    setShowLegend,
    setShowLabels,
    setShowTrendLine,
    setBins,
    setTitle
  } = controller;
  const values = getYFields(config);
  const has = (option: Parameters<typeof applies>[1]) => applies(draft, option);
  const dual = dualAxisApplies(draft.chartType, values.length);
  const right = draft.dualAxis?.rightAxisIndices ?? [];
  return (
    <div className="flex flex-col gap-2.5 pt-1" data-testid="chart-options">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {has('sort') && (
          <Field label="Sort">
            <Select
              className="w-32"
              selectSize="sm"
              aria-label="Sort"
              options={SORT_OPTIONS}
              value={draft.sortBy?.direction ?? 'none'}
              onChange={(v) => setSort(v as 'asc' | 'desc' | 'none')}
            />
            {draft.sortBy && (
              <>
                <span className="text-11 text-foreground-secondary">by</span>
                <Select
                  className="w-28"
                  selectSize="sm"
                  aria-label="Sort by"
                  options={sortFieldOptions(values)}
                  value={draft.sortBy.field}
                  onChange={setSortField}
                />
              </>
            )}
          </Field>
        )}
        {has('limit') && (
          <Field label="Show">
            <Select
              className="w-24"
              selectSize="sm"
              aria-label="Limit"
              options={limitOptions(draft.dataLimit)}
              value={String(draft.dataLimit ?? 0)}
              onChange={(v) => setLimit(Number(v))}
            />
          </Field>
        )}
        {has('bins') && (
          <Field label="Bins">
            <Select
              className="w-28"
              selectSize="sm"
              aria-label="Bins"
              data-testid="chart-bins"
              options={binOptions(draft.bins)}
              value={draft.bins === undefined ? AUTO_BINS : String(draft.bins)}
              onChange={(v) => setBins(v === AUTO_BINS ? undefined : Number(v))}
            />
          </Field>
        )}
        <Field label="Title">
          <Input
            wrapperClassName="w-56 min-w-0"
            inputSize="sm"
            aria-label="Chart title"
            value={draft.title ?? ''}
            placeholder={chartTitleWords(config)}
            title={draft.title || chartTitleWords(config)}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {stackedShown(draft) && (
          <Checkbox size="sm" label="Stacked" checked={!!draft.stacked} onChange={setStacked} />
        )}
        {percentApplies(draft) && (
          <Checkbox
            size="sm"
            label="As shares of 100%"
            checked={draft.stackMode === 'percent'}
            onChange={setPercent}
          />
        )}
        {has('trendLine') && (
          <Checkbox
            size="sm"
            label="Trend line"
            checked={!!draft.showTrendLine}
            onChange={setShowTrendLine}
          />
        )}
        {has('legend') && (
          <Checkbox
            size="sm"
            label="Legend"
            checked={draft.showLegend !== false}
            onChange={setShowLegend}
          />
        )}
        {has('labels') && (
          <Checkbox
            size="sm"
            label="Value labels"
            checked={labelsShown(draft)}
            onChange={setShowLabels}
          />
        )}
        {dual && (
          <Checkbox
            size="sm"
            label="Second axis"
            checked={right.length > 0}
            onChange={setDualAxis}
          />
        )}
      </div>
      <PerValue controller={controller} />
    </div>
  );
});
