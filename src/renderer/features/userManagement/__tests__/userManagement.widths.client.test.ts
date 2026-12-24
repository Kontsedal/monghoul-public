import {
  fitToolbar,
  TOO_NARROW_FOR_TABLE,
  type ToolbarParts,
  type ToolbarTier,
  widthNeeded
} from '@renderer/features/userManagement/userManagement.widths';
import { describe, expect, it } from 'vitest';

/**
 * The user-management toolbar's break points, ADDED UP from the parts in the row.
 *
 * A `flex-wrap` row with no break point grows a line at a width that depends on the parts, which
 * differ per capability mode: measured over the six `Tab Views/User Management*` scenes, from
 * **300px to 540px**, and `User Management Atlas Readonly` reached **four lines, 117px**, at 280px.
 * A constant cannot express that.
 *
 * **What this file cannot check**: that the numbers in `W` still match the rendered controls.
 * They were measured in a real browser and a padding change moves them. `bun run layout:check`
 * and a CDP probe over these scenes are what answer that.
 */

/** Nothing but the always-present parts: the switch, the search field and Refresh. */
const PLAIN: ToolbarParts = {
  capabilityChip: false,
  atlasManaged: false,
  atlasConnect: false,
  createButton: true
};

/** The widest mode there is: a status chip AND a call-to-action, with no create button. */
const ATLAS_READONLY: ToolbarParts = {
  capabilityChip: true,
  atlasManaged: false,
  atlasConnect: true,
  createButton: false
};

const TIERS: ToolbarTier[] = ['full', 'noButtonLabels', 'noChipLabel'];

describe('the user-management toolbar’s width budget', () => {
  it('costs less at every step down', () => {
    // The ORDER is the promise: each tier sheds something, so each needs strictly less room. A
    // tier costing more than the one above it would make the row oscillate.
    const widths = TIERS.map((t) => widthNeeded(ATLAS_READONLY, t));
    for (let i = 1; i < widths.length; i++) {
      expect(widths[i], `${TIERS[i]} vs ${TIERS[i - 1]}`).toBeLessThan(widths[i - 1]!);
    }
  });

  it('charges for the parts a capability mode adds, which is what a constant could not', () => {
    // The defect this replaces: one number for a row whose contents change per mode. Atlas
    // read-only carries two controls no other mode has, and measured 540px against the base
    // scene's 300px before the row would wrap.
    expect(widthNeeded(ATLAS_READONLY, 'full')).toBeGreaterThan(widthNeeded(PLAIN, 'full'));
    const between = widthNeeded(PLAIN, 'full') + 1;
    expect(fitToolbar(between, PLAIN)).toBe('full');
    expect(fitToolbar(between, ATLAS_READONLY)).not.toBe('full');
  });

  it.each([
    ['the capability chip', { capabilityChip: true }],
    ['the Atlas button', { atlasManaged: true }],
    ['the Atlas call to action', { atlasConnect: true }]
  ])('charges for %s when the mode has one', (_name, on) => {
    const bare = { ...PLAIN, createButton: false };
    expect(widthNeeded({ ...bare, ...on }, 'full')).toBeGreaterThan(widthNeeded(bare, 'full'));
  });

  it('charges nothing for a create button a read-only mode does not draw', () => {
    expect(widthNeeded({ ...PLAIN, createButton: false }, 'full')).toBeLessThan(
      widthNeeded(PLAIN, 'full')
    );
  });

  /**
   * The correction the query toolbar shipped wrong once, kept here as an assertion rather than a
   * sentence. Every tier is priced with the search field READABLE, so the row sheds a word before
   * the field a user types into stops being a field. Left to itself that field shrinks to 39.6px,
   * which is nine pixels of text behind thirty of padding.
   */
  it('sheds a label before it grinds the search field down', () => {
    const tooNarrowForFull = widthNeeded(ATLAS_READONLY, 'full') - 1;
    expect(fitToolbar(tooNarrowForFull, ATLAS_READONLY)).toBe('noButtonLabels');
  });

  it('picks the richest tier the width can hold', () => {
    for (const tier of TIERS) {
      const needed = widthNeeded(ATLAS_READONLY, tier);
      expect(fitToolbar(needed, ATLAS_READONLY, tier)).toBe(tier);
      if (tier !== 'noChipLabel') {
        expect(TIERS.indexOf(fitToolbar(needed - 1, ATLAS_READONLY, tier))).toBeGreaterThan(
          TIERS.indexOf(tier)
        );
      }
    }
  });

  it('shows everything until a width has actually been measured', () => {
    // Before the first measurement `width` is 0, and guessing narrow would flash a stripped row
    // on every mount.
    expect(fitToolbar(0, ATLAS_READONLY)).toBe('full');
    expect(fitToolbar(-1, ATLAS_READONLY)).toBe('full');
  });

  it('does not flicker at a threshold', () => {
    const needed = widthNeeded(ATLAS_READONLY, 'full');
    expect(fitToolbar(needed - 1, ATLAS_READONLY, 'full')).not.toBe('full');
    // Going back up: one pixel over is not enough, ten is.
    expect(fitToolbar(needed + 1, ATLAS_READONLY, 'noButtonLabels')).not.toBe('full');
    expect(fitToolbar(needed + 10, ATLAS_READONLY, 'noButtonLabels')).toBe('full');
  });
});

/**
 * The floor and the toolbar have to agree, or the summary state arrives with a row that already
 * overflows. This is the half of `TOO_NARROW_FOR_TABLE`'s derivation a test can hold; the other
 * half is the table's own two columns, which needs a browser.
 */
describe('the floor clears the stripped toolbar', () => {
  it('holds the widest mode at its last tier', () => {
    const stripped = widthNeeded(ATLAS_READONLY, 'noChipLabel');
    expect(stripped).toBeLessThanOrEqual(TOO_NARROW_FOR_TABLE);
    // And it is not wildly above it either: a floor far past what the row needs would send the
    // tab to its summary while the table was still working.
    expect(TOO_NARROW_FOR_TABLE - stripped).toBeLessThan(60);
  });

  it('sits above the two floors that answer a smaller question', () => {
    // The query tab and the cluster monitor both stop at 260px, where an editor can still name a
    // collection. A table of names and chips needs more, and saying so here keeps the number from
    // being copied across as if the content were the same.
    expect(TOO_NARROW_FOR_TABLE).toBeGreaterThan(260);
  });
});
