/**
 * Measured widths of the query toolbar's parts and the widths at which each drops. The dropdowns
 * are elastic and the row is `nowrap`. `queryToolbar.widths.client.test.ts` and `layout:check` catch
 * drift.
 */
import { computed, type ReadSignal } from '@kontsedal/olas-core';

/** One measured part, in CSS pixels. */
const W = {
  /** `Run`: icon, gap and label inside `px-1.5`. */
  runFull: 47,
  runIcon: 25,
  /**
   * The extra width of `Run statement` or `Run selection`, so the tier holds as the caret moves.
   */
  runWordsExtra: 50,
  explainFull: 63,
  explainIcon: 25,
  /**
   * The chevron joined to a SQL draft's Run: 16px, with no gap before it, at every tier.
   */
  runMenu: 16,
  /** The chevron joined to a SQL draft's Explain: its menu, 16px as Run's. */
  explainMenu: 16,
  /**
   * The Builder toggle, one `ToolbarButton`. Measured on `Query Tab/Table View`: 62.2 with its
   * label at a 1261px toolbar, 25 with it hidden at 550px.
   */
  builderFull: 63,
  builderIcon: 25,
  /** A 1px rule. It is listed because two of them plus their gaps cost 18. */
  divider: 1,
  dateHelper: 27,
  /** One bookmark. A tab linked to a favourite shows a second, plus its own gap. */
  favorite: 24,
  favoriteExtra: 30,
  /** `gap-x-2` between the row's own children, `gap-1.5` inside the right-hand group. */
  gap: 8,
  rightGap: 6,
  /** A dropdown at its structural floor; used only for the last tier. */
  dropdownFloor: 45,
  /** A dropdown that still shows about nine characters of its name, which the budget protects. */
  dropdownReadable: 96,
  /** The leading icon inside a dropdown, plus its gap. Decoration the dropdown's own text repeats. */
  dropdownIcon: 17
} as const;

/** What the row is holding right now. Every field comes from a computed the controller already has. */
export interface ToolbarParts {
  /** `editor.explain` is visible in the debloater. */
  explain: boolean;
  /** `editor.selectors` — the connection and database dropdowns. */
  selectors: boolean;
  dateHelper: boolean;
  builder: boolean;
  favorites: boolean;
  /** The read-preference dropdown, which exists only on a replica set. */
  replicaSelector: boolean;
  /** A tab linked to a saved favourite shows a second bookmark button. */
  savedFavorite: boolean;
  /** A SQL draft's schema dropdown: it costs what the read preference does. */
  schemaSelector?: boolean;
  /** Run says `Run statement` or `Run selection`, not `Run`. */
  runWords?: boolean;
  /** A SQL draft whose engine runs scripts has the chevron of Run's menu. */
  runMenu?: boolean;
  /** A SQL draft whose engine has Explain options has the chevron of Explain's menu. */
  explainMenu?: boolean;
}

/** What the row sheds as it narrows, cheapest for the user first; the selectors go last. */
export type ToolbarTier =
  'full' | 'noLabels' | 'noDropdownIcons' | 'noDateHelper' | 'noDividers' | 'noSelectors';

const TIERS: ToolbarTier[] = [
  'full',
  'noLabels',
  'noDropdownIcons',
  'noDateHelper',
  'noDividers',
  'noSelectors'
];

/** How far down the ladder a tier is, so a step can be compared with another. */
const rank = (tier: ToolbarTier): number => TIERS.indexOf(tier);

/** Sum a list of widths with `gap` between each pair. Empty is 0, one item costs no gap. */
const withGaps = (widths: number[], gap: number): number =>
  widths.length === 0 ? 0 : widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);

/** The width a tier needs with readable dropdowns, so labels drop before names are squeezed. */
export function widthNeeded(parts: ToolbarParts, tier: ToolbarTier): number {
  const step = rank(tier);
  const labels = step < rank('noLabels');
  const dropdownIcons = step < rank('noDropdownIcons');
  const dateHelper = parts.dateHelper && step < rank('noDateHelper');
  const dividers = step < rank('noDividers');
  const selectors = parts.selectors && step < rank('noSelectors');

  /** The right-hand group is its own flex row, so its gaps are its own. */
  const right: number[] = [];
  if (parts.builder) right.push(labels ? W.builderFull : W.builderIcon);
  if (parts.builder && parts.favorites && dividers) right.push(W.divider);
  if (parts.favorites) right.push(W.favorite + (parts.savedFavorite ? W.favoriteExtra : 0));
  const rightGroup = withGaps(right, W.rightGap);

  /** A dropdown at this tier: readable, and carrying its leading icon only while it has one. */
  const dropdown = W.dropdownReadable - (dropdownIcons ? 0 : W.dropdownIcon);

  const run = labels ? W.runFull + (parts.runWords ? W.runWordsExtra : 0) : W.runIcon;
  const row: number[] = [run + (parts.runMenu ? W.runMenu : 0)];
  if (parts.explain) {
    row.push((labels ? W.explainFull : W.explainIcon) + (parts.explainMenu ? W.explainMenu : 0));
  }
  if (dividers) row.push(W.divider);
  if (selectors) {
    // The connection dropdown has no leading icon of its own — it carries the connection's
    // colour dot, which is identity rather than decoration and stays at every tier.
    row.push(W.dropdownReadable, dropdown);
    if (parts.replicaSelector) row.push(dropdown);
    if (parts.schemaSelector) row.push(dropdown);
  }
  if (dateHelper) row.push(W.dateHelper);
  if (rightGroup > 0) row.push(rightGroup);

  return withGaps(row, W.gap);
}

/** ±10px, as in `useContainerWidth`, going down only. */
const DEAD_BAND = 10;

/** The richest tier that fits; pass `previous` for the dead band. */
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
    // Widening back up has to clear the threshold by the band; narrowing acts at it.
    const threshold = rank(tier) < rank(previous) ? needed + DEAD_BAND : needed;
    if (width >= threshold) return tier;
  }
  return 'noSelectors';
}

/** What the toolbar drops at its width. */
export function createToolbarSteps(
  toolbarWidth: ReadSignal<number>,
  toolbarParts: ReadSignal<ToolbarParts>
) {
  /** The last tier, for the dead band. Nothing renders it. */
  let lastTier: ToolbarTier = 'full';
  const toolbarTier = computed(() => {
    lastTier = fitToolbar(toolbarWidth.value, toolbarParts.value, lastTier);
    return lastTier;
  });

  /** The ladder is ordered, so "at or past this step" is one comparison. */
  const past = (tier: ToolbarTier) => computed(() => rank(toolbarTier.value) >= rank(tier));

  const hideLabels = past('noLabels');
  /** The leading icon inside the database and read-preference dropdowns, which their own text
      repeats. The connection dropdown's colour DOT is identity and is not one of these. */
  const hideDropdownIcons = past('noDropdownIcons');
  const hideDateHelper = past('noDateHelper');
  const hideDividers = past('noDividers');
  const hideSelectors = past('noSelectors');

  return { hideLabels, hideDropdownIcons, hideDateHelper, hideDividers, hideSelectors };
}
