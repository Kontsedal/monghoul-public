import { useId } from 'react';

/**
 * Pick a number from a bounded range by dragging. A native `<input type="range">` under the
 * styling, so the browser owns the keyboard (arrows, Home and End, PageUp and PageDown) and the
 * screen-reader value.
 *
 * The fill starts at `resetValue`, not the left edge: these are signed offsets around zero, and a
 * left-edge fill makes -20 look bigger than 0. Without `resetValue` it fills from `min`. A
 * double-click puts the value back at `resetValue` and commits. `onCommit` fires when a gesture
 * ends (pointer up, key up, double-click), so a drag is one undo step.
 */

export interface SliderProps {
  /** The visible name, and the accessible one — rendered as a real `<label htmlFor>`. */
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Every move, live. */
  onChange: (value: number) => void;
  /** The end of a gesture — where an undo boundary belongs. */
  onCommit?: () => void;
  /** Renders the readout. Default: the plain number. */
  formatValue?: (value: number) => string;
  /** Where double-click returns to, and where the fill is anchored. */
  resetValue?: number;
  disabled?: boolean;
  testId?: string;
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
  formatValue,
  resetValue,
  disabled = false,
  testId
}: SliderProps): React.JSX.Element {
  const id = useId();

  const span = max - min || 1;
  const valuePct = ((value - min) / span) * 100;
  const anchorPct = (((resetValue ?? min) - min) / span) * 100;
  const [fillFrom, fillTo] = valuePct < anchorPct ? [valuePct, anchorPct] : [anchorPct, valuePct];

  const handleKeyUp = (e: React.KeyboardEvent) => {
    if (
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown' ||
      e.key === 'Home' ||
      e.key === 'End' ||
      e.key === 'PageUp' ||
      e.key === 'PageDown'
    ) {
      onCommit?.();
    }
  };

  const handleDoubleClick = () => {
    if (resetValue === undefined || disabled) return;
    onChange(resetValue);
    onCommit?.();
  };

  return (
    <div className="grid grid-cols-[minmax(60px,auto)_1fr_auto] items-center gap-2">
      <label
        htmlFor={id}
        className={`text-11 ${disabled ? 'text-foreground-tertiary' : 'text-foreground-secondary'}`}
      >
        {label}
      </label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={() => onCommit?.()}
        onKeyUp={handleKeyUp}
        onDoubleClick={handleDoubleClick}
        title={resetValue !== undefined ? 'Double-click to reset' : undefined}
        /*
         * `appearance-none` and a gradient background rather than styling the track
         * pseudo-elements: `::-webkit-slider-runnable-track` cannot paint a fill that stops at
         * the thumb, and the gradient is the one way to draw the anchored fill described in the
         * header. The thumb keeps its pseudo-element styling because it has no such constraint.
         *
         * The ring is a box-shadow via `focus-visible:ring-1`, matching the panel's other
         * controls; `base.css` clears the global input outline, so without this the thumb
         * would move focus with nothing to see.
         */
        className="appearance-none w-full h-1 rounded-full outline-none disabled:opacity-50 disabled:cursor-default cursor-pointer focus-visible:ring-1 focus-visible:ring-[var(--color-border-focus)] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--color-foreground)] [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_var(--color-border-control)] [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-[var(--color-foreground)]"
        style={{
          background: `linear-gradient(to right, var(--color-border-control) 0%, var(--color-border-control) ${fillFrom}%, var(--color-primary) ${fillFrom}%, var(--color-primary) ${fillTo}%, var(--color-border-control) ${fillTo}%, var(--color-border-control) 100%)`
        }}
      />
      {/*
       * `min-w` holds the column still while the number's width changes, or the track
       * stretches and shrinks under the pointer mid-drag. Mono and tabular for the same
       * reason every other numeric readout in the app is.
       */}
      <span className="text-10 font-mono tabular-nums text-foreground-tertiary min-w-11 text-right">
        {formatValue ? formatValue(value) : String(value)}
      </span>
    </div>
  );
}
