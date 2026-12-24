/**
 * The calendar of a SQL cell edit: MongoDB's `DateInput` through a codec of the
 * column's type, so the field and the draft keep PostgreSQL's own text.
 *
 * - `date`: `YYYY-MM-DD`, no clock, no zone.
 * - `timestamp [(p)] without time zone`: `YYYY-MM-DD HH:MM:SS[.fff]`, the wall clock; no zone, so
 *   the calendar reads and writes UTC parts, which are the wall clock itself.
 * - `timestamp [(p)] with time zone`: the same with an offset. The calendar offers the zone; the
 *   text it writes is in UTC, `+00`, the instant PostgreSQL stores.
 *
 * A text the codec cannot read (`infinity`, a BC date, a year past 9999, a typed half value)
 * opens the calendar on today and stays as typed until the user picks. Any other type has no
 * calendar: a time of day alone has no day to pick. A ClickHouse date or time column takes its
 * own form (`sqlDateCodecOf`), and so does a SQLite column declared `DATE`, `DATETIME` or
 * `TIMESTAMP` (`sqliteDateCodecOf`).
 */
import type { DateTextCodec } from '@renderer/results/values/dateText';
import { clickhouseDateCodecOf } from '@shared/providers/clickhouse/clickhouseDateText';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

const DATE_PART = String.raw`(\d{4})-(\d{2})-(\d{2})`;
const TIME_PART = String.raw`(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?`;
const DATE_RE = new RegExp(`^${DATE_PART}$`);
const TIMESTAMP_RE = new RegExp(`^${DATE_PART}[ T]${TIME_PART}$`);
const TIMESTAMPTZ_RE = new RegExp(
  String.raw`^${DATE_PART}[ T]${TIME_PART}\s*(Z|[+-]\d{2}(?::?\d{2})?(?::?\d{2})?)$`
);

/**
 * The milliseconds of a fraction (`.9996` is 999): its first three digits, never rounded, so a
 * value never moves into the next second.
 */
const msOf = (fraction: string) => Number(fraction.slice(1, 4).padEnd(3, '0'));

/** The instant of UTC parts, or null when a part is out of range (`2026-02-31`). */
function utc(parts: (string | undefined)[]): Date | null {
  const [y, mo, d, h = '0', mi = '0', s = '0', fraction] = parts;
  const year = Number(y);
  const month = Number(mo) - 1;
  const day = Number(d);
  const ms = fraction ? msOf(fraction) : 0;
  const instant = new Date(Date.UTC(year, month, day, Number(h), Number(mi), Number(s), ms));
  // Date.UTC maps 0-99 to 1900-1999; a 4-digit year below 1000 needs the full year set.
  instant.setUTCFullYear(year);
  const same =
    instant.getUTCFullYear() === year &&
    instant.getUTCMonth() === month &&
    instant.getUTCDate() === day;
  return same && !Number.isNaN(instant.getTime()) ? instant : null;
}

/** An offset as PostgreSQL writes it (`+05:30`, `-08`, `Z`), in minutes east of UTC. */
function offsetMinutes(offset: string): number {
  if (offset === 'Z') return 0;
  const sign = offset.startsWith('-') ? -1 : 1;
  const digits = offset.slice(1).replace(/:/g, '');
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2, 4) || '0');
  const seconds = Number(digits.slice(4, 6) || '0');
  return sign * (hours * 60 + minutes + seconds / 60);
}

const datePart = (d: Date) =>
  `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/**
 * The clock of an instant. A fraction the previous text had is kept while its milliseconds match
 * the instant's, so a pick of another day keeps `.123456`.
 */
const timePart = (d: Date, previous?: string) => {
  const ms = d.getUTCMilliseconds();
  const base = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  const kept = previous ? /:\d{2}(\.\d+)/.exec(previous)?.[1] : undefined;
  if (kept && msOf(kept) === ms) return `${base}${kept}`;
  return ms === 0 ? base : `${base}.${pad(ms, 3)}`;
};

export const SQL_DATE_TEXT: DateTextCodec = {
  parse(text) {
    const match = DATE_RE.exec(text.trim());
    return match ? utc(match.slice(1)) : null;
  },
  format: datePart,
  withTime: false,
  zoned: false,
  placeholder: 'YYYY-MM-DD'
};

export const SQL_TIMESTAMP_TEXT: DateTextCodec = {
  parse(text) {
    const match = TIMESTAMP_RE.exec(text.trim());
    return match ? utc(match.slice(1)) : null;
  },
  format: (d, previous) => `${datePart(d)} ${timePart(d, previous)}`,
  withTime: true,
  zoned: false,
  placeholder: 'YYYY-MM-DD HH:MM:SS'
};

export const SQL_TIMESTAMPTZ_TEXT: DateTextCodec = {
  parse(text) {
    const match = TIMESTAMPTZ_RE.exec(text.trim());
    if (!match) return null;
    const wall = utc(match.slice(1, 8));
    if (!wall) return null;
    return new Date(wall.getTime() - offsetMinutes(match[8]!) * 60_000);
  },
  format: (d, previous) => `${datePart(d)} ${timePart(d, previous)}+00`,
  withTime: true,
  zoned: true,
  placeholder: 'YYYY-MM-DD HH:MM:SS+00'
};

/** SQLite's own date text with a `T` before the clock, or a `Z` after it: an ISO text. */
const ISO_T_RE = new RegExp(`^${DATE_PART}T`);
const SQLITE_TIMESTAMP_RE = new RegExp(`^${DATE_PART}[ T]${TIME_PART}(Z?)$`);

/**
 * A SQLite date and time: SQLite's own text (`YYYY-MM-DD HH:MM:SS`, as `datetime()` writes it),
 * which also reads an ISO text with a `T` and a `Z`. A pick keeps the form the previous text had,
 * so a column of ISO texts stays one form and sorts as it did. The `Z` means UTC, and the calendar
 * reads and writes UTC parts, so the clock does not move. A text with another offset is not read.
 */
export const SQLITE_TIMESTAMP_TEXT: DateTextCodec = {
  parse(text) {
    const match = SQLITE_TIMESTAMP_RE.exec(text.trim());
    return match ? utc(match.slice(1, 8)) : null;
  },
  format(d, previous) {
    const before = previous?.trim() ?? '';
    const separator = ISO_T_RE.test(before) ? 'T' : ' ';
    const zone = SQLITE_TIMESTAMP_RE.exec(before)?.[8] ?? '';
    return `${datePart(d)}${separator}${timePart(d, previous)}${zone}`;
  },
  withTime: true,
  zoned: false,
  placeholder: 'YYYY-MM-DD HH:MM:SS'
};

/**
 * A SQLite column's declared type that names a date: `DATE`, `DATETIME` or `TIMESTAMP`, in any
 * case, with an optional precision (`DATETIME(3)`). SQLite keeps the declared type as written, so
 * the match ignores case, and it is exact, so PostgreSQL's `daterange` or `date[]` never matches.
 * `TIME` alone has no day to pick, as on PostgreSQL. The rule is the generator's
 * (`sqliteValueTypeOf` in `src/sidecar`), held to the three names a calendar can write.
 */
function sqliteDateCodecOf(type: string): DateTextCodec | null {
  const name = /^\s*(DATE|DATETIME|TIMESTAMP)\s*(?:\(\s*\d+\s*\))?\s*$/i.exec(type)?.[1];
  if (name === undefined) return null;
  return name.toUpperCase() === 'DATE' ? SQL_DATE_TEXT : SQLITE_TIMESTAMP_TEXT;
}

/**
 * The calendar codec of a column's type text, or null for a type with no calendar: PostgreSQL's
 * `format_type` text, a ClickHouse type (`Date`, `Date32`, `DateTime`, `DateTime64(p)`, under
 * `Nullable` or `LowCardinality`), or a SQLite declared type (`sqliteDateCodecOf`). A ClickHouse
 * cell takes the parameter strip's form of its type (`clickhouseDateCodecOf`): the wall clock in
 * the column's zone, with no offset. ClickHouse goes before
 * SQLite, because its `Date` and `DateTime` match SQLite's rule too.
 */
export function sqlDateCodecOf(type: string): DateTextCodec | null {
  if (type === 'date') return SQL_DATE_TEXT;
  if (/^timestamp(\(\d+\))? without time zone$/.test(type)) return SQL_TIMESTAMP_TEXT;
  if (/^timestamp(\(\d+\))? with time zone$/.test(type)) return SQL_TIMESTAMPTZ_TEXT;
  return clickhouseDateCodecOf(type) ?? sqliteDateCodecOf(type);
}
