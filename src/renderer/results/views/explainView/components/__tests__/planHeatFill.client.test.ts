/**
 * The heat fill of the Time view: the fill of a bar's own part carries the heat in three levels,
 * the part over its children's time stays quiet, and the label on the hot fill takes the ground
 * colour. The contrast of the levels is measured in a browser; this file holds the mapping.
 */
import {
  HEAT_FILL,
  heatBarBackground,
  heatLabelColor,
  ROLE_TOKENS
} from '@renderer/results/views/explainView/components/planTones';
import { describe, expect, it } from 'vitest';

describe('heatBarBackground', () => {
  it('fills a quiet bar with the quiet level of its depth, whole', () => {
    expect(heatBarBackground('cool', 40, 0)).toBe('var(--plan-cool)');
    expect(heatBarBackground('cool', 40, 1)).toBe('var(--plan-cool-2)');
  });

  it("fills a hot bar's own part with the hot level and its children's part with the quiet level", () => {
    const fill = heatBarBackground('hot', 40, 0);
    expect(fill).toBe('linear-gradient(to right, var(--plan-cool) 40%, var(--plan-hot) 40%)');
  });

  it('fills a warm bar with no steps under it with the warm level, whole', () => {
    expect(heatBarBackground('warm', 0, 1)).toBe(
      'linear-gradient(to right, var(--plan-cool-2) 0%, var(--plan-warm) 0%)'
    );
  });

  it('keeps a bar whose own part is empty quiet', () => {
    expect(heatBarBackground('hot', 100, 0)).toBe('var(--plan-cool)');
  });
});

describe('heatLabelColor', () => {
  it('sets the label on a hot own part in the ground colour, else in the text colour', () => {
    expect(heatLabelColor('hot', true)).toBe('var(--plan-hot-label)');
    expect(heatLabelColor('hot', false)).toBe('var(--color-foreground)');
    expect(heatLabelColor('warm', true)).toBe('var(--color-foreground)');
    expect(heatLabelColor('cool', true)).toBe('var(--color-foreground)');
  });
});

describe('one scale across the view', () => {
  it('fills the share bars with the same three levels', () => {
    expect(HEAT_FILL.cool).toContain('var(--plan-cool)');
    expect(HEAT_FILL.warm).toContain('var(--plan-warm)');
    expect(HEAT_FILL.hot).toContain('var(--plan-hot)');
  });

  it('keeps every level neutral: no error, warning or accent colour', () => {
    for (const fill of [ROLE_TOKENS.cool, ROLE_TOKENS.cool2, ROLE_TOKENS.warm, ROLE_TOKENS.hot]) {
      expect(fill).not.toMatch(/--color-(warning|error|primary|accent|success)/);
      expect(fill).toContain('--color-foreground');
    }
  });
});
