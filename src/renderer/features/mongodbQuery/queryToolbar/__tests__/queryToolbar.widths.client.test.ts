import {
  fitToolbar,
  type ToolbarParts,
  type ToolbarTier,
  widthNeeded
} from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.widths';
import { describe, expect, it } from 'vitest';

/**
 * The query toolbar's break points, which are ADDED UP from the parts in the row rather than
 * written down. A constant knows nothing about a variable part, such as the READ-PREFERENCE
 * dropdown that appears only on a replica set, and the right-hand group then drops onto a second
 * line at a width no constant has heard of.
 *
 * **What this file cannot check**: that the numbers in `W` still match the rendered buttons.
 * They were measured in a real browser and a padding change moves them. `bun run layout:check`
 * and a CDP probe over `Query Tab/Table View` are what answer that.
 */

const FULL: ToolbarParts = {
  explain: true,
  selectors: true,
  dateHelper: true,
  builder: true,
  favorites: true,
  replicaSelector: false,
  savedFavorite: false
};

const TIERS: ToolbarTier[] = [
  'full',
  'noLabels',
  'noDropdownIcons',
  'noDateHelper',
  'noDividers',
  'noSelectors'
];

describe('the query toolbar’s width budget', () => {
  /**
   * The correction a user reported, and the reason the numbers moved.
   *
   * The first version measured every tier with the dropdowns at their STRUCTURAL floor, 45px, so
   * a tier changed only when the row was about to overflow. Between comfortable and that floor
   * the dropdowns absorbed everything and the labels — the cheapest thing on the row — survived.
   * The screenshot was `Run`, `Explain` and `Builder` in full beside a connection dropdown
   * reduced to a dot and a chevron.
   */
  it('sheds the labels before it grinds a name down to nothing', () => {
    const replica = { ...FULL, replicaSelector: true };
    // A width that cannot hold the full row with readable dropdowns must shed something, and the
    // first thing it sheds is a label, not the name.
    const tooNarrowForFull = widthNeeded(replica, 'full') - 1;
    expect(fitToolbar(tooNarrowForFull, replica)).toBe('noLabels');
  });

  it('costs less at every step down', () => {
    // The ORDER is the promise: each tier sheds something, so each needs strictly less room. A
    // tier that cost more than the one above it would make the row oscillate.
    const widths = TIERS.map((t) => widthNeeded(FULL, t));
    for (let i = 1; i < widths.length; i++) {
      expect(widths[i], `${TIERS[i]} vs ${TIERS[i - 1]}`).toBeLessThan(widths[i - 1]!);
    }
  });

  /** The defect this replaced a constant for. */
  it('charges for the read-preference dropdown, which only a replica set has', () => {
    const replica = { ...FULL, replicaSelector: true };
    expect(widthNeeded(replica, 'full')).toBeGreaterThan(widthNeeded(FULL, 'full'));
    // A width that holds the row WITHOUT the third dropdown does not hold it with one, and the
    // old constants could not express that at all.
    const between = widthNeeded(FULL, 'full') + 1;
    expect(fitToolbar(between, FULL)).toBe('full');
    expect(fitToolbar(between, replica)).not.toBe('full');
  });

  it("charges for a SQL draft's schema dropdown as for the read preference", () => {
    const schema = { ...FULL, schemaSelector: true };
    const replica = { ...FULL, replicaSelector: true };
    expect(widthNeeded(schema, 'full')).toBe(widthNeeded(replica, 'full'));
    // With no selectors on the row, it costs nothing.
    expect(widthNeeded(schema, 'noSelectors')).toBe(widthNeeded(FULL, 'noSelectors'));
  });

  it("charges for the chevron joined to a SQL draft's Run, labelled or not", () => {
    const menu = { ...FULL, runMenu: true };
    // No gap: the chevron is part of Run's box.
    expect(widthNeeded(menu, 'full') - widthNeeded(FULL, 'full')).toBe(16);
    expect(widthNeeded(menu, 'noLabels') - widthNeeded(FULL, 'noLabels')).toBe(16);
  });

  it('charges for the second bookmark button a saved favourite adds', () => {
    const saved = { ...FULL, savedFavorite: true };
    expect(widthNeeded(saved, 'full')).toBeGreaterThan(widthNeeded(FULL, 'full'));
  });

  /** A hidden part costs nothing, which is what makes the debloater and the budget agree. */
  it.each([
    ['explain', { explain: false }],
    ['selectors', { selectors: false }],
    ['dateHelper', { dateHelper: false }],
    ['builder', { builder: false }],
    ['favorites', { favorites: false }]
  ])('charges nothing for %s when the debloater has hidden it', (_name, off) => {
    expect(widthNeeded({ ...FULL, ...off }, 'full')).toBeLessThan(widthNeeded(FULL, 'full'));
  });

  it('picks the richest tier the width can hold', () => {
    for (const tier of TIERS) {
      const needed = widthNeeded(FULL, tier);
      expect(fitToolbar(needed, FULL, tier)).toBe(tier);
      // One pixel under and it has to shed the next thing.
      if (tier !== 'noSelectors') {
        expect(TIERS.indexOf(fitToolbar(needed - 1, FULL, tier))).toBeGreaterThan(
          TIERS.indexOf(tier)
        );
      }
    }
  });

  /**
   * Before the first measurement lands `width` is 0, and guessing narrow would flash a stripped
   * row on every mount.
   */
  it('shows everything until a width has actually been measured', () => {
    expect(fitToolbar(0, FULL)).toBe('full');
    expect(fitToolbar(-1, FULL)).toBe('full');
  });

  /**
   * The dead band, and it is asymmetric on purpose: a row narrowing sheds AT the threshold, and
   * has to clear it by 10px to take the part back. A panel dragged along the boundary otherwise
   * flickers, which is what `useContainerWidth` already guards its own boolean against.
   */
  it('does not flicker at a threshold', () => {
    const needed = widthNeeded(FULL, 'full');
    // Coming down: sheds exactly at the threshold.
    expect(fitToolbar(needed - 1, FULL, 'full')).not.toBe('full');
    // Going back up: one pixel over is not enough, ten is.
    expect(fitToolbar(needed + 1, FULL, 'noLabels')).not.toBe('full');
    expect(fitToolbar(needed + 10, FULL, 'noLabels')).toBe('full');
  });
});
