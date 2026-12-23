import {
  useFormFieldErrorId,
  useFormFieldLabelledBy
} from '@renderer/primitives/layout/formSection/formFieldContext';
import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { useId, useRef } from 'react';
import { FIELD_STATUS_VARIANTS, FIELD_SURFACE, fieldStatus } from '../fieldSurface';

type TextareaSize = 'xs' | 'sm' | 'md';

interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  /**
   * The error BORDER without the error message — for a field whose message is already being
   * rendered by the `FormField` around it. Passing `error` there instead would print it twice.
   * `Input` has the same prop.
   */
  invalid?: boolean;
  /** Classes for the WRAPPER, and where a width belongs — see `Input`'s note, which applies here. */
  wrapperClassName?: string;
  textareaSize?: TextareaSize;
}

/*
 * ## THE SURFACE IS `Input`'s, IMPORTED RATHER THAN RESTATED
 *
 * This takes `FIELD_SURFACE` and `FIELD_ERROR_VARIANTS` from `../fieldSurface` instead of copying
 * the class list: a divergence cannot start with a paste that drifts, only with an edit to the
 * shared constant, which changes both controls together.
 *
 * ## WHAT A TEXTAREA NEEDS OF ITS OWN
 *
 * Two things, and only two. Vertical padding in place of `Input`'s fixed height — a textarea is
 * sized by `rows`, so `h-9` would fight it — and `resize-none`, because a resizable corner inside
 * a modal drags the field over the footer. Both are overridable through `className`: `resize-y`
 * wins over the base through `cn()`, for the rare box that should grow.
 *
 * The size names mean the same thing they mean on `Input` and `Select`: the horizontal padding
 * and type size are taken from the size of the same name, so a `md` textarea sits in a form of
 * `md` fields without reading as a different control.
 */
const textarea = cva(cn(FIELD_SURFACE, 'block resize-none'), {
  variants: {
    textareaSize: {
      xs: 'px-1.5 py-1 text-10',
      sm: 'px-2 py-1.5 text-xs',
      md: 'px-3 py-2.5 text-xs'
    },
    status: FIELD_STATUS_VARIANTS
  },
  defaultVariants: { textareaSize: 'md', status: 'none' }
});

export const Textarea: React.FC<TextareaProps> = ({
  label,
  error,
  invalid = false,
  className,
  wrapperClassName,
  textareaSize = 'md',
  ...props
}) => {
  const generatedId = useId();
  const textareaId = props.id ?? generatedId;
  const errorId = `${textareaId}-error`;
  // A `FormField` around this field prints its own error. Its id comes from context, and it
  // describes the field whenever this field has no `error` of its own to point at.
  const formFieldErrorId = useFormFieldErrorId();
  // The `FormField` around this field names it with its label, unless the caller named it.
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const formFieldLabelledBy = useFormFieldLabelledBy(
    textareaRef,
    !!label || props['aria-label'] !== undefined || props['aria-labelledby'] !== undefined
  );
  return (
    <div className={cn('w-full', wrapperClassName)}>
      {label && (
        <label
          htmlFor={textareaId}
          className="block text-xs font-medium mb-1.5 text-foreground-tertiary"
        >
          {label}
        </label>
      )}
      <textarea
        className={cn(
          textarea({ textareaSize, status: fieldStatus(!!error || invalid) }),
          className
        )}
        /* Same contract as `Input`, and the note there explains why both attributes exist. */
        aria-invalid={error || invalid ? true : undefined}
        aria-describedby={error ? errorId : formFieldErrorId}
        aria-labelledby={formFieldLabelledBy}
        autoComplete="off"
        {...props}
        ref={textareaRef}
        id={textareaId}
      />
      {error && (
        <p id={errorId} className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
};
