import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The stacking order is a named scale, and this test stops it from becoming loose numbers.
 *
 * With hand-picked z-index values the order is real and unwritten, so the only way to place a new
 * surface is to grep for the largest one and add a nine. That leads to bugs such as a toast that
 * covers the TipBar and takes its dismiss control with it, or a portalled dropdown painted under
 * the popover that owns it.
 *
 * Nothing mechanical can see either one. happy-dom computes no styles, so a rendered test cannot
 * compare two z-index values, and a screenshot only answers about the surfaces that happen to be
 * open at once. So the guard reads the scale, and it holds four claims: the list of names, that the
 * values ascend in the order they are written, that the steps leave room for a derived value, and
 * that `Select`'s fallback copy still matches. `bun run lint:tokens` holds the fifth over the whole
 * renderer: no literal over 1000 has come back.
 */

const CSS = 'src/renderer/assets/main.css';

/** The scale, in the order `main.css` declares it. */
function scale(): Array<[string, number]> {
  const css = readFileSync(CSS, 'utf8');
  const levels: Array<[string, number]> = [];
  for (const match of css.matchAll(/^\s*--z-([a-z-]+):\s*(\d+);/gm)) {
    levels.push([match[1] as string, Number(match[2])]);
  }
  return levels;
}

describe('the z-index scale', () => {
  it('names at least the surfaces the app actually has', () => {
    const names = scale().map(([name]) => name);
    expect(names).toEqual([
      'fullscreen',
      'modal',
      'modal-top',
      'command-palette',
      'tip',
      'popover',
      'overlay',
      'toast',
      'menu',
      'submenu',
      'loader',
      'dropdown',
      'tooltip'
    ]);
  });

  /**
   * The ordering claim. A scale whose numbers do not ascend in the order the comment lists them
   * is a scale that says one thing and does another, which is the state this replaced.
   */
  it('ascends, in the order it is written', () => {
    const levels = scale();
    for (let i = 1; i < levels.length; i++) {
      const [prevName, prev] = levels[i - 1] as [string, number];
      const [name, value] = levels[i] as [string, number];
      expect(value, `--z-${name} must sit above --z-${prevName}`).toBeGreaterThan(prev);
    }
  });

  /**
   * The steps are 10 apart because `dropdownZIndexFor` derives a value as "one above the highest
   * ancestor". A step of 1 would put a derived child on top of the next level instead of inside
   * its parent's band.
   */
  it('leaves room between the steps for a derived value', () => {
    const levels = scale();
    for (let i = 1; i < levels.length; i++) {
      const [, prev] = levels[i - 1] as [string, number];
      const [name, value] = levels[i] as [string, number];
      expect(value - prev, `--z-${name} is too close to the level below it`).toBeGreaterThanOrEqual(
        10
      );
    }
  });

  /**
   * The parity claim. `Select` is the one site that does arithmetic on a level, so it reads
   * `--z-dropdown` at runtime and falls back to a constant for happy-dom, which computes no
   * styles. The fallback is a second copy of a number, so it is checked against the first.
   */
  it('is what the Select dropdown falls back to', () => {
    const source = readFileSync(
      'src/renderer/primitives/form/select/useDropdownPosition.ts',
      'utf8'
    );
    const fallback = source.match(/const Z_DROPDOWN_FALLBACK = (\d+);/);
    expect(fallback, 'Z_DROPDOWN_FALLBACK is gone or renamed').not.toBeNull();
    const dropdown = scale().find(([name]) => name === 'dropdown');
    expect(Number(fallback?.[1])).toBe(dropdown?.[1]);
  });
});
