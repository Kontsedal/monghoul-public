/**
 * The measured width of each part of the user-management toolbar row, and the width at which each
 * part is dropped, as `queryToolbar.widths.ts` does: the parts present differ per capability mode
 * (an Atlas cluster without keys adds a chip and a button), so no constant breakpoint fits.
 *
 * Fixed chrome (the Users and Roles switch, the capability chip, the Atlas button, the create
 * button, Refresh) costs what it costs. The search field is elastic (`flex-1`, `min-width` 0) and
 * the row is `nowrap`, so the field absorbs the squeeze instead of the row wrapping.
 *
 * The numbers are a floor measured in a browser; `userManagement.widths.client.test.ts` and `bun run
 * layout:check` fail when a padding change moves them.
 */

/** One measured part, in CSS pixels. */
const W = {
  /** The Users/Roles `SegmentedGroup`. It is `shrink-0` and never gives way: it is navigation. */
  viewSwitch: 84.6,
  /**
   * The capability chip, at its widest label — `read-only · atlas`. `no auth` is 69.5 and
   * `read-only · self` is 104, so the budget charges the worst case rather than guessing which
   * mode is showing.
   */
  capabilityChip: 110,
  /** `atlas · shop-prod`. The cluster name is the variable part, so this is the measured example. */
  atlasManaged: 113,
  /** `Connect Atlas API keys`, the widest control in the row. */
  atlasConnect: 139,
  /** `New User` is 77.2 and `New Role` 76.4. */
  createButton: 78,
  /**
   * Any of the three above with its label removed, keeping its icon and its padding. All three
   * measured 31, which is what happens when the only variable was the word.
   */
  iconOnly: 31,
  /** Refresh, the whole right group. It is already an icon. */
  refresh: 24,
  /**
   * The narrowest the search field can be and still show `Filter users…` (58.3px of text, 24px of
   * icon padding, 6px right padding, 1px edges).
   */
  searchReadable: 92,
  /** `gap-x-2` between the row's own children. */
  gap: 8,
  /** `px-2`, both sides. */
  padding: 16
} as const;

/** What the row is holding right now. Every field comes from the capability the view already has. */
export interface ToolbarParts {
  /** The degraded-mode chip: `self-only`, `atlas-readonly` and `auth-disabled` have one. */
  capabilityChip: boolean;
  /** The `atlas · <cluster>` button, in `atlas-managed` only. */
  atlasManaged: boolean;
  /** `Connect Atlas API keys`, in `atlas-readonly` only. */
  atlasConnect: boolean;
  /** New User or New Role, whichever view is showing and only when permitted. */
  createButton: boolean;
}

/**
 * How much the row sheds, in order, as it narrows.
 *
 * Ordered by what each step COSTS THE READER, cheapest first. A button's label goes before a
 * status chip's word, because a button keeps its icon and gains a `title` while the chip's word
 * is the only thing naming WHICH degraded mode this is — its glyph says severity and nothing
 * else. Nothing is ever unmounted: `guides/ui-guide.md` principle 9.
 */
export type ToolbarTier = 'full' | 'noButtonLabels' | 'noChipLabel';

const TIERS: ToolbarTier[] = ['full', 'noButtonLabels', 'noChipLabel'];

const rank = (tier: ToolbarTier): number => TIERS.indexOf(tier);

/** Sum a list of widths with `gap` between each pair. Empty is 0, one item costs no gap. */
const withGaps = (widths: number[], gap: number): number =>
  widths.length === 0 ? 0 : widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);

/**
 * The width the row needs to hold its parts at a given tier, with the search field still READABLE.
 *
 * Readable, not squeezed flat: measuring each tier with the elastic item at its structural floor
 * would change a tier only once the row was about to overflow.
 */
export function widthNeeded(parts: ToolbarParts, tier: ToolbarTier): number {
  const step = rank(tier);
  const buttonLabels = step < rank('noButtonLabels');
  const chipLabel = step < rank('noChipLabel');

  const row: number[] = [W.viewSwitch];
  if (parts.capabilityChip) row.push(chipLabel ? W.capabilityChip : W.iconOnly);
  if (parts.atlasManaged) row.push(buttonLabels ? W.atlasManaged : W.iconOnly);
  if (parts.atlasConnect) row.push(buttonLabels ? W.atlasConnect : W.iconOnly);
  row.push(W.searchReadable);
  if (parts.createButton) row.push(buttonLabels ? W.createButton : W.iconOnly);
  row.push(W.refresh);

  return withGaps(row, W.gap) + W.padding;
}

/**
 * ±10px, the same dead band `useContainerWidth` uses, so a panel dragged along a threshold does
 * not flicker. Applied to the step DOWN only: a row that has shed a part keeps it off until the
 * width clears the threshold by the band.
 */
const DEAD_BAND = 10;

/**
 * The richest tier this width can hold.
 *
 * `previous` is what the row is showing now, and it exists only for the dead band. Pass it back on
 * every call and a width hovering on a threshold stays put.
 */
export function fitToolbar(
  width: number,
  parts: ToolbarParts,
  previous: ToolbarTier = 'full'
): ToolbarTier {
  // Before the first measurement lands there is no width, and guessing narrow would flash the
  // stripped row on every mount.
  if (width <= 0) return 'full';

  for (const tier of TIERS) {
    const needed = widthNeeded(parts, tier);
    const threshold = rank(tier) < rank(previous) ? needed + DEAD_BAND : needed;
    if (width >= threshold) return tier;
  }
  return 'noChipLabel';
}

/**
 * The width below which the tab shows a summary instead of its table. Two things must survive: the
 * stripped toolbar of the widest mode (an Atlas cluster with no keys needs 311px at `noChipLabel`,
 * which `userManagement.widths.client.test.ts` checks against this floor), and the table's name and roles
 * columns (a role chip like `readWrite@shop` is 103px and cannot wrap, so the two cells need about
 * 250px). So 320px. Below it the tab shows what it is
 * (`decisions/no-width-may-break-the-content.md`).
 */
export const TOO_NARROW_FOR_TABLE = 320;
