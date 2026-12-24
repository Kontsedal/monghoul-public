/**
 * The date helper's output in each engine's own words: one helper, one panel, an adapter per
 * engine. Pure. The helper turns the picked wall-clock time in the chosen
 * zone into a UTC instant, as MongoDB's does, and this module writes it:
 * - MongoDB: `new Date('…Z')` or `ISODate('…Z')`; a range is `{ $gte, $lte }`.
 * - PostgreSQL: a `TIMESTAMPTZ '… +00'` literal, a `DATE '…'` literal, or `to_timestamp(<epoch>)`.
 * - ClickHouse: `toDateTime64('…', 3, 'UTC')`, `toDate('…')` (`toDate32` outside a `Date`'s
 *   years), or `toDateTime(<epoch>, 'UTC')` (`fromUnixTimestamp64Milli(<ms>, 'UTC')` for
 *   milliseconds or outside a `DateTime`'s years).
 * - SQLite: the text `datetime()` writes, `'YYYY-MM-DD HH:MM:SS'` in UTC, the day's text, or the
 *   epoch's seconds. SQLite keeps a date as text or a number, so the text
 *   compares only with a column that holds the same form: the note says so.
 * A SQL range is a condition on a `column_name` placeholder, as MongoDB's has no field name; a
 * range of whole days ends before the day after its last, so a timestamp keeps the whole last day.
 * The text holds digits, `-`, `:`, `.`, `+` and spaces inside its quotes: nothing to escape.
 */

export type DateDialect = 'mongodb' | 'postgresql' | 'clickhouse' | 'sqlite';

/** One output choice of the helper. */
export interface DateFormatOption {
  key: string;
  label: string;
  /** The output names a calendar day only: the time fields do nothing. */
  dateOnly?: true;
  /** One line under the output that says how the server compares the value. */
  note?: string;
}

/**
 * ClickHouse compares a `Date` with a `DateTime` column at midnight in the column's time zone,
 * not in the zone the helper shows. The helper says so and changes nothing.
 */
export const CLICKHOUSE_DATE_NOTE = "A Date compares at midnight in the column's time zone.";

/**
 * ClickHouse's `Date32` and `DateTime64` hold 1900 to 2299, and 26.3 moves a value outside to the
 * nearest end with no error, while the helper's calendar starts at 1800. The helper says so and
 * changes nothing.
 */
export const CLICKHOUSE_YEARS_NOTE =
  'ClickHouse holds dates from 1900 to 2299, and moves an earlier or a later one to the nearest end with no error.';

/** SQLite compares a date's text as text: the column must hold the same form. */
export const SQLITE_DATE_NOTE =
  'SQLite compares the text as text: the column must hold dates in this form.';

export const DATE_FORMATS: Record<DateDialect, readonly DateFormatOption[]> = {
  mongodb: [
    { key: 'newDate', label: 'Date()' },
    { key: 'isoDate', label: 'ISODate()' }
  ],
  postgresql: [
    { key: 'timestamptz', label: 'Timestamp' },
    { key: 'date', label: 'Date', dateOnly: true },
    { key: 'epoch', label: 'Epoch' }
  ],
  clickhouse: [
    { key: 'datetime64', label: 'DateTime64' },
    { key: 'date', label: 'Date', dateOnly: true, note: CLICKHOUSE_DATE_NOTE },
    { key: 'epoch', label: 'Epoch' }
  ],
  sqlite: [
    { key: 'text', label: 'Text', note: SQLITE_DATE_NOTE },
    { key: 'date', label: 'Date', dateOnly: true, note: SQLITE_DATE_NOTE },
    { key: 'epoch', label: 'Epoch' }
  ]
};

/** The engine of a draft's provider: ClickHouse, SQLite, else PostgreSQL's SQL; none is MongoDB. */
export function dialectOf(providerId: string | undefined): DateDialect {
  if (providerId === undefined) return 'mongodb';
  if (providerId === 'clickhouse' || providerId === 'sqlite') return providerId;
  return 'postgresql';
}

/** What the helper has picked: UTC instants, and the picked calendar days for a date output. */
export type DateSpec =
  | { mode: 'single'; iso?: string; day?: string }
  | { mode: 'range'; from?: string; to?: string; fromDay?: string; toDay?: string };

/** `2026-10-25T14:30:00.000Z` as `2026-10-25 14:30:00`, with the milliseconds when they are not 0. */
function wallText(iso: string): string {
  const [date, time = ''] = iso.replace('Z', '').split('T');
  const [clock = '00:00:00', ms = '000'] = time.split('.');
  return ms === '000' ? `${date} ${clock}` : `${date} ${clock}.${ms}`;
}

/** The instant's seconds since 1970, with the milliseconds as a fraction when they are not 0. */
function epochText(iso: string): string {
  const ms = Date.parse(iso);
  return ms % 1000 === 0 ? String(ms / 1000) : (ms / 1000).toFixed(3);
}

/** The days a ClickHouse `Date` holds, and the last second a `DateTime` holds. */
const CLICKHOUSE_DATE_FIRST = '1970-01-01';
const CLICKHOUSE_DATE_LAST = '2149-06-06';
const CLICKHOUSE_DATETIME_LAST = 4_294_967_295;

/** The calendar day after `day` (`YYYY-MM-DD`). */
function nextDay(day: string): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString().slice(0, 10);
}

/** One value in the engine's words. */
function literal(dialect: DateDialect, format: string, iso: string, day: string): string {
  switch (dialect) {
    case 'mongodb':
      return format === 'newDate' ? `new Date('${iso}')` : `ISODate('${iso}')`;
    case 'postgresql':
      if (format === 'date') return `DATE '${day}'`;
      if (format === 'epoch') return `to_timestamp(${epochText(iso)})`;
      return `TIMESTAMPTZ '${wallText(iso)}+00'`;
    case 'clickhouse': {
      // A `Date` holds 1970-01-01 to 2149-06-06 and the server moves a day outside to the
      // nearest end with no error: a `Date32` holds 1900 to 2299.
      if (format === 'date') {
        return day >= CLICKHOUSE_DATE_FIRST && day <= CLICKHOUSE_DATE_LAST
          ? `toDate('${day}')`
          : `toDate32('${day}')`;
      }
      // `toDateTime` cuts to whole seconds and holds 1970 to 2106 only, so an instant with
      // milliseconds or outside those years takes the milliseconds as an exact
      // integer: a fraction is a Float64 literal.
      if (format === 'epoch') {
        const ms = Date.parse(iso);
        return ms % 1000 === 0 && ms >= 0 && ms / 1000 <= CLICKHOUSE_DATETIME_LAST
          ? `toDateTime(${epochText(iso)}, 'UTC')`
          : `fromUnixTimestamp64Milli(${ms}, 'UTC')`;
      }
      const [date, time = ''] = iso.replace('Z', '').split('T');
      return `toDateTime64('${date} ${time}', 3, 'UTC')`;
    }
    case 'sqlite':
      if (format === 'date') return `'${day}'`;
      if (format === 'epoch') return epochText(iso);
      return `'${wallText(iso)}'`;
  }
}

/** The first and the last day a ClickHouse `Date32` or `DateTime64` holds. */
const CLICKHOUSE_WIDE_FIRST = '1900-01-01';
const CLICKHOUSE_WIDE_LAST = '2299-12-31';

/** The days the output writes: the picked days for a date format, else the instants' UTC days. */
function writtenDays(dateOnly: boolean, spec: DateSpec): string[] {
  if (spec.mode === 'single') {
    if (!spec.iso) return [];
    return [dateOnly ? (spec.day ?? spec.iso.slice(0, 10)) : spec.iso.slice(0, 10)];
  }
  if (!spec.from) return [];
  const days = [dateOnly ? (spec.fromDay ?? spec.from.slice(0, 10)) : spec.from.slice(0, 10)];
  if (spec.to) {
    const toDay = spec.toDay ?? spec.to.slice(0, 10);
    // A range of whole days ends before the day after its last (`renderDateCode`).
    days.push(dateOnly ? nextDay(toDay) : spec.to.slice(0, 10));
  }
  return days;
}

/**
 * The line under the output for the picked value: the format's note, and for ClickHouse a value
 * outside the years it holds (`CLICKHOUSE_YEARS_NOTE`). Null for none.
 */
export function dateNoteOf(dialect: DateDialect, format: string, spec: DateSpec): string | null {
  const option = DATE_FORMATS[dialect].find((f) => f.key === format);
  const notes: string[] = [];
  if (dialect === 'clickhouse') {
    const outside = writtenDays(option?.dateOnly === true, spec).some(
      (day) => day < CLICKHOUSE_WIDE_FIRST || day > CLICKHOUSE_WIDE_LAST
    );
    if (outside) notes.push(CLICKHOUSE_YEARS_NOTE);
  }
  if (option?.note) notes.push(option.note);
  return notes.length > 0 ? notes.join(' ') : null;
}

/** The helper's output text for the picked value and the chosen format. */
export function renderDateCode(dialect: DateDialect, format: string, spec: DateSpec): string {
  const comment = dialect === 'mongodb' ? '//' : '--';
  const dateOnly = DATE_FORMATS[dialect].some((f) => f.key === format && f.dateOnly);
  if (spec.mode === 'single') {
    if (!spec.iso) return `${comment} Select a date`;
    return literal(dialect, format, spec.iso, spec.day ?? spec.iso.slice(0, 10));
  }
  if (!spec.from) return `${comment} Select a date range`;
  const fromDay = spec.fromDay ?? spec.from.slice(0, 10);
  const start = literal(dialect, format, spec.from, fromDay);
  if (!spec.to) return start;
  const toDay = spec.toDay ?? spec.to.slice(0, 10);
  if (dialect === 'mongodb') {
    return `{\n  $gte: ${start},\n  $lte: ${literal(dialect, format, spec.to, toDay)}\n}`;
  }
  // Whole days end before the next day: a timestamp column keeps all of the last day.
  if (dateOnly) {
    const end = literal(dialect, format, spec.to, nextDay(toDay));
    return `column_name >= ${start}\nAND column_name < ${end}`;
  }
  return `column_name >= ${start}\nAND column_name <= ${literal(dialect, format, spec.to, toDay)}`;
}
