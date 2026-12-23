import { cn } from '@renderer/utils/cn';
import { cva, type VariantProps } from 'class-variance-authority';
import type React from 'react';

/*
 * Hover rules are `enabled:`, because `:hover` matches a disabled button and would make it look
 * live.
 */
const button = cva(
  'inline-flex items-center justify-center rounded-md font-medium whitespace-nowrap box-border transition-[color,background-color,border-color,box-shadow,opacity] duration-200 focus:outline-none focus:ring-1 focus:ring-offset-1 active:opacity-80 disabled:opacity-50 disabled:cursor-not-allowed',
  {
    variants: {
      variant: {
        /* Bold, being the one dark-on-saturated variant where weight 500 reads thin at 12px. */
        primary:
          'bg-action text-action-text font-bold border border-transparent enabled:hover:bg-secondary',
        /*
         * `--color-border-control`, as fields use; a disabled edge stays `border-border` (WCAG
         * 1.4.11 exempts it).
         */
        secondary:
          'bg-background-secondary text-foreground border border-[var(--color-border-control)] enabled:hover:bg-hover active:bg-active',
        danger:
          'bg-transparent text-error border border-error enabled:hover:bg-[color-mix(in_srgb,var(--color-error)_15%,transparent)]',
        ghost:
          'bg-transparent text-foreground-tertiary border border-transparent enabled:hover:bg-hover enabled:hover:text-foreground-secondary active:bg-active',
        /* A row's remove control: quiet at rest, red under the pointer. */
        dangerGhost:
          'bg-transparent text-foreground-tertiary border border-transparent enabled:hover:text-error enabled:hover:bg-[color-mix(in_srgb,var(--color-error)_15%,transparent)] active:bg-active',
        /*
         * A band's main action, as a tinted primary: a filled one would outweigh the band's text.
         */
        tint: 'bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-primary font-semibold border border-transparent enabled:hover:bg-[color-mix(in_srgb,var(--color-primary)_22%,transparent)] active:bg-active',
        /* An in-app action written as a link: it takes the line's size, and underlines on hover. */
        link: 'bg-transparent text-primary font-normal border-0 rounded enabled:hover:underline'
      },
      /*
       * Steps never grow upward; `xs` is `text-10` like `Input` and `Select`
       * (`primitiveTypeLadder.client.test.ts`).
       */
      size: {
        /* A band's button, such as a result strip's: 20px in a 28px band. */
        '2xs': 'h-5 min-h-5 px-1.5 text-10 gap-0.5',
        xs: 'h-6 min-h-6 px-1.5 text-10 gap-0.5',
        sm: 'h-7 min-h-7 px-2 text-10 gap-1',
        md: 'h-9 min-h-9 px-3 text-12 gap-1.5'
      },
      /* Only so the compound variants can tell inert from busy; nothing here styles loading. */
      loading: { true: '', false: '' }
    },
    compoundVariants: [
      /*
       * A disabled filled button drops its fill rather than fading, so its label stays readable
       * (about 5:1), as on the MCP card's held Approve. `disabled:opacity-100` cancels the base
       * fade.
       */
      {
        variant: 'primary',
        loading: false,
        className:
          'disabled:opacity-100 disabled:bg-background-secondary disabled:text-foreground-tertiary disabled:border-border disabled:font-medium'
      },
      /* Busy is not inert: a loading primary keeps its fill and only fades the label. */
      { variant: 'primary', loading: true, className: 'disabled:opacity-100' },
      /*
       * A link has no box of its own. Whatever size the caller names, it keeps the text size
       * of the line it sits in and adds no height or padding.
       */
      {
        variant: 'link',
        className: 'h-auto min-h-0 px-0 text-[length:inherit] leading-[inherit] gap-0.5'
      },
      /* A disabled danger button matches the disabled primary, so two inert buttons read alike. */
      {
        variant: 'danger',
        loading: false,
        className: 'disabled:opacity-100 disabled:text-foreground-tertiary disabled:border-border'
      }
    ],
    defaultVariants: { variant: 'primary', size: 'sm', loading: false }
  }
);

interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof button> {
  loading?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  variant,
  size,
  loading = false,
  className,
  children,
  disabled,
  ...props
}) => {
  return (
    <button
      className={cn(button({ variant, size, loading }), className)}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? (
        <>
          <svg
            aria-hidden="true"
            className="animate-spin h-3.5 w-3.5 shrink-0"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
            />
          </svg>
          {/* `inline-flex` keeps the label beside the svg; `gap-[inherit]` takes the size's gap. */}
          <span className="inline-flex items-center gap-[inherit] opacity-75">{children}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
};
