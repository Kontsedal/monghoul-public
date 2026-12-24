import type React from 'react';

export type BadgeVariant = 'neutral' | 'primary' | 'info' | 'success' | 'warning' | 'error';
type BadgeSize = 'xs' | 'sm';

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  size?: BadgeSize;
  /** Render the label in the monospace font (for identifiers like `role@db`). */
  mono?: boolean;
  /** Optional leading icon (a react-icons element). It takes the label's colour. */
  icon?: React.ReactNode;
  /** Override the accent color (hex or CSS var). Colours the label and its icon. */
  color?: string;
  title?: string;
  className?: string;
  /** The chip's `data-testid`. */
  testId?: string;
}

/**
 * The label's colour. The chip has no ground of its own — see the header below.
 */
export const BADGE_VARIANT_FG: Record<BadgeVariant, string> = {
  neutral: 'var(--color-foreground-secondary)',
  primary: 'var(--color-primary)',
  info: 'var(--color-info)',
  success: 'var(--color-success)',
  warning: 'var(--color-warning)',
  error: 'var(--color-error)'
};

const SIZE: Record<BadgeSize, string> = {
  xs: 'text-10 px-1.5 py-0.5 gap-0.5',
  sm: 'text-xs px-2 py-0.5 gap-1'
};

/**
 * A small, theme-aware label chip; colour is a signal, never decoration. It has an edge and no
 * ground: a ground tinted with the label's hue drags the label under 4.5:1, and the status tokens
 * are solved to just clear 4.5:1 on the plain surfaces. Worst cases over twelve themes:
 *
 * | | label | chip |
 * |---|---|---|
 * | hue tint, coloured label | 3.55 | 1.20-1.76 |
 * | neutral ground, coloured label | 3.87 | 1.15-1.45 |
 * | neutral ground, neutral label | 4.53 | 1.15-1.45 |
 * | **an edge, no ground, coloured label** | **4.50** | **3.52-4.36** |
 *
 * The edge is `--color-border-control`, solved per theme to a real boundary; the `--color-border`
 * hairline measures 1.23-2.46:1. `badge.client.test.tsx` pins the ratios.
 */
export const Badge: React.FC<BadgeProps> = ({
  children,
  variant = 'neutral',
  size = 'xs',
  mono = false,
  icon,
  color,
  title,
  className = '',
  testId
}) => {
  const fg = color ?? BADGE_VARIANT_FG[variant];

  return (
    <span
      className={`inline-flex items-center rounded border font-medium whitespace-nowrap ${
        SIZE[size]
      } ${mono ? 'font-mono' : ''} ${className}`}
      style={{ borderColor: 'var(--color-border-control)', color: fg }}
      title={title}
      data-testid={testId}
    >
      {icon}
      {children}
    </span>
  );
};
