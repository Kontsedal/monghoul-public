/**
 * The date helper controller, driven through `createTestController` with one plain deps object.
 * No `vi.mock`. `consumePendingYearChange` is drained in `beforeEach`, so a stray
 * `_pendingYearChange` from elsewhere cannot leak into a month-change case. The year-change branch
 * needs a rendered `DayPicker` and the Escape listener lives in the view, so
 * `dateHelper.bridge.client.test.tsx` covers both.
 *
 * The copy check resets after 1500ms, a second copy re-arms the timer instead of inheriting the
 * first, and dispose clears it.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { dateHelperController } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.controller';
import {
  CLICKHOUSE_DATE_NOTE,
  CLICKHOUSE_YEARS_NOTE
} from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.dialects';
import { consumePendingYearChange } from '@renderer/utils/pendingYearChange';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function makeDeps() {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  let clipboardRejects: string | null = null;
  const writeText = vi.fn(async (_text: string) => {
    if (clipboardRejects) throw new Error(clipboardRejects);
  });

  const deps = {
    clipboard: { writeText },
    toast,
    // Unused by this controller, present so the shape is a complete fake.
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => Date.now()
  } as unknown as Record<string, unknown>;

  return {
    deps,
    toast,
    writeText,
    failClipboard: (message: string | null) => {
      clipboardRejects = message;
    }
  };
}

function build(deps: Record<string, unknown>) {
  return createTestController(dateHelperController, { deps: deps as never, props: undefined });
}

/** Resolve the clipboard promise without advancing to the copy-reset timer. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  // Drain any pending year change so a month-change case sees a clean module signal.
  consumePendingYearChange();
});

describe('dateHelperController — initial state and setters', () => {
  it('initializes closed, in range mode, newDate format, UTC', () => {
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.open.value).toBe(false);
    expect(c.api.mode.value).toBe('range');
    expect(c.api.format.value).toBe('newDate');
    expect(c.api.timezone.value).toBe('UTC');
    expect(c.api.copied.value).toBe(false);
    expect(c.api.activePreset.value).toBeNull();

    c.dispose();
  });

  it('toggles open and closes', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.toggle();
    expect(c.api.open.value).toBe(true);
    c.api.toggle();
    expect(c.api.open.value).toBe(false);

    c.api.toggle();
    c.api.close();
    expect(c.api.open.value).toBe(false);

    c.dispose();
  });

  it('switches mode, and popoverWidth follows it', () => {
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.popoverWidth.value).toBe(640);
    c.api.setMode('single');
    expect(c.api.mode.value).toBe('single');
    expect(c.api.popoverWidth.value).toBe(380);
    c.api.setMode('range');
    expect(c.api.mode.value).toBe('range');
    expect(c.api.popoverWidth.value).toBe(640);

    c.dispose();
  });

  it('changes output format', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setFormat('isoDate');
    expect(c.api.format.value).toBe('isoDate');
    c.api.setFormat('newDate');
    expect(c.api.format.value).toBe('newDate');

    c.dispose();
  });

  it('changes timezone', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setTimezone('America/New_York');
    expect(c.api.timezone.value).toBe('America/New_York');

    c.dispose();
  });

  it('exposes timezone options', () => {
    const h = makeDeps();
    const c = build(h.deps);
    expect(c.api.timezoneOptions.value.length).toBeGreaterThan(0);
    c.dispose();
  });
});

describe('dateHelperController — presets', () => {
  it('has single presets with labels', () => {
    const h = makeDeps();
    const c = build(h.deps);
    expect(c.api.singlePresets.value.length).toBeGreaterThan(0);
    expect(c.api.singlePresets.value[0]?.label).toBeTruthy();
    c.dispose();
  });

  it('has range presets with labels', () => {
    const h = makeDeps();
    const c = build(h.deps);
    expect(c.api.rangePresets.value.length).toBeGreaterThan(0);
    expect(c.api.rangePresets.value[0]?.label).toBeTruthy();
    c.dispose();
  });

  it('recomputes presets when the timezone changes', () => {
    const h = makeDeps();
    const c = build(h.deps);
    const before = c.api.singlePresets.value;
    c.api.setTimezone('America/New_York');
    // A fresh array off a fresh `nowInTimezone` — the computed re-evaluated.
    expect(c.api.singlePresets.value).not.toBe(before);
    c.dispose();
  });

  it('applies a single preset and marks it active', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setMode('single');
    const preset = c.api.singlePresets.value[0]!;
    c.api.applySinglePreset(preset);

    expect(c.api.activePreset.value).toBe(preset.label);
    c.dispose();
  });

  it('a ClickHouse helper says the server moves a day before 1900', () => {
    const h = makeDeps();
    const c = createTestController(dateHelperController, {
      deps: h.deps as never,
      props: { dialect: 'clickhouse' }
    });
    c.api.setMode('single');
    expect(c.api.outputNote.value).toBeNull();
    // A typed year reaches past the calendar's first month.
    c.api.selectSingleDate(new Date(1850, 2, 1));
    expect(c.api.outputCode.value).toContain('1850-03-01');
    expect(c.api.outputNote.value).toBe(CLICKHOUSE_YEARS_NOTE);
    c.api.setFormat('date');
    expect(c.api.outputNote.value).toBe(`${CLICKHOUSE_YEARS_NOTE} ${CLICKHOUSE_DATE_NOTE}`);
    c.dispose();
  });

  it('applies a range preset and marks it active', () => {
    const h = makeDeps();
    const c = build(h.deps);

    const preset = c.api.rangePresets.value[0]!;
    c.api.applyRangePreset(preset);

    expect(c.api.activePreset.value).toBe(preset.label);
    c.dispose();
  });
});

describe('dateHelperController — time components and shortcuts', () => {
  it('updates single date time components', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setSingleHours(14);
    expect(c.api.singleHours.value).toBe(14);
    c.api.setSingleMinutes(30);
    expect(c.api.singleMinutes.value).toBe(30);
    c.api.setSingleSeconds(45);
    expect(c.api.singleSeconds.value).toBe(45);

    c.dispose();
  });

  it('updates range time components', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setStartHours(8);
    expect(c.api.startHours.value).toBe(8);
    c.api.setEndHours(17);
    expect(c.api.endHours.value).toBe(17);

    c.dispose();
  });

  it('onSetSingleTimeNow sets the current time', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setSingleTimeNow();

    const now = new Date();
    expect(c.api.singleHours.value).toBe(now.getHours());
    expect(c.api.singleMinutes.value).toBeGreaterThanOrEqual(0);
    expect(c.api.singleMinutes.value).toBeLessThanOrEqual(59);
    expect(c.api.singleSeconds.value).toBeGreaterThanOrEqual(0);
    expect(c.api.singleSeconds.value).toBeLessThanOrEqual(59);

    c.dispose();
  });

  it('onSetSingleTimeMidnight sets 00:00:00', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setSingleHours(14);
    c.api.setSingleMinutes(30);
    c.api.setSingleSeconds(45);
    c.api.setSingleTimeMidnight();

    expect(c.api.singleHours.value).toBe(0);
    expect(c.api.singleMinutes.value).toBe(0);
    expect(c.api.singleSeconds.value).toBe(0);

    c.dispose();
  });

  it('onSetRangeAllDay sets a full-day range', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setStartHours(5);
    c.api.setEndHours(12);
    c.api.setRangeAllDay();

    expect(c.api.startHours.value).toBe(0);
    expect(c.api.startMinutes.value).toBe(0);
    expect(c.api.startSeconds.value).toBe(0);
    expect(c.api.endHours.value).toBe(23);
    expect(c.api.endMinutes.value).toBe(59);
    expect(c.api.endSeconds.value).toBe(59);

    c.dispose();
  });

  it('onSetRangeEndNow sets the end to the current time', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setRangeEndNow();

    const now = new Date();
    expect(c.api.endHours.value).toBe(now.getHours());
    expect(c.api.endMinutes.value).toBeGreaterThanOrEqual(0);
    expect(c.api.endMinutes.value).toBeLessThanOrEqual(59);

    c.dispose();
  });
});

describe('dateHelperController — date selection', () => {
  it('selectSingleDate updates the date and clears the preset', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setMode('single');
    const preset = c.api.singlePresets.value[0]!;
    c.api.applySinglePreset(preset);
    expect(c.api.activePreset.value).toBe(preset.label);

    const newDate = new Date(2025, 5, 15);
    c.api.selectSingleDate(newDate);

    expect(c.api.singleDate.value).toEqual(newDate);
    expect(c.api.activePreset.value).toBeNull();

    c.dispose();
  });

  it('selectRangeFrom updates the from date', () => {
    const h = makeDeps();
    const c = build(h.deps);

    const newFrom = new Date(2025, 3, 10);
    c.api.selectRangeFrom(newFrom);

    expect(c.api.range.value?.from).toEqual(newFrom);

    c.dispose();
  });

  it('selectRangeTo updates the to date and clears the preset', () => {
    const h = makeDeps();
    const c = build(h.deps);

    const preset = c.api.rangePresets.value[0]!;
    c.api.applyRangePreset(preset);
    expect(c.api.activePreset.value).toBe(preset.label);

    const newTo = new Date(2025, 3, 20);
    c.api.selectRangeTo(newTo);

    expect(c.api.range.value?.to).toEqual(newTo);
    expect(c.api.activePreset.value).toBeNull();

    c.dispose();
  });
});

describe('dateHelperController — output code', () => {
  it('produces a non-empty string by default', () => {
    const h = makeDeps();
    const c = build(h.deps);
    expect(typeof c.api.outputCode.value).toBe('string');
    expect(c.api.outputCode.value.length).toBeGreaterThan(0);
    c.dispose();
  });

  it('generates a single date in newDate format', () => {
    const h = makeDeps();
    const c = build(h.deps);
    c.api.setMode('single');
    expect(c.api.outputCode.value).toContain("new Date('");
    c.dispose();
  });

  it('generates a single date in isoDate format', () => {
    const h = makeDeps();
    const c = build(h.deps);
    c.api.setMode('single');
    c.api.setFormat('isoDate');
    expect(c.api.outputCode.value).toContain("ISODate('");
    c.dispose();
  });

  it('generates a range with $gte and $lte', () => {
    const h = makeDeps();
    const c = build(h.deps);

    expect(c.api.mode.value).toBe('range');
    expect(c.api.range.value?.from).toBeDefined();
    expect(c.api.range.value?.to).toBeDefined();
    expect(c.api.outputCode.value).toContain('$gte');
    expect(c.api.outputCode.value).toContain('$lte');

    c.dispose();
  });

  it('shows a placeholder when no single date is selected', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setMode('single');
    c.api.selectSingleDate(undefined);

    expect(c.api.outputCode.value).toBe('// Select a date');

    c.dispose();
  });

  it('generates a single wrapped value when the range has no to date', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.selectRangeFrom(new Date(2025, 3, 10));
    c.api.selectRangeTo(undefined);

    expect(c.api.outputCode.value).not.toContain('$gte');
    expect(c.api.outputCode.value).not.toContain('$lte');
    expect(c.api.outputCode.value).toContain("new Date('");

    c.dispose();
  });
});

describe('dateHelperController — month navigation', () => {
  it('singleMonthChange moves the display month and leaves the date alone', () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.setMode('single');
    const known = new Date(2024, 5, 15);
    c.api.selectSingleDate(known);

    const target = new Date(2025, 8, 1);
    c.api.singleMonthChange(target);

    expect(c.api.displayMonth.value).toEqual(target);
    // No `_pendingYearChange` set, so the date is untouched.
    expect(c.api.singleDate.value).toEqual(known);
    expect(c.api.activePreset.value).toBeNull();

    c.dispose();
  });

  it('rangeFromMonthChange / rangeToMonthChange move their display months', () => {
    const h = makeDeps();
    const c = build(h.deps);

    const from = new Date(2025, 2, 1);
    const to = new Date(2025, 6, 1);
    c.api.rangeFromMonthChange(from);
    c.api.rangeToMonthChange(to);

    expect(c.api.displayMonth.value).toEqual(from);
    expect(c.api.displayMonthTo.value).toEqual(to);

    c.dispose();
  });

  it('setDisplayMonth / setDisplayMonthTo write directly', () => {
    const h = makeDeps();
    const c = build(h.deps);

    const a = new Date(2030, 0, 1);
    const b = new Date(2030, 5, 1);
    c.api.setDisplayMonth(a);
    c.api.setDisplayMonthTo(b);

    expect(c.api.displayMonth.value).toEqual(a);
    expect(c.api.displayMonthTo.value).toEqual(b);

    c.dispose();
  });
});

describe('dateHelperController — copy', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('writes the output code, flips copied and toasts success', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.copy();
    await settle();

    expect(h.writeText).toHaveBeenCalledWith(c.api.outputCode.value);
    expect(c.api.copied.value).toBe(true);
    expect(h.toast.success).toHaveBeenCalledWith('Date code copied');

    c.dispose();
  });

  it('toasts an error when the clipboard rejects, and does not flip copied', async () => {
    const h = makeDeps();
    h.failClipboard('denied');
    const c = build(h.deps);

    c.api.copy();
    await settle();

    expect(h.toast.error).toHaveBeenCalledWith('Failed to copy');
    expect(c.api.copied.value).toBe(false);

    c.dispose();
  });

  it('resets copied after 1500ms', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.copy();
    await settle();
    expect(c.api.copied.value).toBe(true);

    await vi.advanceTimersByTimeAsync(1500);
    expect(c.api.copied.value).toBe(false);

    c.dispose();
  });

  it('a second copy re-arms the timer rather than inheriting the first (fix)', async () => {
    // Leaving the first copy's timer running would make it fire 1500ms after the FIRST copy and cut
    // the second copy's check short. The second copy clears it.
    const h = makeDeps();
    const c = build(h.deps);

    c.api.copy();
    await settle();
    await vi.advanceTimersByTimeAsync(500);

    c.api.copy();
    await settle();
    // t = 1500 from the first copy: with the clear, this timer is gone.
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.api.copied.value).toBe(true);
    // t = 2000 = the second copy's own 1500ms.
    await vi.advanceTimersByTimeAsync(500);
    expect(c.api.copied.value).toBe(false);

    c.dispose();
  });

  it('clears the copy timer at dispose (trap 14 — a post-dispose set would otherwise land)', async () => {
    const h = makeDeps();
    const c = build(h.deps);

    c.api.copy();
    await settle();
    expect(c.api.copied.value).toBe(true);

    c.dispose();
    // With the onDispose clear gone the timer still fires and writes `copied = false`.
    await vi.advanceTimersByTimeAsync(2000);
    expect(c.api.copied.value).toBe(true);
  });
});

/**
 * The hour/minute/second spinners are editable only with a date picked: with nothing picked the
 * output reads "// Select a date" and the numbers beside it would do nothing, in either mode and
 * for either end of a range. `format` and `timezone` stay live, because they describe the output
 * rather than a date.
 */
describe('dateHelperController — which time fields have a date to belong to', () => {
  it('has them while the seeded date is there', () => {
    const c = build(makeDeps().deps);
    c.api.setMode('single');

    // The controller opens on today, so the fields start live.
    expect(c.api.canEditSingleTime.value).toBe(true);
    c.dispose();
  });

  it('takes them back when the single date is cleared', () => {
    const c = build(makeDeps().deps);
    c.api.setMode('single');
    c.api.selectSingleDate(new Date(2024, 0, 15));

    c.api.selectSingleDate(undefined);

    expect(c.api.canEditSingleTime.value).toBe(false);
    c.dispose();
  });

  it('follows the two ends of a range separately', () => {
    const c = build(makeDeps().deps);
    c.api.setMode('range');

    c.api.selectRangeTo(undefined);
    expect(c.api.canEditStartTime.value).toBe(true);
    expect(c.api.canEditEndTime.value).toBe(false);

    c.api.selectRangeFrom(undefined);
    expect(c.api.canEditStartTime.value).toBe(false);

    c.api.selectRangeFrom(new Date(2024, 0, 15));
    c.api.selectRangeTo(new Date(2024, 0, 20));
    expect(c.api.canEditStartTime.value).toBe(true);
    expect(c.api.canEditEndTime.value).toBe(true);
    c.dispose();
  });
});

//
// The arithmetic inside the nineteen `getDate` / `getRange` closures is where this kind of code
// goes wrong: the ISO week starts on MONDAY (`(wd + 6) % 7`, so a Sunday walks back six days
// rather than forward one), "End of month" is `new Date(y, m + 1, 0)`, and the quarter presets
// floor a month into a quarter and then step a quarter back across a year boundary. Every one of
// those is a silent off-by-one: the query runs and returns the wrong documents.
//
// The clock is pinned to **Sunday 23 August 2026, 15:30:45 UTC** on purpose: Sunday is the day
// the Monday-start week arithmetic gets wrong if `(wd + 6) % 7` is ever "simplified", and August
// sits in Q3 so "Last quarter" has a real Q2 to find.

describe('dateHelperController — preset arithmetic', () => {
  const ANCHOR = new Date('2026-08-23T15:30:45.000Z');

  /** Local wall-clock stamp — the presets build dates with local constructors. */
  const stamp = (d: Date) =>
    [
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`
    ].join(' ');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(ANCHOR);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function presets() {
    const h = makeDeps();
    const c = build(h.deps);
    const single = new Map(c.api.singlePresets.value.map((p) => [p.label, p]));
    const range = new Map(c.api.rangePresets.value.map((p) => [p.label, p]));
    return {
      c,
      singleAt: (label: string) => stamp(single.get(label)!.getDate()),
      rangeAt: (label: string) => {
        const { start, end } = range.get(label)!.getRange();
        return [stamp(start), stamp(end)];
      }
    };
  }

  it('offers the seven single presets, in order', () => {
    const h = makeDeps();
    const c = build(h.deps);
    expect(c.api.singlePresets.value.map((p) => p.label)).toEqual([
      'Now',
      'Today',
      'Yesterday',
      'Start of week',
      'Start of month',
      'End of month',
      'Start of year'
    ]);
    c.dispose();
  });

  it('computes every single preset from the pinned clock', () => {
    const p = presets();

    expect(p.singleAt('Now')).toBe('2026-08-23 15:30:45.000');
    expect(p.singleAt('Today')).toBe('2026-08-23 00:00:00.000');
    expect(p.singleAt('Yesterday')).toBe('2026-08-22 00:00:00.000');
    // Sunday walks BACK to Monday the 17th, not forward to the 24th.
    expect(p.singleAt('Start of week')).toBe('2026-08-17 00:00:00.000');
    expect(p.singleAt('Start of month')).toBe('2026-08-01 00:00:00.000');
    // 31 days in August, and the end of the day rather than its start.
    expect(p.singleAt('End of month')).toBe('2026-08-31 23:59:59.999');
    expect(p.singleAt('Start of year')).toBe('2026-01-01 00:00:00.000');

    p.c.dispose();
  });

  it('offers the twelve range presets, in order', () => {
    const h = makeDeps();
    const c = build(h.deps);
    expect(c.api.rangePresets.value.map((p) => p.label)).toEqual([
      'Today',
      'Yesterday',
      'This week',
      'Last week',
      'This month',
      'Last month',
      'This quarter',
      'Last quarter',
      'Last 7 days',
      'Last 30 days',
      'Last 90 days',
      'This year'
    ]);
    c.dispose();
  });

  it('computes the day and week ranges from the pinned clock', () => {
    const p = presets();

    expect(p.rangeAt('Today')).toEqual(['2026-08-23 00:00:00.000', '2026-08-23 23:59:59.999']);
    expect(p.rangeAt('Yesterday')).toEqual(['2026-08-22 00:00:00.000', '2026-08-22 23:59:59.999']);
    // This week is Monday 17th through the end of today, a Sunday.
    expect(p.rangeAt('This week')).toEqual(['2026-08-17 00:00:00.000', '2026-08-23 23:59:59.999']);
    // Last week is the seven whole days before it, Monday to Sunday.
    expect(p.rangeAt('Last week')).toEqual(['2026-08-10 00:00:00.000', '2026-08-16 23:59:59.999']);

    p.c.dispose();
  });

  it('computes the month and quarter ranges from the pinned clock', () => {
    const p = presets();

    expect(p.rangeAt('This month')).toEqual(['2026-08-01 00:00:00.000', '2026-08-23 23:59:59.999']);
    // Last month ends on the 31st of July — `new Date(y, m, 0)`, not a hardcoded 30.
    expect(p.rangeAt('Last month')).toEqual(['2026-07-01 00:00:00.000', '2026-07-31 23:59:59.999']);
    // August is in Q3, which starts in July.
    expect(p.rangeAt('This quarter')).toEqual([
      '2026-07-01 00:00:00.000',
      '2026-08-23 23:59:59.999'
    ]);
    // Q2 is April through June, and its end is the day before Q3 starts.
    expect(p.rangeAt('Last quarter')).toEqual([
      '2026-04-01 00:00:00.000',
      '2026-06-30 23:59:59.999'
    ]);

    p.c.dispose();
  });

  it('computes the rolling-window and year ranges from the pinned clock', () => {
    const p = presets();

    expect(p.rangeAt('Last 7 days')).toEqual([
      '2026-08-16 00:00:00.000',
      '2026-08-23 23:59:59.999'
    ]);
    expect(p.rangeAt('Last 30 days')).toEqual([
      '2026-07-24 00:00:00.000',
      '2026-08-23 23:59:59.999'
    ]);
    // 90 days back crosses three month lengths, which is what `setDate` is for.
    expect(p.rangeAt('Last 90 days')).toEqual([
      '2026-05-25 00:00:00.000',
      '2026-08-23 23:59:59.999'
    ]);
    expect(p.rangeAt('This year')).toEqual(['2026-01-01 00:00:00.000', '2026-08-23 23:59:59.999']);

    p.c.dispose();
  });

  it('steps a quarter back across the year boundary', () => {
    // January is Q1, so "Last quarter" has to land in the PREVIOUS year — `new Date(y, -3, 1)`
    // rolls the year over, which is the only reason the expression works at all.
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'));
    const p = presets();

    expect(p.rangeAt('This quarter')).toEqual([
      '2026-01-01 00:00:00.000',
      '2026-01-15 23:59:59.999'
    ]);
    expect(p.rangeAt('Last quarter')).toEqual([
      '2025-10-01 00:00:00.000',
      '2025-12-31 23:59:59.999'
    ]);
    expect(p.rangeAt('Last month')).toEqual(['2025-12-01 00:00:00.000', '2025-12-31 23:59:59.999']);
    expect(p.singleAt('Start of week')).toBe('2026-01-12 00:00:00.000');

    p.c.dispose();
  });

  it('handles a Monday, where the week arithmetic must not move at all', () => {
    vi.setSystemTime(new Date('2026-08-24T09:00:00.000Z')); // the Monday after the anchor
    const p = presets();

    expect(p.singleAt('Start of week')).toBe('2026-08-24 00:00:00.000');
    expect(p.rangeAt('This week')).toEqual(['2026-08-24 00:00:00.000', '2026-08-24 23:59:59.999']);
    expect(p.rangeAt('Last week')).toEqual(['2026-08-17 00:00:00.000', '2026-08-23 23:59:59.999']);

    p.c.dispose();
  });

  it('handles February in a non-leap year', () => {
    vi.setSystemTime(new Date('2026-02-10T12:00:00.000Z'));
    const p = presets();
    expect(p.singleAt('End of month')).toBe('2026-02-28 23:59:59.999');
    p.c.dispose();
  });

  it('handles February in a leap year', () => {
    vi.setSystemTime(new Date('2028-02-10T12:00:00.000Z'));
    const p = presets();
    expect(p.singleAt('End of month')).toBe('2028-02-29 23:59:59.999');
    p.c.dispose();
  });
});
