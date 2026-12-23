/**
 * The exit duration is written in three places, and this stops them drifting apart.
 *
 * `TOAST_EXIT_MS` schedules the removal from React state. `.toast-exit` fades and slides the
 * toast. `.toast-slot` collapses the row so the stack below eases up instead of jumping. All
 * three have to finish together, and nothing mechanical connects them: one is TypeScript, two
 * are CSS, and a screenshot cannot see any of it. If the JS waits longer than the animation, the
 * toast sits fully transparent in its row and the stack holds station through the gap.
 *
 * The same guard shape as `zIndexScale.client.test.ts`: a read of the source, because the thing checked
 * is an agreement between files rather than a behaviour of one.
 */

import { readFileSync } from 'node:fs';
import { TOAST_EXIT_MS } from '@renderer/components/toast';
import { describe, expect, it } from 'vitest';

// Comments out first: a rule named in a comment is no rule.
const CSS = readFileSync('src/renderer/assets/main.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The seconds value of the first `<prop> <n>s` in the rule named by `selector`. */
function seconds(selector: string, prop: 'animation' | 'transition'): number[] {
  const block = CSS.split(selector)[1]?.split('}')[0] ?? '';
  const found = block.match(new RegExp(`${prop}[^;]*`, 'g')) ?? [];
  return found.flatMap((d) => [...d.matchAll(/(\d*\.?\d+)s\b/g)].map((m) => Number(m[1])));
}

describe('the toast exit is one duration in three files', () => {
  it('fades for exactly as long as the JS waits before removing it', () => {
    const [animation] = seconds('.toast-exit {', 'animation');
    expect(animation, '`.toast-exit` is gone or no longer names a duration').toBeDefined();
    expect((animation as number) * 1000).toBe(TOAST_EXIT_MS);
  });

  it('collapses the slot over the same span, so the stack eases instead of snapping', () => {
    const durations = seconds('.toast-slot {', 'transition');
    expect(durations.length, '`.toast-slot` has no transition').toBeGreaterThan(0);
    for (const d of durations) {
      expect(d * 1000, 'every `.toast-slot` transition must match the exit').toBe(TOAST_EXIT_MS);
    }
  });

  /**
   * The reduced-motion branch is a whole second copy of the rules, so it is the one an automated
   * check is most likely to miss.
   */
  it('is switched off entirely under prefers-reduced-motion', () => {
    const blocks = CSS.split('@media (prefers-reduced-motion: reduce)').slice(1);
    const covered = blocks.some(
      (b) => b.includes('.toast-enter') && b.includes('.toast-exit') && b.includes('.toast-slot')
    );
    expect(covered, 'the toast animations need a prefers-reduced-motion rule').toBe(true);
  });
});
