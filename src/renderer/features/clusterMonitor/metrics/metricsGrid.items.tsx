import type {
  MetricListSpec,
  MetricNoticeSpec,
  MetricPickerSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import { Select } from '@renderer/primitives/form/select';

/**
 * The three card items an engine other than MongoDB brings: a notice
 * in place of numbers, a short list, and a picker. MongoDB's cards use none of them.
 */

/** The small heading inside a card: the group heading's recipe in `metricsGrid.card.tsx`. */
function Heading({ text }: { text: string }) {
  return (
    <div className="text-10 font-mono mb-1" style={{ color: 'var(--color-foreground-tertiary)' }}>
      {text}
    </div>
  );
}

/**
 * "Not available" and what to do about it, where the numbers would be. The hint is
 * the server's own words, as `Grant it pg_monitor`, or the steps to enable an extension. It wraps:
 * it is the part of the card the user acts on.
 */
export function MetricNotice({ notice }: { notice: MetricNoticeSpec }) {
  return (
    <div
      className="rounded px-2.5 py-2 bg-background-tertiary min-w-0"
      data-testid={`monitor-notice-${notice.key}`}
    >
      <div className="text-xs font-medium" style={{ color: 'var(--color-foreground-secondary)' }}>
        {notice.title}
      </div>
      {notice.hint && (
        <p
          className="text-xs mt-0.5 break-words"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          {notice.hint}
        </p>
      )}
    </div>
  );
}

/**
 * A short table. The first column takes the width that is left and cuts its text with the full
 * value in a `title`; the other columns are numbers and keep their width.
 */
export function MetricList({ list }: { list: MetricListSpec }) {
  const [first, ...rest] = list.columns;
  if (!first) return null;
  const template = `minmax(0, 1fr)${rest.map(() => ' auto').join('')}`;
  return (
    <div className="pt-1 mt-1 border-t min-w-0" style={{ borderColor: 'var(--color-border)' }}>
      {list.heading && <Heading text={list.heading} />}
      {list.rows.length === 0 ? (
        <div className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {list.empty}
        </div>
      ) : (
        <div
          className="grid gap-x-3 gap-y-0.5 text-xs min-w-0"
          style={{ gridTemplateColumns: template }}
          data-testid={`monitor-list-${list.key}`}
        >
          {list.columns.map((column, index) => (
            <span
              key={column.key}
              className={`text-10 whitespace-nowrap ${index > 0 ? 'text-right' : ''}`}
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              {column.label}
            </span>
          ))}
          {list.rows.map((row) =>
            list.columns.map((column, index) => {
              const text = row.cells[column.key] ?? '—';
              return index === 0 ? (
                <span
                  key={`${row.key}:${column.key}`}
                  className="truncate font-mono"
                  title={text}
                  style={{ color: 'var(--color-foreground-secondary)' }}
                >
                  {text}
                </span>
              ) : (
                <span
                  key={`${row.key}:${column.key}`}
                  className="text-right font-mono tabular-nums whitespace-nowrap"
                  style={{ color: 'var(--color-foreground)' }}
                >
                  {text}
                </span>
              );
            })
          )}
        </div>
      )}
      {list.more && (
        <div className="text-10 mt-0.5" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {list.more}
        </div>
      )}
    </div>
  );
}

/** A choice in a card: the label left, the select right, as a metric row lays them out. */
export function MetricPicker({
  picker,
  onPick
}: {
  picker: MetricPickerSpec;
  onPick: (value: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 min-w-0">
      <span
        className="text-xs truncate shrink-0"
        title={picker.label}
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        {picker.label}
      </span>
      <Select
        className="min-w-0 max-w-[65%]"
        options={picker.options.map((option) => ({ value: option, label: option }))}
        value={picker.value}
        onChange={onPick}
        selectSize="xs"
        searchable={picker.options.length > 8}
        aria-label={picker.label}
        data-testid={`monitor-picker-${picker.key}`}
      />
    </div>
  );
}
