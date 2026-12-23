import {
  BADGE_TEXT_TOKEN,
  BADGE_TINT,
  OPERATION_BADGE
} from '@renderer/features/footer/components/currentOperations/operationBadge';
import { compositeOver } from '@renderer/theme/colorMath';
import { contrastRatio } from '@renderer/theme/colors';
import { DEFAULT_THEME_VALUES, getBuiltInThemes } from '@renderer/theme/defaults';
import type { ThemeColors } from '@renderer/theme/types';
import { describe, expect, it } from 'vitest';

/**
 * The footer's verdict badges (Failed, Cancelled, Unknown outcome, Done): 9px bold capitals on
 * their status tint over the popover (`backgroundTertiary`). The word is text, so it needs 4.5:1
 * on that ground; the shape beside it is an icon, so it needs 3:1. Measured on every built-in
 * theme and the fallback, as `themeContrast.client.test.ts` measures the tokens.
 */

const THEMES: Array<{ id: string; colors: ThemeColors }> = [
  { id: 'default (fallback)', colors: DEFAULT_THEME_VALUES.colors as ThemeColors },
  ...getBuiltInThemes().map((t) => ({ id: t.id, colors: t.colors as ThemeColors }))
];

const literal = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error(`expected a literal colour: ${String(value)}`);
  return value;
};
const at = (fg: string, bg: string) => Math.round(contrastRatio(fg, bg) * 100) / 100;
const tokenColor = (colors: ThemeColors, token: string) =>
  literal(colors[token as keyof ThemeColors]);

describe('the verdict badges', () => {
  it('give Unknown outcome and Cancelled different shapes and words', () => {
    expect(OPERATION_BADGE.unknown.icon).not.toBe(OPERATION_BADGE.cancelled.icon);
    expect(OPERATION_BADGE.unknown.label).not.toBe(OPERATION_BADGE.cancelled.label);
  });

  describe.each(THEMES)('$id', ({ colors }) => {
    const ground = literal(colors.backgroundTertiary);
    it.each(Object.entries(OPERATION_BADGE))('%s reads on its tint', (_status, badge) => {
      const status = tokenColor(colors, badge.token);
      const tint = compositeOver(status, BADGE_TINT, ground);
      expect(at(tokenColor(colors, BADGE_TEXT_TOKEN), tint)).toBeGreaterThanOrEqual(4.5);
      expect(at(status, tint)).toBeGreaterThanOrEqual(3);
    });
  });
});
