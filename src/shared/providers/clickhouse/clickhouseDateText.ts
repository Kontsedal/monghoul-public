/**
 * The calendar's text forms of ClickHouse's date types for a query parameter field (`{name:Type}`),
 * in the shape of the renderer's `DateTextCodec`. Pure. `Date` and `Date32`: `YYYY-MM-DD`;
 * `DateTime` (with or without a zone): `YYYY-MM-DD HH:MM:SS` with no fraction; `DateTime64(p[,
 * 'zone'])`: with up to `p` fraction digits. The text is the wall clock in the type's zone (or the
 * server's); the calendar reads and writes UTC parts, which are that wall clock. Unreadable text
 * opens the calendar on today and stays as typed.
 */
import { editBaseType } from './clickhouseEnum';

/** One text form: the renderer's `DateTextCodec`. */
export interface ClickhouseDateCodec {
  parse(text: string): Date | null;
  format(instant: Date, previous?: string): string;
  withTime: boolean;
  zoned: boolean;
  placeholder: string;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

const DATE_PART = String.raw`(\d{4})-(\d{2})-(\d{2})`;

/** The instant of UTC parts, or null when a part is out of range (`2026-02-31`, `25:00:00`). */
function utcParts(parts: (string | undefined)[], fraction: string | undefined): Date | null {
  const [y, mo, d, h = '0', mi = '0', s = '0'] = parts;
  const year = Number(y);
  const month = Number(mo) - 1;
  const day = Number(d);
  const [hour, minute, second] = [Number(h), Number(mi), Number(s)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  // The first three digits are the milliseconds, never rounded up into the next second.
  const ms = fraction ? Number(fraction.slice(1, 4).padEnd(3, '0')) : 0;
  const instant = new Date(Date.UTC(year, month, day, hour, minute, second, ms));
  instant.setUTCFullYear(year);
  const same =
    instant.getUTCFullYear() === year &&
    instant.getUTCMonth() === month &&
    instant.getUTCDate() === day;
  return same ? instant : null;
}

const dateText = (d: Date) =>
  `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const clockText = (d: Date) =>
  `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;

const DATE_RE = new RegExp(`^${DATE_PART}$`);

export const CLICKHOUSE_DATE_TEXT: ClickhouseDateCodec = {
  parse(text) {
    const match = DATE_RE.exec(text.trim());
    return match ? utcParts(match.slice(1), undefined) : null;
  },
  format: dateText,
  withTime: false,
  zoned: false,
  placeholder: 'YYYY-MM-DD'
};

/**
 * The form of a time with `digits` fraction digits (0 for `DateTime`). A pick keeps the fraction
 * the previous text had while its milliseconds match the instant's, so `.123456` stays.
 */
function dateTimeText(digits: number): ClickhouseDateCodec {
  const re = new RegExp(
    String.raw`^${DATE_PART}[ T](\d{2}):(\d{2}):(\d{2})${digits > 0 ? String.raw`(\.\d{1,${digits}})?` : ''}$`
  );
  return {
    parse(text) {
      const match = re.exec(text.trim());
      return match ? utcParts(match.slice(1, 7), match[7]) : null;
    },
    format(instant, previous) {
      const base = `${dateText(instant)} ${clockText(instant)}`;
      if (digits === 0) return base;
      const ms = instant.getUTCMilliseconds();
      const kept = previous ? /:\d{2}(\.\d+)$/.exec(previous.trim())?.[1] : undefined;
      if (kept && kept.length - 1 <= digits && Number(kept.slice(1, 4).padEnd(3, '0')) === ms) {
        return `${base}${kept}`;
      }
      if (ms === 0) return base;
      return `${base}.${pad(ms, 3).slice(0, digits)}`;
    },
    withTime: true,
    zoned: false,
    placeholder: digits > 0 ? `YYYY-MM-DD HH:MM:SS.${'f'.repeat(digits)}` : 'YYYY-MM-DD HH:MM:SS'
  };
}

export const CLICKHOUSE_DATETIME_TEXT = dateTimeText(0);
const DATETIME64_TEXTS = Array.from({ length: 10 }, (_, digits) => dateTimeText(digits));

/** The calendar form of a ClickHouse type text, or null for a type with no calendar. */
export function clickhouseDateCodecOf(type: string): ClickhouseDateCodec | null {
  const base = editBaseType(type);
  if (/^Date(32)?$/.test(base)) return CLICKHOUSE_DATE_TEXT;
  if (/^DateTime(\s*\(\s*'[^']*'\s*\))?$/.test(base)) return CLICKHOUSE_DATETIME_TEXT;
  const precision = /^DateTime64\s*\(\s*(\d)\s*(,.*)?\)$/s.exec(base)?.[1];
  return precision === undefined ? null : (DATETIME64_TEXTS[Number(precision)] ?? null);
}
