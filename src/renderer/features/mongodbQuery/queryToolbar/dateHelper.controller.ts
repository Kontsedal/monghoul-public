/**
 * The toolbar's date-expression helper: no tRPC or bus, with `clipboard` and `toast` deps. The DOM
 * refs, the document listeners and `getPopoverStyle` live in `dateHelper.bridge.ts`.
 *
 * `consumePendingYearChange()`, the module signal `ThemedYearsDropdown` sets in the same call
 * stack, is a plain function read in the month-change handlers; the bridge test covers its year
 * branch through the real dropdown.
 *
 * `copyTimer` is cleared before re-arming and on dispose, so a second copy keeps its checkmark and
 * an unmount leaks nothing. Both are pinned.
 */

import { type CtrlApi, computed, defineController, signal } from '@kontsedal/olas-core';
import type { DayRange } from '@renderer/platform/viewTypes';
import { consumePendingYearChange } from '@renderer/utils/pendingYearChange';
import {
  DATE_FORMATS,
  type DateDialect,
  type DateSpec,
  dateNoteOf,
  renderDateCode
} from './dateHelper.dialects';
import type { Mode, OutputFormat, RangePreset, SinglePreset } from './dateHelper.types';
import {
  formatDuration,
  formatInTimezone,
  getTimezoneOptions,
  nowInTimezone,
  toISOInTimezone
} from './timezoneHelpers';

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function endOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

function getSinglePresets(tz: string): SinglePreset[] {
  const n = nowInTimezone(tz);
  const today = new Date(n.year, n.month, n.day);
  const wd = n.weekday;

  return [
    {
      label: 'Now',
      getDate: () => {
        const f = nowInTimezone(tz);
        return new Date(f.year, f.month, f.day, f.hours, f.minutes, f.seconds);
      }
    },
    { label: 'Today', getDate: () => today },
    {
      label: 'Yesterday',
      getDate: () => {
        const d = new Date(today);
        d.setDate(d.getDate() - 1);
        return d;
      }
    },
    {
      label: 'Start of week',
      getDate: () => {
        const d = new Date(today);
        d.setDate(d.getDate() - ((wd + 6) % 7));
        return d;
      }
    },
    { label: 'Start of month', getDate: () => new Date(n.year, n.month, 1) },
    {
      label: 'End of month',
      getDate: () => endOfDay(new Date(n.year, n.month + 1, 0))
    },
    { label: 'Start of year', getDate: () => new Date(n.year, 0, 1) }
  ];
}

function getRangePresets(tz: string): RangePreset[] {
  const n = nowInTimezone(tz);
  const now = new Date(n.year, n.month, n.day, n.hours, n.minutes, n.seconds);
  const today = new Date(n.year, n.month, n.day);
  const wd = n.weekday;

  return [
    { label: 'Today', getRange: () => ({ start: today, end: endOfDay(now) }) },
    {
      label: 'Yesterday',
      getRange: () => {
        const d = new Date(today);
        d.setDate(d.getDate() - 1);
        return { start: d, end: endOfDay(d) };
      }
    },
    {
      label: 'This week',
      getRange: () => {
        const s = new Date(today);
        s.setDate(s.getDate() - ((wd + 6) % 7));
        return { start: s, end: endOfDay(now) };
      }
    },
    {
      label: 'Last week',
      getRange: () => {
        const s = new Date(today);
        s.setDate(s.getDate() - ((wd + 6) % 7) - 7);
        const e = new Date(s);
        e.setDate(e.getDate() + 6);
        return { start: s, end: endOfDay(e) };
      }
    },
    {
      label: 'This month',
      getRange: () => ({
        start: new Date(n.year, n.month, 1),
        end: endOfDay(now)
      })
    },
    {
      label: 'Last month',
      getRange: () => ({
        start: new Date(n.year, n.month - 1, 1),
        end: endOfDay(new Date(n.year, n.month, 0))
      })
    },
    {
      label: 'This quarter',
      getRange: () => {
        const q = Math.floor(n.month / 3);
        return { start: new Date(n.year, q * 3, 1), end: endOfDay(now) };
      }
    },
    {
      label: 'Last quarter',
      getRange: () => {
        const q = Math.floor(n.month / 3);
        return {
          start: new Date(n.year, (q - 1) * 3, 1),
          end: endOfDay(new Date(n.year, q * 3, 0))
        };
      }
    },
    {
      label: 'Last 7 days',
      getRange: () => {
        const s = new Date(today);
        s.setDate(s.getDate() - 7);
        return { start: s, end: endOfDay(now) };
      }
    },
    {
      label: 'Last 30 days',
      getRange: () => {
        const s = new Date(today);
        s.setDate(s.getDate() - 30);
        return { start: s, end: endOfDay(now) };
      }
    },
    {
      label: 'Last 90 days',
      getRange: () => {
        const s = new Date(today);
        s.setDate(s.getDate() - 90);
        return { start: s, end: endOfDay(now) };
      }
    },
    {
      label: 'This year',
      getRange: () => ({ start: new Date(n.year, 0, 1), end: endOfDay(now) })
    }
  ];
}

/**
 * Single mode holds one 196px calendar and a column of presets: 20px of padding, the calendar, the
 * 17px divider and gap, and a preset column wide enough for `Start of month`.
 */
const POPOVER_WIDTH_SINGLE = 380;
/**
 * Range mode: 20px of padding, two 196px calendars with a 17px divider between them, the preset
 * divider, and two preset columns wide enough for `Last 30 days`.
 */
const POPOVER_WIDTH_RANGE = 640;
/** The copy-check reset delay. */
const COPIED_RESET_MS = 1500;

/** A picked calendar day (local midnight) as `YYYY-MM-DD`. */
const dayOf = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/**
 * The helper of a MongoDB query (no props) or of a SQL draft (its engine): one helper, one
 * panel, the engine's own output words (`dateHelper.dialects.ts`).
 */
export const dateHelperController = defineController((ctx, props?: { dialect: DateDialect }) => {
  const dialect: DateDialect = props?.dialect ?? 'mongodb';
  const formats = DATE_FORMATS[dialect];
  const open = signal(false);

  const mode = signal<Mode>('range');
  const format = signal<OutputFormat>(formats[0]?.key ?? 'newDate');
  /** A format that names a calendar day only: the time fields do nothing. */
  const dateOnly = computed(() => formats.some((f) => f.key === format.value && f.dateOnly));
  const timezone = signal('UTC');
  const copied = signal(false);
  const activePreset = signal<string | null>(null);

  const singleDate = signal<Date | undefined>(startOfDay(new Date()));
  const singleHours = signal(0);
  const singleMinutes = signal(0);
  const singleSeconds = signal(0);

  /**
   * `DayRange`, not `DayRange | undefined`. It is initialised here and every write is either a
   * whole `set` or a field-by-field `update`, so there is never a moment where it is unset — and
   * the optional type buys four `prev ? … : { from: date }` fallbacks for a state nothing
   * produces. Narrowing the signal makes each of those a type error instead of a dead branch. The
   * api still publishes it as `DayRange | undefined`, which is what react-day-picker's `selected`
   * prop takes.
   */
  const range = signal<DayRange>({
    from: startOfDay(new Date()),
    to: new Date()
  });
  const startHours = signal(0);
  const startMinutes = signal(0);
  const startSeconds = signal(0);
  const endHours = signal(23);
  const endMinutes = signal(59);
  const endSeconds = signal(59);

  // The calendars' displayed months are controlled, so presets can move them.
  const displayMonth = signal<Date | undefined>(undefined);
  const displayMonthTo = signal<Date | undefined>(undefined);

  const singlePresets = computed(() => getSinglePresets(timezone.value));
  const rangePresets = computed(() => getRangePresets(timezone.value));
  // No reactive read — evaluated once and cached for the controller's life.
  const timezoneOptions = computed(() => getTimezoneOptions());
  const popoverWidth = computed(() =>
    mode.value === 'range' ? POPOVER_WIDTH_RANGE : POPOVER_WIDTH_SINGLE
  );

  /**
   * Reading `timezone.value` here is what makes `outputCode` track the timezone: the computed
   * calls this, so the read is registered against it.
   */
  const partsToUTCISO = (date: Date, h: number, m: number, s: number) => {
    const tz = timezone.value;
    const guess = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), h, m, s));
    const rendered = toISOInTimezone(guess, tz);
    const renderedDate = new Date(rendered);
    const driftMs = renderedDate.getTime() - guess.getTime();
    const corrected = new Date(guess.getTime() - driftMs);
    return corrected.toISOString();
  };

  /** What the helper has picked, as UTC instants and calendar days. */
  const spec = computed((): DateSpec => {
    if (mode.value === 'single') {
      const d = singleDate.value;
      return d
        ? {
            mode: 'single',
            iso: partsToUTCISO(d, singleHours.value, singleMinutes.value, singleSeconds.value),
            day: dayOf(d)
          }
        : { mode: 'single' };
    }
    const r = range.value;
    if (!r?.from) return { mode: 'range' };
    const from = partsToUTCISO(r.from, startHours.value, startMinutes.value, startSeconds.value);
    return {
      mode: 'range',
      from,
      fromDay: dayOf(r.from),
      ...(r.to
        ? {
            to: partsToUTCISO(r.to, endHours.value, endMinutes.value, endSeconds.value),
            toDay: dayOf(r.to)
          }
        : {})
    };
  });

  const outputCode = computed(() => renderDateCode(dialect, format.value, spec.value));

  /** The line under the output: how the server compares the value, or keeps it. */
  const outputNote = computed(() => dateNoteOf(dialect, format.value, spec.value));

  /**
   * The same instant written in the chosen zone, and how long a range lasts.
   *
   * `outputCode` is UTC, because that is what MongoDB stores. The user picked a wall-clock time in
   * whichever zone the dropdown is on, so without this line the two can only be compared by doing
   * the offset arithmetic by hand. `null` when nothing is picked, which is when the code itself is
   * the placeholder comment.
   */
  const outputSummary = computed<string | null>(() => {
    const tz = timezone.value;
    if (mode.value === 'single') {
      const d = singleDate.value;
      if (!d) return null;
      return formatInTimezone(
        partsToUTCISO(d, singleHours.value, singleMinutes.value, singleSeconds.value),
        tz
      );
    }
    const r = range.value;
    if (!r?.from) return null;
    const from = formatInTimezone(
      partsToUTCISO(r.from, startHours.value, startMinutes.value, startSeconds.value),
      tz
    );
    if (!r.to) return from;
    const to = formatInTimezone(
      partsToUTCISO(r.to, endHours.value, endMinutes.value, endSeconds.value),
      tz
    );
    return `${from}  →  ${to}`;
  });

  /** Range mode only, and only once both ends are picked. */
  const outputSpan = computed<string | null>(() => {
    if (mode.value !== 'range') return null;
    const r = range.value;
    if (!r?.from || !r.to) return null;
    const from = new Date(
      partsToUTCISO(r.from, startHours.value, startMinutes.value, startSeconds.value)
    );
    const to = new Date(partsToUTCISO(r.to, endHours.value, endMinutes.value, endSeconds.value));
    return formatDuration(to.getTime() - from.getTime());
  });

  /**
   * Which time fields have a date to belong to.
   *
   * The hour/minute/second spinners are disabled without their date: editable with nothing
   * selected, the output reads "// Select a date" and the numbers next to it do nothing at all,
   * in either mode and for either end of a range. `format` and `timezone` stay live — they
   * describe the output rather than a particular date, and a user setting them before picking is
   * choosing a preference.
   */
  // A day-only format (a SQL DATE) has no time to edit.
  const canEditSingleTime = computed(() => singleDate.value !== undefined && !dateOnly.value);
  const canEditStartTime = computed(() => range.value?.from !== undefined && !dateOnly.value);
  const canEditEndTime = computed(() => range.value?.to !== undefined && !dateOnly.value);

  /**
   * Plain `let`, not a signal: nothing renders the timer handle, and it must survive the write it
   * schedules. Cleared before re-arming (a second copy) and at dispose.
   */
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  ctx.onDispose(() => {
    if (copyTimer) clearTimeout(copyTimer);
  });

  return {
    open,
    toggle() {
      open.update((v) => !v);
    },
    close() {
      open.set(false);
    },
    popoverWidth,

    mode,
    setMode(v: Mode) {
      mode.set(v);
    },
    format,
    /** The engine's output choices and its name. */
    formats,
    dialect,
    setFormat(v: OutputFormat) {
      format.set(v);
    },
    timezone,
    setTimezone(v: string) {
      timezone.set(v);
    },
    timezoneOptions,

    singleDate,
    selectSingleDate(date: Date | undefined) {
      singleDate.set(date);
      activePreset.set(null);
      if (date) displayMonth.set(new Date(date.getFullYear(), date.getMonth(), 1));
    },
    singleHours,
    singleMinutes,
    singleSeconds,
    setSingleHours(v: number) {
      singleHours.set(v);
    },
    setSingleMinutes(v: number) {
      singleMinutes.set(v);
    },
    setSingleSeconds(v: number) {
      singleSeconds.set(v);
    },

    range,
    selectRangeFrom(date: Date | undefined) {
      range.update((prev) => ({ ...prev, from: date }));
      activePreset.set(null);
    },
    selectRangeTo(date: Date | undefined) {
      range.update((prev) => ({ ...prev, to: date }));
      activePreset.set(null);
    },
    startHours,
    startMinutes,
    startSeconds,
    endHours,
    endMinutes,
    endSeconds,
    setStartHours(v: number) {
      startHours.set(v);
    },
    setStartMinutes(v: number) {
      startMinutes.set(v);
    },
    setStartSeconds(v: number) {
      startSeconds.set(v);
    },
    setEndHours(v: number) {
      endHours.set(v);
    },
    setEndMinutes(v: number) {
      endMinutes.set(v);
    },
    setEndSeconds(v: number) {
      endSeconds.set(v);
    },

    displayMonth,
    displayMonthTo,
    setDisplayMonth(month: Date) {
      displayMonth.set(month);
    },
    setDisplayMonthTo(month: Date) {
      displayMonthTo.set(month);
    },

    singlePresets,
    rangePresets,
    activePreset,
    applySinglePreset(preset: SinglePreset) {
      const d = preset.getDate();
      singleDate.set(startOfDay(d));
      singleHours.set(d.getHours());
      singleMinutes.set(d.getMinutes());
      singleSeconds.set(d.getSeconds());
      activePreset.set(preset.label);
      displayMonth.set(new Date(d.getFullYear(), d.getMonth(), 1));
    },
    applyRangePreset(preset: RangePreset) {
      const { start, end } = preset.getRange();
      range.set({ from: start, to: end });
      startHours.set(start.getHours());
      startMinutes.set(start.getMinutes());
      startSeconds.set(start.getSeconds());
      endHours.set(end.getHours());
      endMinutes.set(end.getMinutes());
      endSeconds.set(end.getSeconds());
      activePreset.set(preset.label);
      displayMonth.set(new Date(start.getFullYear(), start.getMonth(), 1));
      displayMonthTo.set(new Date(end.getFullYear(), end.getMonth(), 1));
    },

    canEditSingleTime,
    canEditStartTime,
    canEditEndTime,
    outputCode,
    outputNote,
    outputSummary,
    outputSpan,
    copied,
    copy(): void {
      // `peek()` snapshots the code at click.
      ctx.deps.clipboard
        .writeText(outputCode.peek())
        .then(() => {
          copied.set(true);
          ctx.deps.toast.success('Date code copied');
          if (copyTimer) clearTimeout(copyTimer);
          copyTimer = setTimeout(() => {
            copied.set(false);
            copyTimer = null;
          }, COPIED_RESET_MS);
        })
        .catch(() => ctx.deps.toast.error('Failed to copy'));
    },

    setSingleTimeNow() {
      const n = new Date();
      singleHours.set(n.getHours());
      singleMinutes.set(n.getMinutes());
      singleSeconds.set(n.getSeconds());
    },
    setSingleTimeMidnight() {
      singleHours.set(0);
      singleMinutes.set(0);
      singleSeconds.set(0);
    },
    setRangeAllDay() {
      startHours.set(0);
      startMinutes.set(0);
      startSeconds.set(0);
      endHours.set(23);
      endMinutes.set(59);
      endSeconds.set(59);
    },
    setRangeEndNow() {
      const n = new Date();
      endHours.set(n.getHours());
      endMinutes.set(n.getMinutes());
      endSeconds.set(n.getSeconds());
    },

    // The month-change handlers also apply a year change the years dropdown left pending.
    singleMonthChange(month: Date) {
      displayMonth.set(month);
      const yc = consumePendingYearChange();
      const d = singleDate.peek();
      if (yc && d) {
        const updated = new Date(d);
        updated.setFullYear(updated.getFullYear() + yc.to - yc.from);
        singleDate.set(updated);
        activePreset.set(null);
      }
    },
    rangeFromMonthChange(month: Date) {
      displayMonth.set(month);
      const yc = consumePendingYearChange();
      const r = range.peek();
      if (yc && r?.from) {
        const updated = new Date(r.from);
        updated.setFullYear(updated.getFullYear() + yc.to - yc.from);
        range.update((prev) => ({ ...prev, from: updated }));
        activePreset.set(null);
      }
    },
    rangeToMonthChange(month: Date) {
      displayMonthTo.set(month);
      const yc = consumePendingYearChange();
      const r = range.peek();
      if (yc && r?.to) {
        const updated = new Date(r.to);
        updated.setFullYear(updated.getFullYear() + yc.to - yc.from);
        range.update((prev) => ({ ...prev, to: updated }));
        activePreset.set(null);
      }
    }
  };
});

export type DateHelperApi = CtrlApi<typeof dateHelperController>;
