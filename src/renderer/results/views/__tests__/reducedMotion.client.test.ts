import { chartOptionForMotion, prefersReducedMotion } from '@renderer/results/views/reducedMotion';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Stubs the system's motion setting, as `matchMedia` reports it. */
function systemAsksForReducedMotion(reduce: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a chart under reduced motion', () => {
  it('draws in place when the system asks for reduced motion', () => {
    systemAsksForReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(chartOptionForMotion({ animation: true, series: [] })).toEqual({
      animation: false,
      series: []
    });
  });

  it('keeps the option as it is otherwise', () => {
    systemAsksForReducedMotion(false);
    const option = { animation: true, series: [] };
    expect(chartOptionForMotion(option)).toBe(option);
  });

  it('passes a missing option through', () => {
    systemAsksForReducedMotion(true);
    expect(chartOptionForMotion(undefined)).toBeUndefined();
  });
});
