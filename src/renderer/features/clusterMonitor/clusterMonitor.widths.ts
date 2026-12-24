/**
 * The cluster monitor toolbar's part widths, summed to decide what to drop. Measured in a real
 * browser with `getBoundingClientRect().width`; `clusterMonitor.widths.client.test.ts` and
 * `bun run layout:check` catch drift.
 */

/** One measured part, in CSS pixels. */
const W = {
  /** The Metrics and Operations switch never sheds its words. */
  viewSwitch: 116.7,
  /** The `Interval` word, its gap and the six-segment group behind it. */
  intervalFull: 302.5,
  /** The same control as a `Select`, which is what the compact tier swaps it for. */
  intervalCompact: 44.9,
  pause: 56.9,
  /** `Resume` is nine pixels wider than `Pause`, and the row has to hold the wider one. */
  resume: 66.1,
  /** Either verb with its label removed, keeping the icon and the padding. */
  pauseIconOnly: 27,
  /** The dot, its gap and the word `Error`, the state a pause toggle cannot express. */
  statusWord: 37,
  /** The clock at its widest face (`12h 34m`), so the row does not change as the text grows. */
  clock: 58,
  /** `gap-1.5` inside the right-hand group. */
  rightGap: 6,
  /** `gap-x-2` between the row's own children. */
  gap: 8,
  /** `px-2`, both sides. */
  padding: 16
} as const;

/** What the row is holding right now. Every field comes from a value the view already reads. */
export interface MonitorToolbarParts {
  /** The interval control. Absent below the content floor. */
  interval: boolean;
  /** `Resume` rather than `Pause`, which is nine pixels wider. */
  paused: boolean;
  /** The elapsed clock, which appears once the first second has ticked. */
  clock: boolean;
  /** The dot and word, drawn for `Error` and nothing else. */
  status: boolean;
  /** `false` for an engine with no operations view. */
  viewSwitch?: boolean;
}

/**
 * What the row sheds as it narrows: first the interval group (a select remains), then Pause's word.
 * The clock is the liveness signal and never sheds.
 */
export type MonitorToolbarTier = 'full' | 'compactInterval' | 'noPauseLabel';

const TIERS: MonitorToolbarTier[] = ['full', 'compactInterval', 'noPauseLabel'];

const rank = (tier: MonitorToolbarTier): number => TIERS.indexOf(tier);

/** Sum a list of widths with `gap` between each pair. Empty is 0, one item costs no gap. */
const withGaps = (widths: number[], gap: number): number =>
  widths.length === 0 ? 0 : widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);

/** The width the row needs to hold its parts at a given tier. */
export function widthNeeded(parts: MonitorToolbarParts, tier: MonitorToolbarTier): number {
  const step = rank(tier);

  /** The right-hand group is its own flex row, so its gaps are its own. */
  const right: number[] = [];
  if (parts.interval)
    right.push(step < rank('compactInterval') ? W.intervalFull : W.intervalCompact);
  right.push(step < rank('noPauseLabel') ? (parts.paused ? W.resume : W.pause) : W.pauseIconOnly);
  if (parts.status) right.push(W.statusWord);
  if (parts.clock) right.push(W.clock);
  const rightGroup = withGaps(right, W.rightGap);

  const row: number[] = parts.viewSwitch === false ? [] : [W.viewSwitch];
  if (rightGroup > 0) row.push(rightGroup);

  return withGaps(row, W.gap) + W.padding;
}

/** ±10px, as in `useContainerWidth`, applied going down only, so a drag does not flicker. */
const DEAD_BAND = 10;

/** The richest tier that fits; pass `previous` back each call for the dead band. */
export function fitMonitorToolbar(
  width: number,
  parts: MonitorToolbarParts,
  previous: MonitorToolbarTier = 'full'
): MonitorToolbarTier {
  // Before the first measurement lands there is no width, and guessing narrow would flash the
  // stripped row on every mount.
  if (width <= 0) return 'full';

  for (const tier of TIERS) {
    const needed = widthNeeded(parts, tier);
    const threshold = rank(tier) < rank(previous) ? needed + DEAD_BAND : needed;
    if (width >= threshold) return tier;
  }
  return 'noPauseLabel';
}

/** Pure, since happy-dom measures zero. The content floor keeps it monotonic while dragging. */
export function shouldShowPauseLabel(
  tier: MonitorToolbarTier,
  isTooNarrowForCards: boolean
): boolean {
  return tier !== 'noPauseLabel' && !isTooNarrowForCards;
}

/** The live table's own `min-w-[540px]`; below it rows stack. */
export const OPERATIONS_TABLE_FLOOR = 540;

/** Below `floor` rows stack; the dead band stops a remount per pixel. */
function stackedBelow(
  floor: number,
  panelWidth: number,
  isTooNarrowForCards: boolean,
  previous: boolean
): boolean {
  if (isTooNarrowForCards || panelWidth <= 0) return false;
  return panelWidth < (previous ? floor + DEAD_BAND : floor);
}

/** Stacked between the summary floor and the table floor; 0 means not measured yet. */
export function operationsAreStacked(
  panelWidth: number,
  isTooNarrowForCards: boolean,
  previous = false
): boolean {
  return stackedBelow(OPERATIONS_TABLE_FLOOR, panelWidth, isTooNarrowForCards, previous);
}

/** The 380 px detail panel plus a 720 px table. */
export const OPERATIONS_SIDE_DETAIL_FLOOR = 1100;

/** Side detail, with the same dead band. */
export function operationsHaveSideDetail(panelWidth: number, previous = false): boolean {
  if (panelWidth <= 0) return false;
  return (
    panelWidth >=
    (previous ? OPERATIONS_SIDE_DETAIL_FLOOR - DEAD_BAND : OPERATIONS_SIDE_DETAIL_FLOOR)
  );
}

/** The Statements and Query Log tables' `min-w-[360px]`. */
export const LOG_TABLE_FLOOR = 360;

/** Whether the Statements and Query Log lists draw stacked rows, with the same band. */
export function logsAreStacked(
  panelWidth: number,
  isTooNarrowForCards: boolean,
  previous = false
): boolean {
  return stackedBelow(LOG_TABLE_FLOOR, panelWidth, isTooNarrowForCards, previous);
}
