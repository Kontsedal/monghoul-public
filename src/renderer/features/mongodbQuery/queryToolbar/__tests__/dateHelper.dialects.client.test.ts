import {
  CLICKHOUSE_DATE_NOTE,
  CLICKHOUSE_YEARS_NOTE,
  DATE_FORMATS,
  dateNoteOf,
  dialectOf,
  renderDateCode,
  SQLITE_DATE_NOTE
} from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.dialects';
import { describe, expect, it } from 'vitest';

/**
 * The date helper's output per engine: MongoDB's text unchanged; PostgreSQL's and ClickHouse's
 * literals in UTC; a SQL range on a `column_name` placeholder, whole days ending before the next
 * day; milliseconds and the epoch; no stray quote.
 */

const AT = '2026-10-25T14:30:00.000Z';
const AT_MS = '2026-10-25T14:30:00.250Z';
const END = '2026-10-31T23:59:59.000Z';

describe('dialectOf', () => {
  it('names the engine of a draft, and MongoDB with no provider', () => {
    expect(dialectOf('clickhouse')).toBe('clickhouse');
    expect(dialectOf('sqlite')).toBe('sqlite');
    expect(dialectOf('postgresql')).toBe('postgresql');
    expect(dialectOf('test-sql')).toBe('postgresql');
    expect(dialectOf(undefined)).toBe('mongodb');
  });
});

describe('renderDateCode', () => {
  it("SQLite: datetime()'s text in UTC, the day's text, the epoch's seconds, and a range", () => {
    expect(renderDateCode('sqlite', 'text', { mode: 'single', iso: AT })).toBe(
      "'2026-10-25 14:30:00'"
    );
    expect(renderDateCode('sqlite', 'text', { mode: 'single', iso: AT_MS })).toBe(
      "'2026-10-25 14:30:00.250'"
    );
    expect(renderDateCode('sqlite', 'date', { mode: 'single', iso: AT, day: '2026-10-25' })).toBe(
      "'2026-10-25'"
    );
    expect(renderDateCode('sqlite', 'epoch', { mode: 'single', iso: AT })).toBe(
      String(Date.parse(AT) / 1000)
    );
    expect(renderDateCode('sqlite', 'text', { mode: 'range', from: AT, to: END })).toBe(
      "column_name >= '2026-10-25 14:30:00'\nAND column_name <= '2026-10-31 23:59:59'"
    );
    expect(renderDateCode('sqlite', 'text', { mode: 'single' })).toBe('-- Select a date');
    expect(DATE_FORMATS.sqlite.map((format) => format.key)).toEqual(['text', 'date', 'epoch']);
  });

  it("MongoDB's output is the helper's old text", () => {
    expect(renderDateCode('mongodb', 'newDate', { mode: 'single', iso: AT })).toBe(
      `new Date('${AT}')`
    );
    expect(renderDateCode('mongodb', 'isoDate', { mode: 'range', from: AT, to: END })).toBe(
      `{\n  $gte: ISODate('${AT}'),\n  $lte: ISODate('${END}')\n}`
    );
    expect(renderDateCode('mongodb', 'newDate', { mode: 'single' })).toBe('// Select a date');
    expect(renderDateCode('mongodb', 'newDate', { mode: 'range' })).toBe('// Select a date range');
  });

  it('PostgreSQL: a timestamptz in UTC, a date, an epoch, and a range on column_name', () => {
    expect(renderDateCode('postgresql', 'timestamptz', { mode: 'single', iso: AT })).toBe(
      "TIMESTAMPTZ '2026-10-25 14:30:00+00'"
    );
    expect(renderDateCode('postgresql', 'timestamptz', { mode: 'single', iso: AT_MS })).toBe(
      "TIMESTAMPTZ '2026-10-25 14:30:00.250+00'"
    );
    expect(
      renderDateCode('postgresql', 'date', { mode: 'single', iso: AT, day: '2026-10-25' })
    ).toBe("DATE '2026-10-25'");
    expect(renderDateCode('postgresql', 'epoch', { mode: 'single', iso: AT })).toBe(
      `to_timestamp(${Date.parse(AT) / 1000})`
    );
    expect(renderDateCode('postgresql', 'epoch', { mode: 'single', iso: AT_MS })).toBe(
      `to_timestamp(${(Date.parse(AT_MS) / 1000).toFixed(3)})`
    );
    expect(renderDateCode('postgresql', 'timestamptz', { mode: 'range', from: AT, to: END })).toBe(
      "column_name >= TIMESTAMPTZ '2026-10-25 14:30:00+00'\nAND column_name <= TIMESTAMPTZ '2026-10-31 23:59:59+00'"
    );
    // Whole days: the end is the day after the last, not included.
    expect(
      renderDateCode('postgresql', 'date', {
        mode: 'range',
        from: AT,
        to: END,
        fromDay: '2026-10-25',
        toDay: '2026-10-31'
      })
    ).toBe("column_name >= DATE '2026-10-25'\nAND column_name < DATE '2026-11-01'");
    expect(renderDateCode('postgresql', 'date', { mode: 'single' })).toBe('-- Select a date');
  });

  it('ClickHouse: DateTime64 in UTC, a date, an epoch, and a range', () => {
    expect(renderDateCode('clickhouse', 'datetime64', { mode: 'single', iso: AT })).toBe(
      "toDateTime64('2026-10-25 14:30:00.000', 3, 'UTC')"
    );
    expect(
      renderDateCode('clickhouse', 'date', { mode: 'single', iso: AT, day: '2026-10-25' })
    ).toBe("toDate('2026-10-25')");
    expect(renderDateCode('clickhouse', 'epoch', { mode: 'single', iso: AT })).toBe(
      `toDateTime(${Date.parse(AT) / 1000}, 'UTC')`
    );
    // `toDateTime` cuts to whole seconds: milliseconds go as an exact integer, not a Float64.
    expect(renderDateCode('clickhouse', 'epoch', { mode: 'single', iso: AT_MS })).toBe(
      `fromUnixTimestamp64Milli(${Date.parse(AT_MS)}, 'UTC')`
    );
    expect(
      renderDateCode('clickhouse', 'date', {
        mode: 'range',
        from: AT,
        to: END,
        fromDay: '2026-12-01',
        toDay: '2026-12-31'
      })
    ).toBe("column_name >= toDate('2026-12-01')\nAND column_name < toDate('2027-01-01')");
    expect(renderDateCode('clickhouse', 'datetime64', { mode: 'range' })).toBe(
      '-- Select a date range'
    );
  });

  it("ClickHouse: a day or an epoch outside a Date's or a DateTime's years keeps its value", () => {
    const before = '1960-01-01T00:00:00.000Z';
    const after = '2200-01-01T00:00:00.000Z';
    expect(
      renderDateCode('clickhouse', 'date', { mode: 'single', iso: before, day: '1960-01-01' })
    ).toBe("toDate32('1960-01-01')");
    expect(
      renderDateCode('clickhouse', 'date', { mode: 'single', iso: after, day: '2200-01-01' })
    ).toBe("toDate32('2200-01-01')");
    // The ends of a Date's years stay a Date; the day after the last is a Date32.
    expect(
      renderDateCode('clickhouse', 'date', {
        mode: 'range',
        from: before,
        to: after,
        fromDay: '1970-01-01',
        toDay: '2149-06-06'
      })
    ).toBe("column_name >= toDate('1970-01-01')\nAND column_name < toDate32('2149-06-07')");
    expect(renderDateCode('clickhouse', 'epoch', { mode: 'single', iso: before })).toBe(
      `fromUnixTimestamp64Milli(${Date.parse(before)}, 'UTC')`
    );
    expect(renderDateCode('clickhouse', 'epoch', { mode: 'single', iso: after })).toBe(
      `fromUnixTimestamp64Milli(${Date.parse(after)}, 'UTC')`
    );
    expect(
      renderDateCode('clickhouse', 'epoch', { mode: 'single', iso: '1970-01-01T00:00:00.000Z' })
    ).toBe("toDateTime(0, 'UTC')");
  });

  it('ClickHouse: a value before 1900 or after 2299 says the server moves it', () => {
    const old = '1850-03-01T00:00:00.000Z';
    expect(dateNoteOf('clickhouse', 'datetime64', { mode: 'single', iso: old })).toBe(
      CLICKHOUSE_YEARS_NOTE
    );
    expect(dateNoteOf('clickhouse', 'epoch', { mode: 'single', iso: old })).toBe(
      CLICKHOUSE_YEARS_NOTE
    );
    // A date format reads the picked day, and keeps its own note after.
    expect(dateNoteOf('clickhouse', 'date', { mode: 'single', iso: AT, day: '1899-12-31' })).toBe(
      `${CLICKHOUSE_YEARS_NOTE} ${CLICKHOUSE_DATE_NOTE}`
    );
    expect(dateNoteOf('clickhouse', 'date', { mode: 'single', iso: AT, day: '1900-01-01' })).toBe(
      CLICKHOUSE_DATE_NOTE
    );
    // A range of whole days writes the day after its last: 2299-12-31 ends at 2300-01-01.
    expect(
      dateNoteOf('clickhouse', 'date', {
        mode: 'range',
        from: AT,
        to: END,
        fromDay: '2026-01-01',
        toDay: '2299-12-31'
      })
    ).toBe(`${CLICKHOUSE_YEARS_NOTE} ${CLICKHOUSE_DATE_NOTE}`);
    expect(
      dateNoteOf('clickhouse', 'datetime64', {
        mode: 'range',
        from: AT,
        to: '2300-01-01T00:00:00.000Z'
      })
    ).toBe(CLICKHOUSE_YEARS_NOTE);
    expect(dateNoteOf('clickhouse', 'datetime64', { mode: 'range', from: AT, to: END })).toBeNull();
    expect(dateNoteOf('clickhouse', 'datetime64', { mode: 'single' })).toBeNull();
    // Another engine holds these years: its own note only.
    expect(dateNoteOf('postgresql', 'timestamptz', { mode: 'single', iso: old })).toBeNull();
    expect(dateNoteOf('sqlite', 'text', { mode: 'single', iso: old })).toBe(SQLITE_DATE_NOTE);
  });

  it('every format of every engine writes quotes in pairs only', () => {
    for (const [dialect, formats] of Object.entries(DATE_FORMATS)) {
      for (const format of formats) {
        const text = renderDateCode(dialect as keyof typeof DATE_FORMATS, format.key, {
          mode: 'range',
          from: AT_MS,
          to: END
        });
        expect({
          dialect,
          format: format.key,
          quotes: (text.match(/'/g) ?? []).length % 2
        }).toEqual({
          dialect,
          format: format.key,
          quotes: 0
        });
      }
    }
  });
});
