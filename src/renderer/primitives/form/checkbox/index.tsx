import { useFormFieldLabelId } from '@renderer/primitives/layout/formSection/formFieldContext';
import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { MdCheck, MdRemove } from 'react-icons/md';

type CheckboxSize = 'sm' | 'md';

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  /**
   * The accessible name when there is no visible `label` — a checkbox in a row whose text is
   * rendered beside it rather than by this component. Without one, `sr-only` input inside a
   * text-less `<label>` announces as "checkbox, not checked" and nothing else.
   */
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  size?: CheckboxSize;
  indeterminate?: boolean;
  /**
   * Draw the box alone, with no input and no label, for a row of a composite widget that owns
   * the keyboard and says the state itself, such as a tree row with `aria-checked`. A click on
   * the row toggles it; the box is a picture of the state.
   */
  presentational?: boolean;
  'data-testid'?: string;
}

const ICON_SIZE: Record<CheckboxSize, number> = { sm: 12, md: 16 };

/**
 * `peer-focus-visible` is the focus ring, and it has to live here.
 *
 * The real `<input>` is `sr-only`, and `assets/base.css` clears `input:focus-visible { outline:
 * none }` globally, so without it tabbing through a list of these moves focus with NO visible
 * indicator at all (WCAG 2.4.7).
 */
const box = cva(
  'transition-[color,background-color,border-color,box-shadow] duration-200 flex items-center justify-center peer-focus-visible:ring-1 peer-focus-visible:ring-primary peer-focus-visible:ring-offset-0',
  {
    variants: {
      size: {
        sm: 'w-4 h-4 rounded border',
        md: 'w-5 h-5 rounded border-2'
      },
      active: {
        true: 'bg-[color-mix(in_srgb,var(--color-primary)_15%,var(--color-background-secondary))] border-primary',
        false: 'bg-background-secondary border-[var(--color-border-control)]'
      },
      disabled: { true: '', false: 'group-hover:scale-105' }
    },
    // Hover-highlight the border only when idle (not active, not disabled).
    compoundVariants: [{ active: false, disabled: false, class: 'hover:border-border-hover' }],
    defaultVariants: { size: 'md', active: false, disabled: false }
  }
);

export const Checkbox: React.FC<CheckboxProps> = ({
  checked,
  onChange,
  label,
  description,
  ariaLabel,
  disabled = false,
  className,
  size = 'md',
  indeterminate = false,
  presentational = false,
  'data-testid': dataTestId
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const formFieldLabelId = useFormFieldLabelId();
  const isActive = checked || indeterminate;

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  if (presentational) {
    return (
      <span aria-hidden="true" className={cn('flex shrink-0', className)} data-testid={dataTestId}>
        <span className={box({ size, active: isActive, disabled })}>
          {checked ? <MdCheck size={ICON_SIZE[size]} className="text-primary" /> : null}
        </span>
      </span>
    );
  }

  const handleChange = () => {
    if (!disabled) {
      onChange(!checked);
    }
  };

  return (
    <label
      className={cn(
        'flex items-center cursor-pointer group',
        size === 'sm' ? 'gap-2' : 'gap-3',
        disabled && 'opacity-50 cursor-not-allowed',
        className
      )}
      data-testid={dataTestId}
    >
      <div className="relative flex items-center justify-center shrink-0">
        <input
          ref={inputRef}
          type="checkbox"
          checked={checked}
          onChange={handleChange}
          disabled={disabled}
          aria-label={label === undefined ? ariaLabel : undefined}
          // A checkbox with no text of its own takes the label of the `FormField` around it.
          aria-labelledby={
            label === undefined && ariaLabel === undefined ? formFieldLabelId : undefined
          }
          className="sr-only peer"
        />
        <div className={box({ size, active: isActive, disabled })}>
          {indeterminate ? (
            <MdRemove size={ICON_SIZE[size]} className="text-primary" />
          ) : checked ? (
            <MdCheck size={ICON_SIZE[size]} className="text-primary" />
          ) : null}
        </div>
      </div>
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
