import { cva } from 'class-variance-authority';
import type { FC } from 'react';

/**
 * No 'success': 'primary' resolves to --color-primary, which IS the brand green in every built-in
 * theme, so a `--color-success` variant would render as a near-identical green.
 *
 * A completion state, if one is ever wanted, wants a check and the word 'Complete' — not a hue a
 * fifth of readers cannot separate from the in-progress one.
 */
type ProgressVariant = 'primary' | 'warning' | 'info';

interface ProgressBarProps {
  progress: number;
  description?: string;
  variant?: ProgressVariant;
  compact?: boolean;
}

const container = cva('rounded-lg border', {
  variants: {
    variant: {
      primary:
        'bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]',
      warning:
        'bg-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)]',
      info: 'bg-[color-mix(in_srgb,var(--color-info)_20%,transparent)] border-[color-mix(in_srgb,var(--color-info)_40%,transparent)]'
    },
    compact: { true: 'p-2', false: 'p-3' }
  },
  defaultVariants: { variant: 'primary', compact: false }
});

const accentText: Record<ProgressVariant, string> = {
  primary: 'text-primary',
  warning: 'text-warning',
  info: 'text-info'
};

const accentBar: Record<ProgressVariant, string> = {
  primary: 'bg-primary',
  warning: 'bg-warning',
  info: 'bg-info'
};

export const ProgressBar: FC<ProgressBarProps> = ({
  progress,
  description,
  variant = 'primary',
  compact = false
}) => {
  const percentage = Math.min(100, Math.max(0, Math.round(progress)));

  return (
    <div className={container({ variant, compact })}>
      <div className="flex items-center justify-between mb-1.5">
        <span className={`text-xs font-medium ${accentText[variant]}`}>
          {description || 'Processing...'}
        </span>
        <span className={`text-xs font-semibold ${accentText[variant]}`}>{percentage}%</span>
      </div>
      <div className="w-full rounded-full h-1.5 bg-border">
        <div
          className={`h-1.5 rounded-full transition-[width] motion-reduce:transition-none duration-300 ${accentBar[variant]}`}
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  );
};
