/**
 * The chart editor's control strip: one row that reads as a sentence, "Chart [Line] · X [day] by
 * [Day] · Y [Sum] of [orders] + Value · + Split by", with Cancel and Save chart at its right. It
 * wraps on a narrow panel.
 *
 * The slots come from the kind registry (`@shared/chart/chartKinds`): an X when the kind takes one,
 * the rows of a heatmap, up to the kind's number of values, the row count where the kind takes
 * one, the aggregation where the kind combines a bucket, a split where it splits. The words of
 * each slot are `stripWords` (`chartWords.ts`), so each kind reads as a sentence. Each field
 * picker groups its fields by role and gives each one short fact (`chartDraft.ts`).
 */

import { Button } from '@renderer/primitives/form/button';
import { Select, type SelectOption } from '@renderer/primitives/form/select';
import type { ChartFieldOption } from '@renderer/results/views/chartView/chartDraft';
import { applies, ROW_COUNT, weekdayHour } from '@renderer/results/views/chartView/chartDraft';
import { stripWords } from '@renderer/results/views/chartView/chartWords';
import type { ChartEditorController } from '@renderer/results/views/chartView/components/chartEditor.types';
import { AGGREGATION_OPTIONS, DATE_INTERVALS } from '@renderer/results/views/chartView/constants';
import { getYFields } from '@renderer/results/views/chartView/types';
import { CHART_KIND_LIST, type ChartKind } from '@shared/chart/chartKinds';
import type { ChartAggregation, ChartType, DateInterval } from '@shared/types';
import { memo, type ReactNode } from 'react';
import { MdAdd, MdClose } from 'react-icons/md';
import { chartTypeIcon } from './chartIcons';

/** The interval choice that charts each date as it is. */
const EACH_VALUE = 'each';
/** The interval choice of a heatmap that draws the weekday against the hour. */
const WEEKDAY_HOUR = 'weekday-hour';

const Word = ({ children }: { children: ReactNode }) => (
  <span className="text-11 text-foreground-secondary shrink-0">{children}</span>
);

/** One clause of the sentence: its words and controls stay on one line when the strip wraps. */
const Clause = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">{children}</div>
);

/** The options of a field picker, with a field the result no longer holds kept at the top. */
function fieldSelectOptions(options: ChartFieldOption[], current: string): SelectOption[] {
  const list: SelectOption[] = options.map((o) => ({
    value: o.path,
    label: o.path,
    group: o.group,
    hint: o.fact,
    mono: true
  }));
  if (current && !options.some((o) => o.path === current)) {
    list.unshift({ value: current, label: current, group: 'Not in this result', mono: true });
  }
  return list;
}

/** The caption of each group of the type picker. */
const TYPE_GROUPS: Record<ChartKind['group'], string> = {
  common: 'Charts',
  more: 'More charts',
  legacy: 'Saved by an older version'
};

/**
 * The type picker: the six common types, then the newer kinds, each with its icon. An older
 * stacked type shows only while the chart has it. A type this build does not know shows by its
 * name at the top, so the chart keeps its type until the user picks another.
 */
const typeOptions = (current: ChartType): SelectOption[] => {
  const kinds = CHART_KIND_LIST.filter((k) => k.group !== 'legacy' || k.id === current);
  const known: SelectOption[] = ['common', 'more', 'legacy'].flatMap((group) =>
    kinds
      .filter((k) => k.group === group)
      .map((k) => ({
        value: k.id,
        label: k.label,
        description: k.description,
        icon: chartTypeIcon(k.id),
        group: TYPE_GROUPS[k.group]
      }))
  );
  if (kinds.some((k) => k.id === current)) return known;
  return [{ value: current, label: current, icon: chartTypeIcon(current) }, ...known];
};

const aggregationOptions = (current: ChartAggregation): SelectOption[] =>
  AGGREGATION_OPTIONS.filter((a) => a.value !== 'count' || current === 'count').map((a) => ({
    value: a.value,
    label: a.label,
    description: a.description
  }));

/** The interval picker of a date X: the intervals the kind takes, each date, the weekday mode. */
function intervalOptions(withIntervals: boolean, withWeekdayHour: boolean): SelectOption[] {
  return [
    ...(withIntervals ? DATE_INTERVALS.map((d) => ({ value: d.value, label: d.label })) : []),
    { value: EACH_VALUE, label: 'Each value', description: 'Each date as it is' },
    ...(withWeekdayHour
      ? [
          {
            value: WEEKDAY_HOUR,
            label: 'Weekday and hour',
            description: 'Rows by day of the week and hour of the day, in local time'
          }
        ]
      : [])
  ];
}

/** A remove button beside a picker, named after what it removes. */
const RemoveButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <Button
    variant="dangerGhost"
    size="sm"
    className="w-7 px-0"
    aria-label={label}
    title={label}
    onClick={onClick}
  >
    <MdClose size={14} aria-hidden />
  </Button>
);

const AddButton = ({
  label,
  testId,
  onClick
}: {
  label: string;
  testId: string;
  onClick: () => void;
}) => (
  <Button variant="ghost" size="sm" onClick={onClick} data-testid={testId}>
    <MdAdd size={14} aria-hidden />
    {label}
  </Button>
);

/** The draft's state beside Save: a suggestion not saved yet, or changes not saved. */
function statusWords(controller: ChartEditorController): string | null {
  const { invalid, appliedIndex, hasSavedChart, unsaved } = controller;
  if (invalid !== null) return null;
  if (appliedIndex !== null && !hasSavedChart) return 'Suggested, not saved';
  if (!unsaved) return null;
  return hasSavedChart ? 'Unsaved changes' : 'Not saved';
}

/**
 * Cancel and Save chart, and the draft's state before them. `compact` leaves the state out of the
 * line and in Save's `title`, for the narrow editor's one line.
 */
export const ChartEditorActions = memo(function ChartEditorActions({
  controller,
  compact = false
}: {
  controller: ChartEditorController;
  compact?: boolean;
}) {
  const { invalid, onSave, onCancel } = controller;
  const status = statusWords(controller);
  return (
    <div className="ml-auto flex items-center gap-2 shrink-0">
      {status && !compact && (
        <span className="text-11 text-foreground-tertiary" data-testid="chart-draft-status">
          {status}
        </span>
      )}
      {onCancel && (
        <Button variant="secondary" size="sm" onClick={onCancel} data-testid="chart-cancel">
          Cancel
        </Button>
      )}
      <Button
        variant="primary"
        size="sm"
        onClick={onSave}
        disabled={invalid !== null}
        title={
          invalid ??
          (compact && status
            ? `${status}. Save it with the query`
            : 'Save this chart with the query')
        }
        data-testid="chart-save"
      >
        Save chart
      </Button>
    </div>
  );
});

/** The X slot: its word, its picker, and the interval of a date X. */
function XClause({ controller }: { controller: ChartEditorController }) {
  const { draft, kind, isDateX, xOptions, setX, setInterval, setWeekdayHour } = controller;
  const words = stripWords(draft.chartType);
  const byHour = weekdayHour(draft);
  const withIntervals = applies(draft, 'dateInterval');
  const withWeekdayHour = applies(draft, 'heatmapMode');
  return (
    <Clause>
      <Word>{words.x}</Word>
      <Select
        className="w-40"
        selectSize="sm"
        searchable
        aria-label="X field"
        placeholder={words.xPlaceholder}
        data-testid="chart-field-x"
        options={fieldSelectOptions(xOptions, draft.xAxisField)}
        value={draft.xAxisField}
        onChange={setX}
      />
      {kind.x.need === 'optional' && draft.xAxisField && (
        <RemoveButton label={`Remove ${draft.xAxisField}`} onClick={() => setX('')} />
      )}
      {isDateX && (withIntervals || withWeekdayHour) && (
        <>
          <Word>by</Word>
          <Select
            className="w-32"
            selectSize="sm"
            aria-label="Date interval"
            data-testid="chart-interval"
            options={intervalOptions(withIntervals, withWeekdayHour)}
            value={
              byHour
                ? WEEKDAY_HOUR
                : draft.dateAggregation?.field === draft.xAxisField
                  ? draft.dateAggregation.interval
                  : EACH_VALUE
            }
            onChange={(v) =>
              v === WEEKDAY_HOUR
                ? setWeekdayHour()
                : setInterval(v === EACH_VALUE ? null : (v as DateInterval))
            }
          />
        </>
      )}
    </Clause>
  );
}

/** The value slots: the aggregation, up to the kind's number of values, + Value, + Split by. */
function ValueClause({ controller }: { controller: ChartEditorController }) {
  const {
    draft,
    kind,
    rowCount,
    valueOptions,
    setValue,
    addValue,
    removeValue,
    setAggregation,
    addSplit
  } = controller;
  const words = stripWords(draft.chartType);
  const values = getYFields(draft).length > 0 ? getYFields(draft) : [''];
  const splits = draft.groupByFields ?? [];
  // The row count counts the X, so a kind with an optional X offers it once an X is picked.
  const offersRowCount = kind.rowCount && (kind.x.need === 'required' || !!draft.xAxisField);
  const firstChoices: SelectOption[] = [
    ...(offersRowCount
      ? [{ value: ROW_COUNT, label: 'Row count', hint: 'one per row', group: 'Count' }]
      : []),
    ...fieldSelectOptions(valueOptions, rowCount ? '' : (values[0] ?? ''))
  ];
  return (
    <Clause>
      <Word>{words.y}</Word>
      {!rowCount && kind.aggregation && (
        <>
          <Select
            className="w-24"
            selectSize="sm"
            aria-label="Aggregation"
            data-testid="chart-aggregation"
            options={aggregationOptions(draft.aggregation)}
            value={draft.aggregation}
            onChange={(v) => setAggregation(v as ChartAggregation)}
          />
          <Word>of</Word>
        </>
      )}
      {values.map((path, index) => (
        <div key={index} className="flex items-center gap-0.5">
          <Select
            className="w-36"
            selectSize="sm"
            searchable
            aria-label={`Value ${index + 1}`}
            placeholder="Pick a value"
            data-testid={`chart-field-y-${index}`}
            options={index === 0 ? firstChoices : fieldSelectOptions(valueOptions, path)}
            value={rowCount ? ROW_COUNT : path}
            onChange={(v) => setValue(index, v)}
          />
          {values.length > 1 && (
            <RemoveButton
              label={`Remove ${path || `value ${index + 1}`}`}
              onClick={() => removeValue(index)}
            />
          )}
        </div>
      ))}
      {values.length < kind.values.max && !rowCount && !values.includes('') && (
        <AddButton label="Value" testId="chart-add-value" onClick={addValue} />
      )}
      {/* With no split yet, "+ Split by" closes the value clause, so a narrow strip wraps one
          line fewer. */}
      {kind.split && splits.length === 0 && (
        <AddButton label="Split by" testId="chart-add-split" onClick={addSplit} />
      )}
    </Clause>
  );
}

/** The controls of the strip, without its actions: the narrow editor folds these. */
export const ChartEditorControls = memo(function ChartEditorControls({
  controller
}: {
  controller: ChartEditorController;
}) {
  const { draft, kind, splitOptions, yCategoryOptions, setChartType, setSplit, removeSplit } =
    controller;
  const words = stripWords(draft.chartType);
  const splits = draft.groupByFields ?? [];
  return (
    <div className="flex-1 min-w-[min(100%,18rem)] flex flex-wrap items-center gap-x-4 gap-y-2">
      <Clause>
        <Word>Chart</Word>
        <Select
          className="w-40"
          selectSize="sm"
          aria-label="Chart type"
          data-testid="chart-type"
          options={typeOptions(draft.chartType)}
          value={draft.chartType}
          onChange={(v) => setChartType(v as ChartType)}
        />
      </Clause>

      {kind.x.need !== 'none' && <XClause controller={controller} />}

      {kind.yCategory && !weekdayHour(draft) && (
        <Clause>
          <Word>{words.rows}</Word>
          <Select
            className="w-36"
            selectSize="sm"
            searchable
            aria-label="Rows field"
            placeholder="Pick a field"
            data-testid="chart-field-rows"
            options={fieldSelectOptions(yCategoryOptions, draft.yCategoryField ?? '')}
            value={draft.yCategoryField ?? ''}
            onChange={controller.setYCategory}
          />
        </Clause>
      )}

      {kind.values.max > 0 && <ValueClause controller={controller} />}

      {kind.split && splits.length > 0 && (
        <Clause>
          <Word>Split by</Word>
          {splits.map((path, index) => (
            <div key={index} className="flex items-center gap-0.5">
              <Select
                className="w-36"
                selectSize="sm"
                searchable
                aria-label={`Split ${index + 1}`}
                placeholder="Pick a field"
                data-testid={`chart-field-split-${index}`}
                options={fieldSelectOptions(splitOptions, path)}
                value={path}
                onChange={(v) => setSplit(index, v)}
              />
              <RemoveButton
                label={`Remove split ${path || index + 1}`}
                onClick={() => removeSplit(index)}
              />
            </div>
          ))}
        </Clause>
      )}
    </div>
  );
});

/** The whole strip: the controls, and the actions at its right. */
export const ChartEditorStrip = memo(function ChartEditorStrip({
  controller
}: {
  controller: ChartEditorController;
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2" data-testid="chart-strip">
      <ChartEditorControls controller={controller} />
      <ChartEditorActions controller={controller} />
    </div>
  );
});
