import { BADGE_VARIANT_FG, Badge, type BadgeVariant } from '@renderer/primitives/display/badge';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(cleanup);

const VARIANTS = Object.keys(BADGE_VARIANT_FG) as BadgeVariant[];

describe('Badge', () => {
  it('renders its children', () => {
    render(<Badge variant="primary">admin</Badge>);
    expect(screen.getByText('admin')).toBeTruthy();
  });

  it('applies a custom accent color', () => {
    render(<Badge color="#ff0000">custom</Badge>);
    const el = screen.getByText('custom');
    expect(el.style.color).toBe('#ff0000');
  });

  /**
   * The recipe, pinned, because a tinted ground looks correct and measures wrong.
   *
   * A ground of `color-mix(in srgb, <its own token> 14%, …)` moves TOWARD the label: 25 of 72
   * variant-and-theme pairs came out under the 4.5:1 a 10px label needs, worst 3.55:1, and no
   * percentage fixes it (Sandstone tolerates 0% on all five coloured variants).
   * `themeContrast.client.test.ts` measures the RATIOS across every built-in theme; what it cannot see is
   * the component reintroducing a ground of its own, because it reads the token table rather than
   * the render. This case is that half.
   */
  it.each(VARIANTS)('draws %s with an edge and no ground of its own', (variant) => {
    render(<Badge variant={variant}>label</Badge>);
    const el = screen.getByText('label');

    expect(el.style.backgroundColor, `${variant} painted a ground`).toBe('');
    expect(el.style.borderColor).toBe('var(--color-border-control)');
    expect(el.className).toContain('border');
    // `--color-border` is the DIVIDER hairline, 1.23-2.46:1 against its surfaces. A chip standing
    // at control shape takes the solved control edge, the same correction the user-management
    // capability chip took after measuring 1.29:1.
    expect(el.style.borderColor).not.toBe('var(--color-border)');
  });

  it('colours the label from a plain theme token, never a mix', () => {
    // A `color-mix` here would be invisible to `themeContrast.client.test.ts`, which resolves each value
    // to a `ThemeColors` key. Six variants today.
    expect(VARIANTS.length).toBeGreaterThanOrEqual(6);
    for (const variant of VARIANTS) {
      expect(BADGE_VARIANT_FG[variant], variant).toMatch(/^var\(--color-[a-z-]+\)$/);
    }
  });

  it('keeps the mark corner and does not wrap', () => {
    render(<Badge>label</Badge>);
    const el = screen.getByText('label');
    // `guides/ui-guide.md` principle 5: a chip inside a row is the 4px MARK tier.
    expect(el.className).toContain('rounded');
    expect(el.className).not.toContain('rounded-md');
    expect(el.className).not.toContain('rounded-lg');
    expect(el.className).toContain('whitespace-nowrap');
  });
});
