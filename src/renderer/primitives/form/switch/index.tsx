import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';

type SwitchSize = 'sm' | 'md';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  /**
   * The accessible name when there is no visible `label` — a switch in a row whose text lives
   * elsewhere. `role="switch"` with neither is a control a screen reader announces as "switch"
   * and nothing else, and the empty `<label>` around it does not help.
   */
  ariaLabel?: string;
  disabled?: boolean;
  /**
   * A disabled switch that stays in the tab order, with `aria-disabled`, so a keyboard reaches it
   * and its `describedBy` text says why it is off. A click still does nothing.
   */
  focusableWhenDisabled?: boolean;
  /** The id of the text that describes the switch, such as why it is locked. */
  describedBy?: string;
  size?: SwitchSize;
  className?: string;
  'data-testid'?: string;
}

/*
 * THE OFF TRACK IS `--color-border-control`, not `--color-border`.
 *
 * `--color-border` is the divider hairline. On a switch it would be the entire control: an off
 * switch is a track and a thumb and nothing else. Across the twelve built-in themes, off state, on
 * `--color-background-secondary`, the hairline track measures 1.23 - 2.46:1 against the surface,
 * below the 3:1 WCAG 1.4.11 asks of the visual information that identifies a control, so the off
 * switch would be invisible.
 *
 * `--color-border-control` is the token `theme/resolver.ts` solves per theme for exactly this job,
 * walking the border toward the foreground until it clears the boundary target. It lands at
 * 3.52 - 3.68:1 here.
 *
 * Against that track the thumb's `--color-action-text` measures 3.77 - 4.63:1;
 * `--color-foreground` fails at 2.48:1 in Nord Aurora. The thumb keeping one colour across both
 * states is also correct switch semantics: the TRACK carries the state and the thumb carries the
 * position.
 */
const track = cva(
  'relative rounded-full transition-colors duration-200 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-background-secondary)]',
  {
    variants: {
      size: { sm: 'w-7 h-4', md: 'w-9 h-5' },
      checked: { true: 'bg-primary', false: 'bg-[var(--color-border-control)]' }
    },
    defaultVariants: { size: 'md', checked: false }
  }
);

const thumb = cva(
  'absolute top-0.5 left-0.5 rounded-full bg-[var(--color-action-text)] transition-transform duration-200 shadow-[0_1px_2px_rgba(0,0,0,0.2)]',
  {
    variants: {
      size: { sm: 'w-3 h-3', md: 'w-4 h-4' },
      checked: { true: '', false: 'translate-x-0' }
    },
    compoundVariants: [
      { size: 'sm', checked: true, class: 'translate-x-3' },
      { size: 'md', checked: true, class: 'translate-x-4' }
    ],
    defaultVariants: { size: 'md', checked: false }
  }
);

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  label,
  description,
  ariaLabel,
  disabled = false,
  focusableWhenDisabled = false,
  describedBy,
  size = 'md',
  className,
  'data-testid': dataTestId
}) => {
  return (
    <label
      className={cn(
        'flex items-center gap-3',
        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
        className
      )}
      data-testid={dataTestId}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label === undefined ? ariaLabel : undefined}
        aria-describedby={describedBy}
        aria-disabled={disabled && focusableWhenDisabled ? true : undefined}
        disabled={disabled && !focusableWhenDisabled}
        onClick={(e) => {
          e.preventDefault();
          if (!disabled) onChange(!checked);
        }}
        className={track({ size, checked })}
      >
        <div className={thumb({ size, checked })} />
      </button>
      {(label || description) && (
        <div className="flex-1 select-none">
          {label && (
            <span className="text-sm font-medium block leading-tight text-foreground">{label}</span>
          )}
          {description && (
            <span className="text-xs block mt-0.5 leading-snug text-foreground-tertiary">
              {description}
            </span>
          )}
        </div>
      )}
    </label>
  );
};
