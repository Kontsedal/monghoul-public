import { ThemedMonthsDropdown, ThemedYearsDropdown } from '@renderer/components/dayPickerDropdown';
import {
  getTimezoneOptions,
  nowInTimezone,
  toISOInTimezone
} from '@renderer/features/mongodbQuery/queryToolbar/timezoneHelpers';
import { Select } from '@renderer/primitives/form/select';
import type { DateTextCodec } from '@renderer/results/values/dateText';
import { cn } from '@renderer/utils/cn';
import { consumePendingYearChange } from '@renderer/utils/pendingYearChange';
import type React from 'react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { DayPicker } from 'react-day-picker';

/*
 * The calendar of a date cell edit: the month grid, the clock and the zone, and the quick
 * presets. It is the body of `DateInput`'s popover (`dateTimeInputs.tsx`), and a component of its
 * own so that the anchored editor draws the same calendar in its layer.
 *
 * The state is in `useDateCalendar`, and the owner of the field holds it, not the panel. So a
 * calendar that closes and opens again keeps the zone and the month.
 */

const NAV_START = new Date(1800, 0);

/** The local Date of a calendar day; `new Date(y, ...)` reads a year below 100 as 1900 and more. */
function localDay(year: number, month: number, day: number): Date {
  const date = new Date(year, month, day);
  date.setFullYear(year);
  return date;
}
const NAV_END = new Date(2200, 11);

/**
 * The date and time controls a cell edit opens: two-digit segments that roll over, a compact
 * hh:mm:ss input built from them, the quick presets, and the calendar popover.
 *
 * They are here rather than in `editInputs.tsx` because the segment behaviour is the fiddly part —
 * caret placement, wrap-around, and paste — and it is shared with the date helper rather than
 * owned by the cell editor.
 */

function TimeSegment({
  value,
  max,
  onChange,
  onNext
}: {
  value: number;
  max: number;
  onChange: (v: number) => void;
  onNext?: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [focused, setFocused] = useState(false);
  /**
   * The digits typed so far, or `null` when not mid-edit. The same shape as
   * `dateHelper.view.tsx`'s `TimeSegment`, which is the other copy of this widget.
   */
  const [buf, setBuf] = useState<string | null>(null);

  const step = useCallback(
    (delta: number) => onChange((value + delta + max + 1) % (max + 1)),
    [value, max, onChange]
  );

  const commitBuf = useCallback(
    (raw: string) => {
      const n = parseInt(raw, 10);
      if (!Number.isNaN(n)) onChange(Math.min(max, Math.max(0, n)));
      setBuf(null);
    },
    [max, onChange]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        step(1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        step(-1);
      } else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
        if (onNext) {
          e.preventDefault();
          if (buf) commitBuf(buf);
          onNext();
        }
      } else if (e.key === 'Escape') {
        setBuf(null);
        ref.current?.blur();
      } else if (e.key === 'Enter') {
        if (buf) commitBuf(buf);
        ref.current?.blur();
      } else if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        const next = (buf ?? '') + e.key;
        if (next.length >= 2) {
          commitBuf(next);
          onNext?.();
        } else {
          setBuf(next);
        }
      }
    },
    [step, commitBuf, onNext, buf]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      e.preventDefault();
      step(e.deltaY < 0 ? 1 : -1);
    },
    [step]
  );

  const display = buf ? buf.padStart(2, '0').slice(-2) : value.toString().padStart(2, '0');

  return (
    <span
      ref={ref}
      tabIndex={0}
      role="spinbutton"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      data-own-focus-ring
      onKeyDown={handleKeyDown}
      onWheel={handleWheel}
      onFocus={() => {
        setFocused(true);
        setBuf(null);
      }}
      onBlur={() => {
        setFocused(false);
        if (buf) commitBuf(buf);
      }}
      className={cn(
        'inline-flex items-center justify-center w-[22px] h-[22px] text-11 font-mono font-medium cursor-text select-none rounded transition-colors duration-100',
        // A focused segment keeps its primary fill on hover.
        focused ? 'text-background bg-primary' : 'text-foreground bg-transparent hover:bg-hover'
      )}
      style={{ caretColor: 'transparent' }}
    >
      {display}
    </span>
  );
}

function CompactTimeInput({
  hours,
  minutes,
  seconds,
  onHoursChange,
  onMinutesChange,
  onSecondsChange
}: {
  hours: number;
  minutes: number;
  seconds: number;
  onHoursChange: (v: number) => void;
  onMinutesChange: (v: number) => void;
  onSecondsChange: (v: number) => void;
}) {
  const minutesRef = useRef<HTMLSpanElement>(null);
  const secondsRef = useRef<HTMLSpanElement>(null);

  return (
    // `border-control`, not `border`: this box is a form control standing beside the timezone
    // `Select`, and the two borders have to be the same brightness.
    <div
      className="inline-flex items-center gap-px rounded-md border px-0.5"
      style={{
        borderColor: 'var(--color-border-control)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
    >
      <TimeSegment
        value={hours}
        max={23}
        onChange={onHoursChange}
        onNext={() =>
          minutesRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus()
        }
      />
      <span
        className="text-11 font-mono font-medium leading-none"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        :
      </span>
      <span ref={minutesRef}>
        <TimeSegment
          value={minutes}
          max={59}
          onChange={onMinutesChange}
          onNext={() =>
            secondsRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus()
          }
        />
      </span>
      <span
        className="text-11 font-mono font-medium leading-none"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        :
      </span>
      <span ref={secondsRef}>
        <TimeSegment value={seconds} max={59} onChange={onSecondsChange} />
      </span>
    </div>
  );
}

function getDatePresets(tz: string) {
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
    // The date helper's words.
    { label: 'Start of month', getDate: () => new Date(n.year, n.month, 1) },
    { label: 'Start of year', getDate: () => new Date(n.year, 0, 1) }
  ];
}

/** What the calendar reads and changes, held by the owner of the field. */
export interface DateCalendarState {
  codec: DateTextCodec;
  timezone: string;
  setTimezone: (zone: string) => void;
  displayMonth: Date | undefined;
  setDisplayMonth: (month: Date | undefined) => void;
  parsed: {
    year: number;
    month: number;
    day: number;
    hours: number;
    minutes: number;
    seconds: number;
    ms: number;
    calendarDate: Date;
  };
  emitDate: (year: number, month: number, day: number, h: number, m: number, s: number) => void;
}

/** The state of a date field's calendar: the shown month, the zone, and the parsed value. */
export function useDateCalendar(
  value: string,
  codec: DateTextCodec,
  onValueChange: (val: string) => void
): DateCalendarState {
  const [displayMonth, setDisplayMonth] = useState<Date | undefined>(undefined);
  const [pickedZone, setTimezone] = useState('UTC');
  // A type with no zone reads and writes UTC parts, which are its wall clock.
  const timezone = codec.zoned ? pickedZone : 'UTC';

  // Parse current value into parts in the selected timezone
  const parsed = useMemo(() => {
    const effectiveTz =
      timezone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : timezone;

    /** The wall-clock parts of `d` in the SELECTED zone, plus the local Date the calendar draws. */
    const partsIn = (d: Date) => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: effectiveTz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).formatToParts(d);
      const get = (type: Intl.DateTimeFormatPartTypes) =>
        parseInt(parts.find((p) => p.type === type)?.value ?? '0', 10);
      const year = get('year');
      const month = get('month') - 1; // 0-indexed
      const day = get('day');
      return {
        year,
        month,
        day,
        hours: get('hour'),
        minutes: get('minute'),
        seconds: get('second'),
        // The milliseconds stay through a pick of the day or the clock.
        ms: d.getUTCMilliseconds(),
        calendarDate: localDay(year, month, day)
      };
    };

    try {
      const d = codec.parse(value);
      if (d) return partsIn(d);
      // An unparseable value opens the picker on today in the SELECTED zone, through the same
      // path as the branch above. UTC parts would offer the wrong day near midnight in every
      // other zone, and would mix into the LOCAL `new Date(y, m, d)` the calendar renders.
      return { ...partsIn(new Date()), hours: 0, minutes: 0, seconds: 0, ms: 0 };
    } catch {
      // Only an unusable `effectiveTz` reaches here, so the zone cannot be consulted at all.
      // Local parts, which is the zone `calendarDate`'s constructor is in either way.
      const now = new Date();
      return {
        year: now.getFullYear(),
        month: now.getMonth(),
        day: now.getDate(),
        hours: 0,
        minutes: 0,
        seconds: 0,
        ms: 0,
        calendarDate: new Date(now.getFullYear(), now.getMonth(), now.getDate())
      };
    }
  }, [value, timezone, codec]);

  // Convert wall-clock parts in the selected timezone to a UTC ISO string.
  // Strategy: guess a UTC Date, format it in the timezone, measure the drift, and correct.
  const emitDate = useCallback(
    (year: number, month: number, day: number, h: number, m: number, s: number) => {
      // Start with a UTC guess assuming parts are UTC. `Date.UTC` reads a year below 100 as
      // 1900 and more, so the year is set again.
      const guess = new Date(Date.UTC(year, month, day, h, m, s));
      guess.setUTCFullYear(year);
      // See what that instant looks like in the target timezone
      const rendered = toISOInTimezone(guess, timezone);
      const renderedDate = new Date(rendered);
      // Compute drift: how far the rendered time is from the guess
      const driftMs = renderedDate.getTime() - guess.getTime();
      // Correct by subtracting the drift
      // The zone's text has whole seconds, so the milliseconds join after the drift.
      const corrected = new Date(guess.getTime() - driftMs + parsed.ms);
      // The codec may keep the text's own fraction past milliseconds (a SQL timestamp's).
      onValueChange(codec.format(corrected, value));
    },
    [onValueChange, timezone, codec, parsed.ms, value]
  );

  return {
    codec,
    timezone,
    setTimezone,
    displayMonth,
    setDisplayMonth,
    parsed,
    emitDate
  };
}

/** The month grid, the clock and the zone, and the presets: the body of a date popover. */
export function DateCalendar({ calendar }: { calendar: DateCalendarState }): React.JSX.Element {
  const { codec, timezone, setTimezone, displayMonth, setDisplayMonth, parsed, emitDate } =
    calendar;
  const timezoneOptions = useMemo(() => getTimezoneOptions(), []);

  const handleDaySelect = useCallback(
    (day: Date | undefined) => {
      if (day) {
        emitDate(
          day.getFullYear(),
          day.getMonth(),
          day.getDate(),
          parsed.hours,
          parsed.minutes,
          parsed.seconds
        );
        setDisplayMonth(new Date(day.getFullYear(), day.getMonth(), 1));
      }
    },
    [emitDate, parsed.hours, parsed.minutes, parsed.seconds, setDisplayMonth]
  );

  return (
    <div className="p-2 flex flex-col gap-1.5">
      <div className="date-helper-calendar">
        <DayPicker
          mode="single"
          captionLayout="dropdown"
          // A value before 1800 opens on its own year.
          startMonth={
            parsed.year < NAV_START.getFullYear() ? localDay(parsed.year, 0, 1) : NAV_START
          }
          endMonth={NAV_END}
          month={displayMonth ?? parsed.calendarDate}
          onMonthChange={(month) => {
            setDisplayMonth(month);
            const yc = consumePendingYearChange();
            if (yc) {
              const diff = yc.to - yc.from;
              emitDate(
                parsed.year + diff,
                parsed.month,
                parsed.day,
                parsed.hours,
                parsed.minutes,
                parsed.seconds
              );
            }
          }}
          selected={parsed.calendarDate}
          onSelect={handleDaySelect}
          weekStartsOn={1}
          showOutsideDays
          components={{
            MonthsDropdown: ThemedMonthsDropdown,
            YearsDropdown: ThemedYearsDropdown
          }}
        />
      </div>

      {/* Time + timezone; a date alone has neither, a type with no zone no zone */}
      {codec.withTime && (
        <div
          className="flex items-center gap-1.5 pt-1.5"
          style={{ borderTop: '1px solid var(--color-border)' }}
        >
          {codec.zoned && (
            <div style={{ width: 80 }}>
              <Select
                options={timezoneOptions}
                value={timezone}
                onChange={setTimezone}
                selectSize="xs"
                disableFocusRing
                searchable
              />
            </div>
          )}
          <CompactTimeInput
            hours={parsed.hours}
            minutes={parsed.minutes}
            seconds={parsed.seconds}
            onHoursChange={(h) =>
              emitDate(parsed.year, parsed.month, parsed.day, h, parsed.minutes, parsed.seconds)
            }
            onMinutesChange={(m) =>
              emitDate(parsed.year, parsed.month, parsed.day, parsed.hours, m, parsed.seconds)
            }
            onSecondsChange={(s) =>
              emitDate(parsed.year, parsed.month, parsed.day, parsed.hours, parsed.minutes, s)
            }
          />
        </div>
      )}

      <div
        className="flex items-center gap-0.5 flex-wrap pt-1.5"
        style={{ borderTop: '1px solid var(--color-border)' }}
      >
        {getDatePresets(timezone).map((p) => (
          <button
            type="button"
            key={p.label}
            data-testid={`edit-date-preset-${p.label}`}
            onClick={() => {
              const d = p.getDate();
              emitDate(
                d.getFullYear(),
                d.getMonth(),
                d.getDate(),
                d.getHours(),
                d.getMinutes(),
                d.getSeconds()
              );
              setDisplayMonth(new Date(d.getFullYear(), d.getMonth(), 1));
            }}
            className="px-1.5 py-0.5 rounded-md text-10 font-medium transition-colors border border-[var(--color-border-control)] bg-background-secondary text-foreground-secondary hover:bg-hover hover:text-foreground"
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
}
