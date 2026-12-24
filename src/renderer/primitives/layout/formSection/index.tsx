import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { useId } from 'react';
import type { IconType } from 'react-icons';
import { FormFieldErrorIdProvider, FormFieldLabelIdProvider } from './formFieldContext';

interface FormSectionProps {
  title: string;
  icon?: IconType;
  iconColor?: string;
  children: React.ReactNode;
  className?: string;
  variant?: 'default' | 'outlined' | 'subtle';
  /** Marks the section so a test or a screenshot scene can find it. */
  testId?: string;
}

const section = cva('rounded-lg p-3', {
  variants: {
    variant: {
      default: 'bg-background-secondary border border-border',
      outlined: 'border border-border',
      subtle: 'bg-background-secondary'
    }
  },
  defaultVariants: { variant: 'default' }
});

export const FormSection: React.FC<FormSectionProps> = ({
  title,
  icon: Icon,
  iconColor,
  children,
  className,
  variant = 'default',
  testId
}) => {
  // `iconColor` accepts either a utility class ("text-…") or a raw CSS color.
  const iconIsClass = iconColor?.startsWith('text-');

  return (
    <div className={cn(section({ variant }), className)} data-testid={testId}>
      <div className="flex items-center gap-2 mb-2.5">
        {Icon && (
          /*
           * The icon is decoration: 13px on `--color-foreground-tertiary`, reading as one heading
           * with its label. A primary colour on every section header would dilute the places
           * primary means something (`ui-guide.md`). `iconColor` is for a warning or an error.
           */
          <Icon
            size={13}
            className={iconIsClass ? iconColor : iconColor ? undefined : 'text-foreground-tertiary'}
            style={iconColor && !iconIsClass ? { color: iconColor } : undefined}
          />
        )}
        {/* The house micro-label: small mono capitals with no added tracking. */}
        <h3 className="text-10 font-mono uppercase text-foreground-secondary">{title}</h3>
      </div>
      <div className="space-y-2.5">{children}</div>
    </div>
  );
};

interface FormFieldProps {
  label?: string;
  description?: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
  className?: string;
  inline?: boolean;
}

export const FormField: React.FC<FormFieldProps> = ({
  label,
  description,
  required,
  error,
  children,
  className,
  inline = false
}) => {
  const labelId = useId();
  // A caption rather than a <label>: `children` is arbitrary — a primitive, a raw
  // <textarea>, a row of checkboxes, a group of buttons — so there is no single
  // control an htmlFor could name, and one pointing at a missing id names nothing.
  // The wrapper carries role="group" + aria-labelledby instead, which is valid for
  // every one of those shapes. The control inside takes the same label id from the
  // provider below, so it has a name too (`formFieldContext.ts`).
  //
  // The star is for the eye. A screen reader reads "(required)" in its place, because the
  // label is the control's name and "Host star" says less than "Host (required)".
  const labelNode = label && (
    <span
      id={labelId}
      className={cn(
        'text-xs font-medium text-foreground-tertiary',
        inline ? 'min-w-[100px]' : 'block mb-1.5'
      )}
    >
      {label}
      {required && (
        <>
          <span aria-hidden="true" className="ml-0.5 text-error">
            *
          </span>
          <span className="sr-only"> (required)</span>
        </>
      )}
    </span>
  );
  const groupProps = label ? { role: 'group', 'aria-labelledby': labelId } : {};
  // The message has an id, and `Input` and `Textarea` inside take it as `aria-describedby`
  // through the provider below, so a screen reader reads the error with the field.
  const errorId = useId();
  const errorNode = error && (
    <p id={errorId} className="mt-1 text-xs text-error">
      {error}
    </p>
  );
  const control = (
    <FormFieldLabelIdProvider value={label ? labelId : undefined}>
      <FormFieldErrorIdProvider value={error ? errorId : undefined}>
        {children}
      </FormFieldErrorIdProvider>
    </FormFieldLabelIdProvider>
  );
  const descriptionNode = description && !error && (
    <p className="mt-0.5 text-xs text-foreground-tertiary">{description}</p>
  );

  if (inline) {
    // Below the modal floor the label goes above its input, as a field that is not
    // inline draws it, and the input takes the full width. That is for a modal that uses an inline
    // field.
    return (
      <div
        className={cn(
          'flex items-center gap-3 @max-modal-floor/modal:flex-col @max-modal-floor/modal:items-stretch @max-modal-floor/modal:gap-1.5',
          className
        )}
        {...groupProps}
      >
        {labelNode}
        <div className="flex-1 min-w-0">
          {control}
          {errorNode}
          {descriptionNode}
        </div>
      </div>
    );
  }

  return (
    <div className={className} {...groupProps}>
      {labelNode}
      {control}
      {errorNode}
      {descriptionNode}
    </div>
  );
};

interface FormGridProps {
  children: React.ReactNode;
  cols?: 1 | 2 | 3;
  className?: string;
}

export const FormGrid: React.FC<FormGridProps> = ({ children, cols = 2, className = '' }) => {
  const colsClass = {
    1: 'grid-cols-1',
    2: 'grid-cols-1 md:grid-cols-2',
    3: 'grid-cols-1 md:grid-cols-3'
  };

  return <div className={`grid ${colsClass[cols]} gap-2.5 ${className}`}>{children}</div>;
};

interface FormRowProps {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  'data-testid'?: string;
}

/**
 * Controls side by side on one line: one or more fields, and the small controls that belong to
 * them (a sort toggle, a remove button).
 *
 * Below the modal floor the row wraps. Each `FormRowField` takes a line of its own at the
 * full width, and the small controls go on the line under the fields. A row of two fields is two
 * stacked fields there. Outside a modal there is no `modal` container, so the row never wraps.
 */
export const FormRow: React.FC<FormRowProps> = ({
  children,
  className,
  style,
  'data-testid': testId
}) => (
  <div
    className={cn('flex items-center gap-1.5 @max-modal-floor/modal:flex-wrap', className)}
    style={style}
    data-testid={testId}
  >
    {children}
  </div>
);

/** A field in a `FormRow`. It takes the room the small controls leave, and a full line below the floor. */
export const FormRowField: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex-1 min-w-0 @max-modal-floor/modal:basis-full @max-modal-floor/modal:order-first">
    {children}
  </div>
);
