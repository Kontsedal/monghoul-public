import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { MdCheck, MdError, MdInfo, MdWarning } from 'react-icons/md';

type AlertVariant = 'info' | 'warning' | 'error' | 'success';

interface AlertBoxProps {
  variant?: AlertVariant;
  title?: string;
  /** The type scale of the surface the box stands on. See the note on `alert` below. */
  size?: 'form' | 'panel';
  children: React.ReactNode;
  'data-testid'?: string;
}

/*
 * Body text at `text-xs`, the size of a `FormField` label, so an advisory note never reads louder
 * than the field it advises. `size="panel"` is for a box in the result panel, whose prose is
 * `text-12` (`components/header/resultHeader.tsx`), such as the explain view's Performance Insights.
 */
const alert = cva('p-3 rounded border bg-background-secondary text-foreground-secondary', {
  variants: {
    variant: {
      info: 'border-info',
      warning: 'border-warning',
      error: 'border-error',
      success: 'border-success'
    },
    size: { form: 'text-xs', panel: 'text-12' }
  },
  defaultVariants: { variant: 'info', size: 'form' }
});

// The icon + title take the variant's accent color; the body text stays secondary.
const accentText: Record<AlertVariant, string> = {
  info: 'text-info',
  warning: 'text-warning',
  error: 'text-error',
  success: 'text-success'
};

const variantIcons: Record<
  AlertVariant,
  React.ComponentType<{ size?: number; className?: string }>
> = {
  info: MdInfo,
  warning: MdWarning,
  error: MdError,
  success: MdCheck
};

export const AlertBox: React.FC<AlertBoxProps> = ({
  variant = 'info',
  title,
  size = 'form',
  children,
  'data-testid': dataTestId
}) => {
  const Icon = variantIcons[variant];
  const accent = accentText[variant];

  return (
    /*
     * ONE LAYOUT, WITH OR WITHOUT A TITLE. Every box gets its variant icon, because most of the
     * app's errors and warnings are one sentence with no heading, and the icon is the part that
     * reads at a glance. `title` only decides whether there is a bold lead-in in front of the text.
     */
    <div className={alert({ variant, size })} data-testid={dataTestId}>
      <div className="flex items-start gap-2">
        {/*
         * The icon is centred on the text's first line, not its block: `h-[1lh]` is one line tall
         * at whatever line-height the theme's `--text-xs` resolves to (a fixed `h-4` fits only the
         * stock 14px base). Without `lh` support the height falls back to auto.
         */}
        <span className={cn('shrink-0 flex items-center h-[1lh]', accent)}>
          <Icon size={16} />
        </span>
        <div className="min-w-0 flex-1">
          {title && (
            <>
              <strong className={accent}>{title}</strong>{' '}
            </>
          )}
          {children}
        </div>
      </div>
    </div>
  );
};
