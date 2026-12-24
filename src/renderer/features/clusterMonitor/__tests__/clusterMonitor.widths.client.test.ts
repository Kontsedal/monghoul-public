import {
  fitMonitorToolbar,
  LOG_TABLE_FLOOR,
  logsAreStacked,
  type MonitorToolbarParts,
  type MonitorToolbarTier,
  OPERATIONS_SIDE_DETAIL_FLOOR,
  OPERATIONS_TABLE_FLOOR,
  operationsAreStacked,
  operationsHaveSideDetail,
  shouldShowPauseLabel,
  widthNeeded
} from '@renderer/features/clusterMonitor/clusterMonitor.widths';
import { describe, expect, it } from 'vitest';

/**
 * The cluster monitor's toolbar break points, ADDED UP from the parts in the row.
 *
 * They were one hand-picked constant, `TOOLBAR_BREAKPOINT = 560`, and it was **12px short**: the
 * full row needs 578 once the verb is `Resume` and the clock reads `12h 34m`. A user sent two
 * screenshots of the row on two lines before anyone measured it.
 *
 * **What this file cannot check**: that the numbers in `W` still match the rendered controls.
 * They were measured in a real browser and a padding change moves them. `bun run layout:check`
 * and a CDP probe over the monitor scenes are what answer that.
 */

/** Everything on, which is what a healthy monitor that has been open a minute shows. */
const RUNNING: MonitorToolbarParts = {
  interval: true,
  paused: false,
  clock: true,
  status: false
};

/** The widest the row gets: the longer verb, and the status word the error state adds. */
const WIDEST: MonitorToolbarParts = { ...RUNNING, paused: true, status: true };

const TIERS: MonitorToolbarTier[] = ['full', 'compactInterval', 'noPauseLabel'];

describe('the cluster monitor toolbar’s width budget', () => {
  it('costs less at every step down', () => {
    const widths = TIERS.map((t) => widthNeeded(WIDEST, t));
    for (let i = 1; i < widths.length; i++) {
      expect(widths[i], `${TIERS[i]} vs ${TIERS[i - 1]}`).toBeLessThan(widths[i - 1]!);
    }
  });

  /**
   * The constant this replaces, and why it was not enough. 560 was the width below which the
   * interval collapsed to a select; the full row actually needs 578 in the state a long-running
   * paused monitor is in, so the row wrapped for 18px before the tier ever changed.
   */
  it('needs more than the 560 that used to be the only number', () => {
    expect(widthNeeded({ ...RUNNING, paused: true }, 'full')).toBeGreaterThan(560);
  });

  it('charges for the longer verb, which is nine pixels wider', () => {
    expect(widthNeeded({ ...RUNNING, paused: true }, 'compactInterval')).toBeGreaterThan(
      widthNeeded(RUNNING, 'compactInterval')
    );
    // And charges nothing for it once the word is gone.
    expect(widthNeeded({ ...RUNNING, paused: true }, 'noPauseLabel')).toBe(
      widthNeeded(RUNNING, 'noPauseLabel')
    );
  });

  it.each([
    ['the clock', { clock: false }],
    ['the status word', { status: true }],
    ['the interval', { interval: false }]
  ])('prices %s as a part rather than assuming it', (_name, off) => {
    expect(widthNeeded({ ...RUNNING, ...off }, 'compactInterval')).not.toBe(
      widthNeeded(RUNNING, 'compactInterval')
    );
  });

  it('picks the richest tier the width can hold', () => {
    for (const tier of TIERS) {
      const needed = widthNeeded(WIDEST, tier);
      expect(fitMonitorToolbar(needed, WIDEST, tier)).toBe(tier);
      if (tier !== 'noPauseLabel') {
        expect(TIERS.indexOf(fitMonitorToolbar(needed - 1, WIDEST, tier))).toBeGreaterThan(
          TIERS.indexOf(tier)
        );
      }
    }
  });

  it('shows everything until a width has actually been measured', () => {
    expect(fitMonitorToolbar(0, WIDEST)).toBe('full');
    expect(fitMonitorToolbar(-1, WIDEST)).toBe('full');
  });

  it('does not flicker at a threshold', () => {
    const needed = widthNeeded(WIDEST, 'full');
    expect(fitMonitorToolbar(needed - 1, WIDEST, 'full')).not.toBe('full');
    expect(fitMonitorToolbar(needed + 1, WIDEST, 'compactInterval')).not.toBe('full');
    expect(fitMonitorToolbar(needed + 10, WIDEST, 'compactInterval')).toBe('full');
  });

  /**
   * The observed wrap, kept as an assertion rather than a sentence. The row held at a 297px strip
   * and wrapped at 265.4 while carrying the compact interval, `Pause` and a `1s` clock — and the
   * budget charges a WIDER clock than that one, so its threshold must sit above what wrapped.
   */
  it('puts its threshold above the width the row was measured wrapping at', () => {
    expect(widthNeeded(RUNNING, 'compactInterval')).toBeGreaterThan(265.4);
  });
});

/**
 * The rule that decides whether Pause draws its word, gated here because nothing rendered can
 * reach it: `useContainerWidth` measures zero under happy-dom, so a bridge test sees only the
 * wide case, and a view test takes the answer as a prop and passes whatever it is given. It had
 * no gate for one round, and breaking it on purpose is what said so.
 */
describe('whether Pause draws its word', () => {
  it('needs the row to have room', () => {
    expect(shouldShowPauseLabel('full', false)).toBe(true);
    expect(shouldShowPauseLabel('compactInterval', false)).toBe(true);
    expect(shouldShowPauseLabel('noPauseLabel', false)).toBe(false);
  });

  /**
   * The half that makes it monotonic. Below the floor the interval and the clock leave the row,
   * which frees MORE than the word costs — so the budget on its own says yes again, and dragging
   * a panel narrower turned the label on, off, on and off across four transitions.
   */
  it('stays off below the content floor, at every tier', () => {
    for (const tier of TIERS) {
      expect(shouldShowPauseLabel(tier, true), tier).toBe(false);
    }
  });

  it('never goes back on as the panel narrows', () => {
    // The sequence a drag walks: rich, then stripped, then below the floor. Once false, false.
    const walk = [
      shouldShowPauseLabel('full', false),
      shouldShowPauseLabel('compactInterval', false),
      shouldShowPauseLabel('noPauseLabel', false),
      shouldShowPauseLabel('full', true)
    ];
    const firstFalse = walk.indexOf(false);
    expect(firstFalse).toBeGreaterThan(-1);
    expect(walk.slice(firstFalse).some(Boolean)).toBe(false);
  });
});

describe('a tab with no Metrics and Operations switch', () => {
  it('does not pay for the switch and its gap', () => {
    const without = widthNeeded({ ...RUNNING, viewSwitch: false }, 'full');
    expect(widthNeeded(RUNNING, 'full') - without).toBeCloseTo(116.7 + 8, 5);
    // Absent is present: every MongoDB tab has the switch.
    expect(widthNeeded({ ...RUNNING, viewSwitch: true }, 'full')).toBe(
      widthNeeded(RUNNING, 'full')
    );
  });
});

/**
 * Below the live table's 540px floor the Operations lists draw stacked rows, so nothing scrolls
 * sideways. Below the content floor the text summary wins, and an unmeasured panel keeps the table.
 * `useContainerWidth` measures zero under happy-dom, so this is the gate on the rule.
 */
describe('whether the Operations lists draw stacked rows', () => {
  it('stacks below the table floor and keeps the table at it', () => {
    expect(OPERATIONS_TABLE_FLOOR).toBe(540);
    expect(operationsAreStacked(539, false)).toBe(true);
    expect(operationsAreStacked(300, false)).toBe(true);
    expect(operationsAreStacked(540, false)).toBe(false);
    expect(operationsAreStacked(1200, false)).toBe(false);
  });

  it('leaves the text summary below the content floor', () => {
    expect(operationsAreStacked(240, true)).toBe(false);
  });

  it('keeps the table while the panel is not measured', () => {
    expect(operationsAreStacked(0, false)).toBe(false);
  });
});

/** The chosen operation's detail sits beside the table from 1100 px, with a dead band. */
describe('whether the Operations detail sits beside the table', () => {
  it('moves beside at the floor, and back only 10 px under it', () => {
    expect(OPERATIONS_SIDE_DETAIL_FLOOR).toBe(1100);
    expect(operationsHaveSideDetail(1099)).toBe(false);
    expect(operationsHaveSideDetail(1100)).toBe(true);
    expect(operationsHaveSideDetail(1095, true)).toBe(true);
    expect(operationsHaveSideDetail(1089, true)).toBe(false);
    expect(operationsHaveSideDetail(0, true)).toBe(false);
  });
});

/** The Statements and Query Log lists stack below their own 360px floor. */
describe('whether the Statements and Query Log lists draw stacked rows', () => {
  it('stacks below 360px, keeps the table at it, and leaves the summary and an unmeasured panel', () => {
    expect(LOG_TABLE_FLOOR).toBe(360);
    expect(logsAreStacked(359, false)).toBe(true);
    expect(logsAreStacked(360, false)).toBe(false);
    expect(logsAreStacked(500, false)).toBe(false);
    expect(logsAreStacked(240, true)).toBe(false);
    expect(logsAreStacked(0, false)).toBe(false);
  });
});

/**
 * The switch has the toolbar's dead band. Stacked rows go back to the table only when the width
 * clears the floor by 10px, so a drag along the floor does not remount the list at each pixel. The
 * step down is at the floor itself.
 */
describe('the stacked switch keeps a dead band', () => {
  it('holds stacked rows until the width clears the floor by 10px', () => {
    expect(operationsAreStacked(545, false, true)).toBe(true);
    expect(operationsAreStacked(549, false, true)).toBe(true);
    expect(operationsAreStacked(550, false, true)).toBe(false);
    expect(logsAreStacked(365, false, true)).toBe(true);
    expect(logsAreStacked(370, false, true)).toBe(false);
  });

  it('stacks at the floor going down, as before', () => {
    expect(operationsAreStacked(545, false, false)).toBe(false);
    expect(operationsAreStacked(539, false, false)).toBe(true);
    expect(logsAreStacked(359, false, false)).toBe(true);
  });

  it('gives the summary and an unmeasured panel the table whatever it showed', () => {
    expect(operationsAreStacked(300, true, true)).toBe(false);
    expect(operationsAreStacked(0, false, true)).toBe(false);
  });
});
