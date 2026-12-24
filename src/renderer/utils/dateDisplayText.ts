/**
 * The date display format and the text of a displayed date, with no React: the logic layer
 * formats dates through this module. `dateDisplayFormat.tsx` adds the
 * hook and the drawn date, and exports this module's names too.
 */

export type DateDisplayFormat = 'iso' | 'local' | 'relative' | 'unix';

export const DATE_DISPLAY_FORMAT_OPTIONS: { value: DateDisplayFormat; label: string }[] = [
  { value: 'iso', label: 'ISO 8601' },
  { value: 'local', label: 'Local' },
  { value: 'relative', label: 'Relative' },
  { value: 'unix', label: 'Unix (ms)' }
];

const VALID: ReadonlySet<string> = new Set<DateDisplayFormat>(['iso', 'local', 'relative', 'unix']);

export function isDateDisplayFormat(value: unknown): value is DateDisplayFormat {
  return typeof value === 'string' && VALID.has(value);
}

let currentFormat: DateDisplayFormat = 'iso';
const listeners = new Set<() => void>();

export function getCurrentDateDisplayFormat(): DateDisplayFormat {
  return currentFormat;
}

export function setCurrentDateDisplayFormat(format: DateDisplayFormat): void {
  if (format === currentFormat) return;
  currentFormat = format;
  for (const l of listeners) l();
}

/** Calls `listener` on each change of the format. */
export function subscribeDateDisplayFormat(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const RELATIVE_THRESHOLDS: { unit: Intl.RelativeTimeFormatUnit; ms: number }[] = [
  { unit: 'year', ms: 365.25 * 24 * 60 * 60 * 1000 },
  { unit: 'month', ms: 30.4375 * 24 * 60 * 60 * 1000 },
  { unit: 'day', ms: 24 * 60 * 60 * 1000 },
  { unit: 'hour', ms: 60 * 60 * 1000 },
  { unit: 'minute', ms: 60 * 1000 },
  { unit: 'second', ms: 1000 }
];

let cachedRtf: Intl.RelativeTimeFormat | null = null;
function getRtf(): Intl.RelativeTimeFormat {
  if (!cachedRtf) cachedRtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  return cachedRtf;
}

/**
 * Localized relative label via `Intl.RelativeTimeFormat` — "2 hours ago", and it
 * handles future dates, which the hand-rolled chrome formatters do not.
 *
 * Named `intlRelative` rather than `formatRelativeTime` because `utils/formatters.ts`
 * exports a DIFFERENT `formatRelativeTime`, hand-rolled and English-only. Two functions
 * of the same name in the same directory, returning different strings for one instant,
 * is a trap for whoever reads the import line next.
 */
function intlRelative(date: Date, now: number = Date.now()): string {
  const diffMs = date.getTime() - now;
  const absMs = Math.abs(diffMs);
  for (const { unit, ms } of RELATIVE_THRESHOLDS) {
    if (absMs >= ms || unit === 'second') {
      const value = Math.round(diffMs / ms);
      return getRtf().format(value, unit);
    }
  }
  return getRtf().format(0, 'second');
}

function toDate(input: Date | string | number): Date | null {
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

function absoluteString(date: Date): string {
  switch (currentFormat) {
    case 'local':
      return date.toLocaleString();
    case 'unix':
      return String(date.getTime());
    default:
      return date.toISOString();
  }
}

export function formatDateAbsolute(input: Date | string | number): string {
  const date = toDate(input);
  if (!date) return String(input);
  if (currentFormat === 'relative') return intlRelative(date);
  return absoluteString(date);
}

/**
 * The two pieces a displayed date is laid out from: the main text, and the parenthesised
 * relative suffix that follows it in a smaller muted span (absent for the `relative`
 * format, and for an input that is not a date at all).
 *
 * `formatDate` joins them, `formatDateNode` renders them, and the table's column auto-fit
 * measures them — the suffix at 0.85em with a 0.4em gap, which is the only reason this is
 * exported as parts rather than kept inside the two formatters: a date column measured
 * from the plain ISO string alone would come out one relative-suffix too narrow.
 */
export function dateDisplayParts(input: Date | string | number): {
  main: string;
  suffix: string | null;
} {
  const date = toDate(input);
  if (!date) return { main: String(input), suffix: null };
  if (currentFormat === 'relative') return { main: intlRelative(date), suffix: null };
  return { main: absoluteString(date), suffix: `(${intlRelative(date)})` };
}

/** The suffix's geometry, shared by the renderer and the auto-fit measurement. */
export const RELATIVE_SUFFIX_SCALE = 0.85;
export const RELATIVE_SUFFIX_GAP_EM = 0.4;

export function formatDate(input: Date | string | number): string {
  const { main, suffix } = dateDisplayParts(input);
  return suffix ? `${main} ${suffix}` : main;
}

const CALENDAR_TEXT = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2})(\.\d+)?)?$/;

/**
 * The Local form's two UTC formatters, made once: a grid draws and measures many cells, and
 * `toLocaleString` makes a formatter on each call. The options are the ones
 * `toLocaleDateString` and `toLocaleString` use.
 */
let calendarFormatters: { date: Intl.DateTimeFormat; dateTime: Intl.DateTimeFormat } | null = null;
function calendarFormattersOf() {
  calendarFormatters ??= {
    date: new Intl.DateTimeFormat(undefined, { timeZone: 'UTC' }),
    dateTime: new Intl.DateTimeFormat(undefined, {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    })
  };
  return calendarFormatters;
}

/**
 * A SQL `date` or zone-free `timestamp` text in the date display format, as an instant
 * draws, so one grid shows one date style. The value has no zone, so it is a wall clock:
 * ISO writes it with the `T` and keeps every digit, and Local reads it as UTC parts, so no zone
 * moves it, and keeps the server's fraction after the seconds. Relative and Unix
 * need an instant, so they keep the server's text (null), as does a text it cannot read
 * (`infinity`, a BC date, `2026-02-31`).
 */
export function formatCalendarText(text: string): string | null {
  const match = CALENDAR_TEXT.exec(text);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, fraction] = match;
  const year = Number(y);
  const date = new Date(
    Date.UTC(2000, Number(mo) - 1, Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0))
  );
  date.setUTCFullYear(year, Number(mo) - 1, Number(d));
  const valid =
    !Number.isNaN(date.getTime()) &&
    date.getUTCMonth() === Number(mo) - 1 &&
    date.getUTCDate() === Number(d) &&
    (h === undefined || (Number(h) < 24 && Number(mi) < 60 && Number(s) < 60));
  if (!valid) return null;
  switch (currentFormat) {
    case 'iso':
      return h === undefined ? text : `${y}-${mo}-${d}T${h}:${mi}:${s}${fraction ?? ''}`;
    case 'local': {
      const formatters = calendarFormattersOf();
      if (h === undefined) return formatters.date.format(date);
      // The server's fraction goes after the seconds, in the locale's own order.
      return formatters.dateTime
        .formatToParts(date)
        .map((part) => (part.type === 'second' ? `${part.value}${fraction ?? ''}` : part.value))
        .join('');
    }
    default:
      return null;
  }
}
