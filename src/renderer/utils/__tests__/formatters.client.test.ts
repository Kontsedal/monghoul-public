/**
 * `timeAgo` carries the union of the three suites it consolidated: its `coarse`,
 * `clock` and `fine` forms.
 *
 * Every case passes an explicit `now` rather than `Date.now()`. The originals raced
 * the clock: `formatTimeAgo(Date.now() - 30_000)` is `'30s ago'` only while the
 * elapsed test time stays under 500ms of the rounding boundary.
 */

import {
  formatPercent,
  formatRelativeTime,
  type TimeAgoStyle,
  timeAgo
} from '@renderer/utils/formatters';
import { describe, expect, it } from 'vitest';

const NOW = 1_700_000_000_000;
const ago = (ms: number, style: TimeAgoStyle): string => timeAgo(NOW - ms, style, NOW);

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('timeAgo — coarse (MCP access log)', () => {
  it('returns "now" under five seconds', () => {
    expect(ago(2 * SEC, 'coarse')).toBe('now');
    // The boundary is 4500ms, not 4999ms, because elapsed seconds round rather than
    // floor — 4999ms rounds to 5. The old flooring copy said 'now' right up to 5000ms.
    expect(ago(4499, 'coarse')).toBe('now');
    expect(ago(4500, 'coarse')).toBe('5s ago');
  });

  it('returns seconds from five to sixty', () => {
    expect(ago(5 * SEC, 'coarse')).toBe('5s ago');
    expect(ago(30 * SEC, 'coarse')).toBe('30s ago');
  });

  it('returns whole minutes under an hour', () => {
    expect(ago(5 * MIN, 'coarse')).toBe('5m ago');
    expect(ago(59 * MIN + 59 * SEC, 'coarse')).toBe('59m ago');
  });

  it('returns whole hours under a day', () => {
    expect(ago(3 * HOUR, 'coarse')).toBe('3h ago');
    expect(ago(23 * HOUR, 'coarse')).toBe('23h ago');
  });

  it('returns days beyond twenty-four hours', () => {
    expect(ago(2 * DAY, 'coarse')).toBe('2d ago');
  });
});

describe('timeAgo — clock (slow-query history)', () => {
  it('renders relative labels', () => {
    expect(ago(5 * SEC, 'clock')).toBe('5s ago');
    expect(ago(2 * MIN, 'clock')).toBe('2m ago');
  });

  it('has no "now" band — a fresh timestamp reads in seconds', () => {
    expect(ago(2 * SEC, 'clock')).toBe('2s ago');
  });

  it('carries minutes into the hour band instead of dropping them', () => {
    expect(ago(HOUR + 12 * MIN, 'clock')).toBe('1h 12m ago');
  });

  it('does not switch to days', () => {
    expect(ago(2 * DAY, 'clock')).toBe('48h 0m ago');
  });
});

describe('timeAgo — fine (sparkline tooltip)', () => {
  it('carries seconds through the minute band', () => {
    expect(ago(2 * MIN + 15 * SEC, 'fine')).toBe('2m 15s ago');
  });

  it('distinguishes two points fifteen seconds apart, which "clock" cannot', () => {
    expect(ago(2 * MIN, 'fine')).not.toBe(ago(2 * MIN + 15 * SEC, 'fine'));
    expect(ago(2 * MIN, 'clock')).toBe(ago(2 * MIN + 15 * SEC, 'clock'));
  });

  it('falls back to hours and minutes past the hour', () => {
    expect(ago(HOUR + 12 * MIN + 30 * SEC, 'fine')).toBe('1h 12m ago');
  });
});

describe('timeAgo — the two behaviours unified across all three styles', () => {
  it('rounds elapsed seconds rather than flooring them', () => {
    // The coarse copy floored: 30.6s read as "30s ago". All three now round.
    expect(ago(30_600, 'coarse')).toBe('31s ago');
    expect(ago(30_400, 'coarse')).toBe('30s ago');
  });

  it('clamps a future timestamp to zero instead of rendering a negative label', () => {
    // Only the sparkline's copy did this; the other two rendered "-2s ago".
    expect(timeAgo(NOW + 2 * SEC, 'clock', NOW)).toBe('0s ago');
    expect(timeAgo(NOW + 2 * SEC, 'fine', NOW)).toBe('0s ago');
    expect(timeAgo(NOW + 2 * SEC, 'coarse', NOW)).toBe('now');
  });
});

/**
 * The single-unit bands go through `Intl.RelativeTimeFormat` at `style: 'narrow'`, which emits
 * exactly the strings the hand-rolled code did. That equivalence is the whole reason the conversion
 * was safe — the chrome renders these into fixed-width cells — so it is asserted rather than
 * assumed: if an ICU update ever widens `narrow`, this fails here instead of in a squeezed cell.
 *
 * The two COMPOUND bands (`clock` past the hour, `fine` past the minute) are still hand-built and
 * cannot go through Intl, which formats one unit at a time. They are covered above.
 */
describe('relative time is Intl-narrow wherever Intl can express it', () => {
  const narrow = new Intl.RelativeTimeFormat('en', { numeric: 'always', style: 'narrow' });

  it('matches Intl narrow for each single-unit band', () => {
    expect(ago(45 * SEC, 'coarse')).toBe(narrow.format(-45, 'second'));
    expect(ago(5 * MIN, 'coarse')).toBe(narrow.format(-5, 'minute'));
    expect(ago(2 * HOUR, 'coarse')).toBe(narrow.format(-2, 'hour'));
    expect(ago(3 * DAY, 'coarse')).toBe(narrow.format(-3, 'day'));
  });

  it('still reads the way the hand-rolled version did', () => {
    // The literal strings, so a change in Intl output is visible as a change here and not only as
    // a change in the expression above.
    expect(ago(45 * SEC, 'coarse')).toBe('45s ago');
    expect(ago(5 * MIN, 'coarse')).toBe('5m ago');
    expect(ago(2 * HOUR, 'coarse')).toBe('2h ago');
    expect(ago(3 * DAY, 'coarse')).toBe('3d ago');
  });

  it('keeps its own words for the low end rather than Intl "this minute"', () => {
    // `numeric: 'always'` is what makes this possible: `auto` would turn 1 into "last minute".
    expect(ago(2 * SEC, 'coarse')).toBe('now');
    expect(ago(1 * MIN, 'coarse')).toBe('1m ago');
  });

  // `formatRelativeTime` reads `Date.now()` itself — no injectable clock — so this one is built off
  // the real one rather than the fixed NOW the rest of the file uses.
  it('formats an ISO string the same way', () => {
    expect(formatRelativeTime(new Date(Date.now() - 3 * HOUR).toISOString())).toBe('3h ago');
    expect(formatRelativeTime(new Date(Date.now() - 30 * SEC).toISOString())).toBe('just now');
  });

  /**
   * The ONE place Intl narrow diverges from a hand-rolled format: it groups digits, so a
   * four-figure day count reads `1,009d ago`, not `1009d ago`.
   *
   * Kept rather than suppressed. It costs one character in a label that is already the widest this
   * formatter can produce, and grouped digits are easier to read at a glance.
   */
  it('groups a four-figure count, which the hand-rolled version did not', () => {
    expect(ago(1009 * DAY, 'coarse')).toBe('1,009d ago');
  });
});

describe('formatPercent', () => {
  // `toFixed(0)` put the app's two most diagnostic ratios in the same bucket as an unwired
  // metric: explain efficiency on a bad query is 40 of 1,842,006 examined (0.002%) and a healthy
  // connection pool is 148 of 51,200 (0.29%). Both read `0%` beside an empty bar.
  it('separates a real zero from a very small one', () => {
    expect(formatPercent(0)).toBe('0%');
    // Explain efficiency on the worst plan the view can describe: 0.002%.
    expect(formatPercent((40 / 1_842_006) * 100)).toBe('<0.1%');
  });

  it('gives a healthy connection pool a real number', () => {
    // 148 of 51,200 is 0.29% — above the `<0.1%` floor, so it reads `0.3%` rather than being
    // flattened either to `0%` (which is what `Math.round` did) or to a vague `<0.1%`.
    expect(formatPercent((148 / 51_200) * 100)).toBe('0.3%');
  });

  it('keeps a decimal where a tenth still means something, then rounds', () => {
    expect(formatPercent(0.1)).toBe('0.1%');
    expect(formatPercent(2.34)).toBe('2.3%');
    expect(formatPercent(9.99)).toBe('10.0%');
    expect(formatPercent(10)).toBe('10%');
    expect(formatPercent(78.4)).toBe('78%');
    expect(formatPercent(100)).toBe('100%');
  });

  it('does not pretend about a value it cannot format', () => {
    expect(formatPercent(Number.NaN)).toBe('—');
    expect(formatPercent(Number.POSITIVE_INFINITY)).toBe('—');
  });
});
