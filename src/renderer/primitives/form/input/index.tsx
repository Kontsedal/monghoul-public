import {
  useFormFieldErrorId,
  useFormFieldLabelledBy
} from '@renderer/primitives/layout/formSection/formFieldContext';
import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { useId, useRef } from 'react';
import { FIELD_STATUS_VARIANTS, FIELD_SURFACE, fieldStatus } from '../fieldSurface';

type InputSize = 'xs' | 'sm' | 'md';

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  /**
   * The border half of `error`, without a second copy of the message.
   *
   * For a field inside a `FormField`, which renders the message ITSELF. Without this the field
   * the caption is about would look exactly like the fields it is not. `Textarea` has the same
   * prop for the same reason.
   */
  invalid?: boolean;
  /**
   * A green border for a value the app has ACCEPTED — a well-formed hex colour, a key that
   * parses. Distinct from "not wrong": most fields never want it, and `error` beats it.
   */
  valid?: boolean;
  /**
   * Classes for the wrapper, which is where a width belongs. `className` reaches only the field, so
   * `className="w-24"` leaves the `w-full` wrapper claiming the row and pushes what follows to the
   * far edge. Size a field with `wrapperClassName="w-24 shrink-0"`; `cn()` replaces `w-full`.
   */
  wrapperClassName?: string;
  inputSize?: InputSize;
}

/*
 * Every size matches `Select`'s size of the same name (height, padding, type size, corner and
 * border), because the two sit in the same row constantly.
 *
 * A disabled input is not a faded one: opacity would fade the value you may need to read. It drops
 * to a muted surface and a tertiary value and keeps its border, as `Button` argues.
 */
/*
 * A field that looks wrong says so: `error` and `invalid` set `aria-invalid`, and the error `<p>`
 * is the field's `aria-describedby`, because a red border alone is colour only (WCAG 1.4.1).
 * `aria-invalid` is `undefined` rather than `"false"` when fine. Both sit before the `{...props}`
 * spread, so a caller can override them.
 */
const input = cva(FIELD_SURFACE, {
  variants: {
    // One family for the ladder — `text-10`/`text-12` are derived from the theme base while
    // `text-xs`/`text-sm` are independent theme fields, so the two agree only at the stock
    // 14px and a ladder cannot mix them. `md` is 12px, as the `md` Button every import, export,
    // connection and user form puts beside it.
    inputSize: { xs: 'h-6 px-1.5 text-10', sm: 'h-7 px-2 text-10', md: 'h-9 px-3 text-12' },
    status: FIELD_STATUS_VARIANTS
  },
  defaultVariants: { inputSize: 'md', status: 'none' }
});

export const Input: React.FC<InputProps> = ({
  label,
  error,
  invalid = false,
  valid = false,
  className,
  wrapperClassName,
  inputSize = 'md',
  ...props
}) => {
  const generatedId = useId();
  const inputId = props.id ?? generatedId;
  const errorId = `${inputId}-error`;
  // A `FormField` around this field prints its own error. Its id comes from context, and it
  // describes the field whenever this field has no `error` of its own to point at.
  const formFieldErrorId = useFormFieldErrorId();
  // The `FormField` around this field names it with its label, unless the caller named it.
  const inputRef = useRef<HTMLInputElement>(null);
  const formFieldLabelledBy = useFormFieldLabelledBy(
    inputRef,
    !!label || props['aria-label'] !== undefined || props['aria-labelledby'] !== undefined
  );
  return (
    <div className={cn('w-full', wrapperClassName)}>
      {label && (
        <label
          htmlFor={inputId}
          /* `tertiary`, the tier `FormField` and `Select` both put a field label on, so an
             `Input` with its own `label` prop matches the label one row up. */
          className="block text-xs font-medium mb-1.5 text-foreground-tertiary"
        >
          {label}
        </label>
      )}
      <input
        className={cn(
          input({ inputSize, status: fieldStatus(!!error || invalid, valid) }),
          className
        )}
        aria-invalid={error || invalid ? true : undefined}
        aria-describedby={error ? errorId : formFieldErrorId}
        aria-labelledby={formFieldLabelledBy}
        // A field here holds a query, a host or a name, so the webview's list of past entries
        // only covers the field. A caller that wants it passes its own `autoComplete`.
        autoComplete="off"
        {...props}
        ref={inputRef}
        id={inputId}
      />
      {error && (
        <p id={errorId} className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
};
