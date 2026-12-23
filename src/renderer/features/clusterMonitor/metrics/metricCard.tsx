import { InfoTip } from '@renderer/components/infoTip';
import type React from 'react';
import { Sparkline } from './sparkline';

interface MetricCardProps {
  title: string;
  icon: React.ReactNode;
  tooltip?: string;
  children: React.ReactNode;
  className?: string;
  /** The card's key, for the health panel's "Show <card>" link. */
  anchor?: string;
  /**
   * A health chip that points at this card warns or is critical: the card's edge takes the status
   * colour, so the link and the card read as one fact. One mark: the edge only.
   */
  tone?: 'warn' | 'critical';
}

export const MetricCard = ({
  title,
  icon,
  tooltip,
  children,
  className = '',
  anchor,
  tone
}: MetricCardProps) => {
  return (
    <div
      data-monitor-card={anchor}
      /*
        `break-inside-avoid` and `mb-4`, because the tiers lay these out in COLUMNS rather than a
        grid — see `metricsGrid.tsx`. A column-flow item needs its own bottom margin (`gap` only
        applies between columns) and must not be split across a column boundary.
      */
      className={`rounded-lg border p-4 @max-[340px]:p-3 break-inside-avoid mb-4 ${className}`}
      style={{
        backgroundColor: 'var(--color-background-secondary)',
        borderColor:
          tone === 'critical'
            ? 'var(--color-error)'
            : tone === 'warn'
              ? 'var(--color-warning)'
              : 'var(--color-border)'
      }}
    >
      <div className="flex items-center gap-2 mb-3">
        {/*
          `text-sm font-semibold` in full `foreground` matches `explainView`'s panel heading. A
          dimmer title would be fainter than the row labels inside the card. The icon comes up
          one step with it.
        */}
        <span style={{ color: 'var(--color-foreground-secondary)' }}>{icon}</span>
        {/* `tabIndex={-1}`: the health panel's link moves focus here without adding a
            tab stop to every card. */}
        {/* The sans face: a card's name is a heading, and mono is for the values and
            identifiers inside it. The tip's underline shows on hover only. */}
        <h3
          tabIndex={-1}
          className="text-sm font-semibold outline-none focus-visible:underline"
          style={{ color: 'var(--color-foreground)' }}
        >
          {tooltip ? (
            <InfoTip text={tooltip} underline="hover">
              {title}
            </InfoTip>
          ) : (
            title
          )}
        </h3>
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
};

/**
 * A gauge against the limit it is approaching. One component keeps the three-band colour ramp in
 * one place.
 *
 * A bar needs a denominator. That is why lock-queue depth does not get one: a queue has no
 * maximum, so "how full" is not a question it can answer. Its tone lives on the health strip.
 */
export const ThresholdBar = ({
  label,
  percent,
  display,
  thresholds
}: {
  label: string;
  /** 0-100. Values above 100 are clamped for the fill and kept in `display`. */
  percent: number;
  /** What to print — callers format their own, since some are a percentage and some a ratio. */
  display: string;
  /** The percents where the fill turns warning and error; 70 and 90 when absent. */
  thresholds?: { warn: number; critical: number };
}) => {
  /*
   * The normal band is neutral. `--color-primary` is reserved for "the thing you chose, or the
   * thing that will happen" (`guides/ui-guide.md` principle 2), and `durationColor` also returns
   * `--color-foreground` for its normal band.
   *
   * `foreground-secondary` rather than `foreground`, because this is a fill and not a label: a
   * full-strength bar would be the loudest thing on a card whose point is the number above it.
   */
  const tone =
    percent > (thresholds?.critical ?? 90)
      ? 'var(--color-error)'
      : percent > (thresholds?.warn ?? 70)
        ? 'var(--color-warning)'
        : 'var(--color-foreground-secondary)';

  return (
    <div className="mt-1">
      <div className="flex justify-between text-xs mb-1">
        <span style={{ color: 'var(--color-foreground-tertiary)' }}>{label}</span>
        <span style={{ color: 'var(--color-foreground-secondary)' }}>{display}</span>
      </div>
      {/*
        Decorative. The label and the formatted value are already text directly above this bar,
        so a `role="meter"` would announce the same figure a second time.
      */}
      <div
        aria-hidden="true"
        className="h-1.5 rounded-full overflow-hidden"
        style={{ backgroundColor: 'var(--color-background-tertiary)' }}
      >
        <div
          className="h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none"
          style={{ width: `${Math.min(100, Math.max(0, percent))}%`, backgroundColor: tone }}
        />
      </div>
    </div>
  );
};

interface MetricRowProps {
  label: string;
  value: string | number;
  subValue?: string;
  tooltip?: string;
  sparkData?: number[];
  sparkTimestamps?: number[];
  sparkColor?: string;
  /**
   * The card's headline row, in the lead tier: a larger value and a wider sparkline. Size and
   * weight carry it, not colour.
   */
  emphasis?: boolean;
}

export const MetricRow = ({
  label,
  value,
  subValue,
  tooltip,
  sparkData,
  sparkTimestamps,
  sparkColor,
  emphasis = false
}: MetricRowProps) => {
  return (
    /*
      `group/metric` lets the label's tip show its underline while the row is hovered, and
      the hover wash ties a label to its value across the row's width. A colour on hover is the
      one motion this app spends on a pointer (`guides/ui-guide.md` principle 6).

      The wash reaches 6 px past the row as a box-shadow spread, not a negative margin: a shadow is
      not layout, so the card body does not overflow.
    */
    <div className="group/metric flex items-center justify-between gap-2 min-w-0 rounded hover:bg-[var(--color-hover)] hover:shadow-[0_0_0_6px_var(--color-hover)] transition-colors">
      <span
        className="text-xs flex items-center gap-1 min-w-0"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        {tooltip ? (
          <InfoTip text={tooltip} className="truncate" underline="hover">
            {label}
          </InfoTip>
        ) : (
          <span className="truncate" title={label}>
            {label}
          </span>
        )}
      </span>
      <div className="flex items-center gap-2 shrink-0">
        {/*
          The sparkline is the first thing to go in a narrow panel. A row is `label … spark value`,
          the label is the only part that truncates, and the spark plus its gap costs it 68px.
          Below roughly a 300px card the spark would be paid for with the words that say what the
          number is. Container width is the card plus the wrapper's 32px of padding, hence 340.

          A container query rather than the `isSmall` the toolbar uses: this is presentation with
          no state behind it. The guard stays: under 2 points there is no line to draw.
        */}
        {sparkData && sparkData.length >= 2 && (
          <span className="@max-[340px]:hidden">
            <Sparkline
              data={sparkData}
              timestamps={sparkTimestamps}
              color={sparkColor}
              /* One width for every row, so the trends form one column and the values
                 another. The lead row is taller, not wider. */
              width={72}
              height={emphasis ? 24 : 18}
            />
          </span>
        )}
        {/* 60px aligns the values into a column, and is the last thing between a 202px card and
            no clipped labels: `Scan-to-return` is over by exactly 10px without it. 44px still
            aligns them. */}
        <div className="text-right min-w-[64px] @max-[340px]:min-w-[44px]">
          <span
            /* `emphasis` makes one row per card read first from across the room. In a 200px
               panel an 18px number is an eighth of the card's width, so it shrinks. It buys no
               label width, since the column's `min-w` is the floor. The weight stays. */
            className={`font-mono tabular-nums whitespace-nowrap ${
              emphasis ? 'text-lg @max-[340px]:text-sm font-semibold' : 'text-sm font-medium'
            }`}
            style={{ color: 'var(--color-foreground)' }}
          >
            {value}
          </span>
          {/*
            The qualifier sits under the value at every width. `of 3.0 GB` is the denominator and
            `high — check indexes` is the point of the row. Beside the value it would push that
            row's sparkline left of the others and break the trend column, and in a narrow panel
            it would clip a label.
          */}
          {subValue && (
            <span
              /* At most the value column's own width, wrapping inside it: a long qualifier
                 (`longest 1m 35s`) must not widen the box and push its sparkline left. */
              className="block ml-auto max-w-[64px] @max-[340px]:max-w-[44px] text-xs leading-tight whitespace-normal"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              {subValue}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

interface ReplicaMemberProps {
  name: string;
  stateStr: string;
  health: number;
  self: boolean;
  pingMs?: number;
  lagSeconds?: number;
}

export const ReplicaMember = ({
  name,
  stateStr,
  health,
  self,
  pingMs,
  lagSeconds
}: ReplicaMemberProps) => {
  const isHealthy = health === 1;
  const stateColor =
    stateStr === 'PRIMARY'
      ? 'var(--color-primary)'
      : stateStr === 'SECONDARY'
        ? 'var(--color-success)'
        : 'var(--color-warning)';

  const lagColor =
    lagSeconds !== undefined && lagSeconds > 60
      ? 'var(--color-error)'
      : lagSeconds !== undefined && lagSeconds > 10
        ? 'var(--color-warning)'
        : 'var(--color-foreground-tertiary)';

  return (
    <div
      className="flex items-center gap-2 rounded px-2.5 py-2"
      style={{ backgroundColor: 'var(--color-background-tertiary)' }}
    >
      {/* Decorative: the sr-only span below is what announces the state. */}
      <div
        className="w-2 h-2 rounded-full shrink-0"
        aria-hidden="true"
        style={{ backgroundColor: isHealthy ? 'var(--color-success)' : 'var(--color-error)' }}
      />
      <span className="sr-only">{isHealthy ? 'Healthy' : 'Unhealthy'}</span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-mono truncate" style={{ color: 'var(--color-foreground)' }}>
            {name}
          </span>
          {self && (
            <span
              className="text-10 px-1 py-0.5 rounded shrink-0"
              style={{
                backgroundColor: 'var(--color-primary-muted)',
                color: 'var(--color-primary)'
              }}
            >
              self
            </span>
          )}
        </div>
        {/*
          The second line is always drawn, one text line high even when empty, and a member that
          is not the primary always shows its lag, `lag 0s` included. If it appeared only when
          ping or lag was above 0, a secondary whose lag went 0 → 1s → 0 between polls would grow
          and shrink its tile and the whole card would jump. The `(moderate)` and `(high)` words
          would widen the line until it wrapped, so the colour and an `sr-only` word carry them,
          and the title names them.

          Wraps: ping and lag are independent facts, and in a 280px panel the two together push
          past the member row's edge.
        */}
        <div className="flex flex-wrap items-center gap-x-3 mt-0.5 text-10 min-h-[1lh]">
          {/* The sidecar sends a missing ping as 0, and MongoDB counts whole milliseconds, so a
              healthy member's 0 is "under 1 ms". A member that is not healthy did not answer,
              and its red dot says so: no ping. */}
          {!self && isHealthy && pingMs !== undefined && (
            <span
              className="font-mono tabular-nums"
              style={{ color: 'var(--color-foreground-tertiary)' }}
            >
              ping {pingMs > 0 ? `${pingMs}ms` : '<1ms'}
            </span>
          )}
          {stateStr !== 'PRIMARY' && (
            <span
              className="font-mono tabular-nums"
              style={{ color: lagColor }}
              title={
                (lagSeconds ?? 0) > 60
                  ? 'High replication lag'
                  : (lagSeconds ?? 0) > 10
                    ? 'Moderate replication lag'
                    : 'Replication lag'
              }
            >
              lag {lagSeconds ?? 0}s
              {(lagSeconds ?? 0) > 10 && (
                <span className="sr-only">{(lagSeconds ?? 0) > 60 ? ', high' : ', moderate'}</span>
              )}
            </span>
          )}
        </div>
      </div>
      <span
        className="text-10 font-medium uppercase px-1.5 py-0.5 rounded shrink-0"
        style={{ color: stateColor, backgroundColor: 'var(--color-background-secondary)' }}
      >
        {stateStr}
      </span>
    </div>
  );
};
