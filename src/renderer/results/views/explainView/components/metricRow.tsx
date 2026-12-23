import { InfoTip } from '@renderer/components/infoTip';
import type React from 'react';

/**
 * A label and value row of the plan's step panel and its details: unboxed, with
 * no rule under it. The label is sans `text-12`, the value mono `text-11` at the right. The row
 * reads the width of the nearest `@container`: under 300px the value goes under its label, and a
 * long value, such as a ClickHouse index line, wraps there.
 */
export const MetricRow = ({
  label,
  value,
  tooltip
}: {
  label: string;
  value: React.ReactNode;
  tooltip?: string;
}): React.JSX.Element => (
  <div className="flex flex-col @[300px]:flex-row @[300px]:items-baseline @[300px]:justify-between gap-x-3 py-0.5 min-w-0">
    <span
      className="text-12 min-w-0 shrink-0"
      style={{ color: 'var(--color-foreground-secondary)' }}
    >
      {tooltip ? (
        <InfoTip text={tooltip} underline="none">
          {label}
        </InfoTip>
      ) : (
        label
      )}
    </span>
    <span
      className="font-mono text-11 tabular-nums min-w-0 break-words @[300px]:text-right"
      style={{ color: 'var(--color-foreground)' }}
    >
      {value}
    </span>
  </div>
);
