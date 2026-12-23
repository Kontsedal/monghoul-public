import { inputTypeOf } from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import {
  SQL_DATE_TEXT,
  SQL_TIMESTAMP_TEXT,
  SQL_TIMESTAMPTZ_TEXT,
  SQLITE_TIMESTAMP_TEXT,
  sqlDateCodecOf
} from '@renderer/features/sqlQuery/edit/sqlDateText';
import { ISO_DATE_TEXT } from '@renderer/results/values/dateText';
import {
  CLICKHOUSE_DATE_TEXT,
  CLICKHOUSE_DATETIME_TEXT,
  clickhouseDateCodecOf
} from '@shared/providers/clickhouse/clickhouseDateText';
import { describe, expect, it } from 'vitest';

/**
 * The calendar of a SQL cell edit: MongoDB's `DateInput` reads and writes PostgreSQL's own text of
 * a date, a timestamp and a timestamptz.
 */
describe('sqlDateText', () => {
  it('picks the codec by the column type; any other type has no calendar', () => {
    expect(sqlDateCodecOf('date')).toBe(SQL_DATE_TEXT);
    expect(sqlDateCodecOf('timestamp without time zone')).toBe(SQL_TIMESTAMP_TEXT);
    expect(sqlDateCodecOf('timestamp(3) without time zone')).toBe(SQL_TIMESTAMP_TEXT);
    expect(sqlDateCodecOf('timestamp with time zone')).toBe(SQL_TIMESTAMPTZ_TEXT);
    expect(sqlDateCodecOf('timestamp(0) with time zone')).toBe(SQL_TIMESTAMPTZ_TEXT);
    for (const type of ['time without time zone', 'interval', 'text', 'date[]', 'sales.day']) {
      expect(sqlDateCodecOf(type), type).toBeNull();
    }
  });

  it("a domain's name has no calendar, and its base type picks one", () => {
    const domain = { type: 'sales.ship_at', baseType: 'timestamp(3) with time zone' };
    expect(sqlDateCodecOf(domain.type)).toBeNull();
    expect(sqlDateCodecOf(inputTypeOf(domain))).toBe(SQL_TIMESTAMPTZ_TEXT);
    expect(sqlDateCodecOf(inputTypeOf({ type: 'sales.day', baseType: 'date' }))).toBe(
      SQL_DATE_TEXT
    );
    expect(sqlDateCodecOf(inputTypeOf({ type: 'sales.code', baseType: 'text' }))).toBeNull();
    expect(inputTypeOf({ type: 'date' })).toBe('date');
  });

  // A ClickHouse date or time cell opens the calendar with the parameter strip's form of its type,
  // the wall clock with no offset.
  it("a ClickHouse type takes the parameter strip's codec; another ClickHouse type has none", () => {
    expect(sqlDateCodecOf('Date')).toBe(CLICKHOUSE_DATE_TEXT);
    expect(sqlDateCodecOf('Nullable(Date32)')).toBe(CLICKHOUSE_DATE_TEXT);
    expect(sqlDateCodecOf("DateTime('UTC')")).toBe(CLICKHOUSE_DATETIME_TEXT);
    const precise = sqlDateCodecOf("LowCardinality(Nullable(DateTime64(6, 'Asia/Tokyo')))");
    expect(precise).toBe(clickhouseDateCodecOf('DateTime64(6)'));
    expect(precise?.placeholder).toBe('YYYY-MM-DD HH:MM:SS.ffffff');
    expect(precise?.zoned).toBe(false);
    const picked = precise?.format(
      new Date(Date.UTC(2026, 9, 15, 11, 0, 0, 123)),
      '2026-10-28 11:00:00.123456'
    );
    expect(picked).toBe('2026-10-15 11:00:00.123456');
    for (const type of ['String', 'UInt64', 'Nullable(String)', 'Time']) {
      expect(sqlDateCodecOf(type), type).toBeNull();
    }
  });

  // A SQLite column keeps its declared type as written, so the type is matched in any case.
  it('a SQLite declared date type, in any case, opens the calendar', () => {
    for (const type of ['DATE', 'date ', 'Date']) {
      expect(sqlDateCodecOf(type), type).not.toBeNull();
      expect(sqlDateCodecOf(type)?.withTime, type).toBe(false);
    }
    for (const type of ['DATETIME', 'datetime', 'TIMESTAMP', 'timestamp', 'DATETIME(3)']) {
      expect(sqlDateCodecOf(type), type).toBe(SQLITE_TIMESTAMP_TEXT);
    }
    // ClickHouse's own names keep their codec.
    expect(sqlDateCodecOf('DateTime')).toBe(CLICKHOUSE_DATETIME_TEXT);
    for (const type of ['TIME', 'daterange', 'DATE[]', 'DATETIME DEFAULT', 'UPDATED_DATE']) {
      expect(sqlDateCodecOf(type), type).toBeNull();
    }
  });

  it("SQLite's date and time: its own text, or an ISO text, kept in the form it had", () => {
    expect(SQLITE_TIMESTAMP_TEXT.zoned).toBe(false);
    const day = new Date(Date.UTC(1962, 1, 18, 0, 0, 0));
    expect(SQLITE_TIMESTAMP_TEXT.parse('1962-02-18 00:00:00')).toEqual(day);
    expect(SQLITE_TIMESTAMP_TEXT.parse('1962-02-18T00:00:00.000Z')).toEqual(day);
    expect(SQLITE_TIMESTAMP_TEXT.parse('1962-02-18T00:00:00+02:00')).toBeNull();
    expect(SQLITE_TIMESTAMP_TEXT.parse('1962-02-31 00:00:00')).toBeNull();
    const picked = new Date(Date.UTC(2002, 7, 14, 9, 30, 0));
    expect(SQLITE_TIMESTAMP_TEXT.format(picked, '1962-02-18 00:00:00')).toBe('2002-08-14 09:30:00');
    expect(SQLITE_TIMESTAMP_TEXT.format(picked)).toBe('2002-08-14 09:30:00');
    expect(SQLITE_TIMESTAMP_TEXT.format(picked, '1962-02-18T00:00:00.000Z')).toBe(
      '2002-08-14T09:30:00.000Z'
    );
    expect(SQLITE_TIMESTAMP_TEXT.format(picked, '1962-02-18T00:00:00')).toBe('2002-08-14T09:30:00');
  });

  it('a date: YYYY-MM-DD, no clock, no zone; an impossible day reads as nothing', () => {
    expect(SQL_DATE_TEXT.withTime).toBe(false);
    expect(SQL_DATE_TEXT.zoned).toBe(false);
    const d = SQL_DATE_TEXT.parse('2026-10-23');
    expect(d?.toISOString()).toBe('2026-10-23T00:00:00.000Z');
    expect(SQL_DATE_TEXT.format(new Date(Date.UTC(2026, 0, 5, 13, 0, 0)))).toBe('2026-01-05');
    expect(SQL_DATE_TEXT.parse('2026-02-31')).toBeNull();
    expect(SQL_DATE_TEXT.parse('infinity')).toBeNull();
    expect(SQL_DATE_TEXT.parse('0044-03-15 BC')).toBeNull();
    // A year below 100 stays that year, not 1900 and more.
    expect(SQL_DATE_TEXT.format(SQL_DATE_TEXT.parse('0099-12-31')!)).toBe('0099-12-31');
  });

  it('a timestamp: the wall clock in UTC parts, with milliseconds when there are some', () => {
    expect(SQL_TIMESTAMP_TEXT.zoned).toBe(false);
    const t = SQL_TIMESTAMP_TEXT.parse('2026-10-01 05:43:00');
    expect(t?.toISOString()).toBe('2026-10-01T05:43:00.000Z');
    expect(SQL_TIMESTAMP_TEXT.format(t!)).toBe('2026-10-01 05:43:00');
    expect(SQL_TIMESTAMP_TEXT.parse('2026-10-01 05:43:00.123456')?.getUTCMilliseconds()).toBe(123);
    expect(SQL_TIMESTAMP_TEXT.format(new Date(Date.UTC(2026, 9, 1, 5, 43, 0, 50)))).toBe(
      '2026-10-01 05:43:00.050'
    );
    expect(SQL_TIMESTAMP_TEXT.parse('2026-10-01 05:43')?.toISOString()).toBe(
      '2026-10-01T05:43:00.000Z'
    );
    // A typed half value stays as typed: it reads as nothing.
    expect(SQL_TIMESTAMP_TEXT.parse('2026-10-01 05:4')).toBeNull();
  });

  it('a timestamptz: reads any offset PostgreSQL writes, and writes the instant in UTC', () => {
    expect(SQL_TIMESTAMPTZ_TEXT.zoned).toBe(true);
    expect(SQL_TIMESTAMPTZ_TEXT.parse('2026-10-01 05:43:00+00')?.toISOString()).toBe(
      '2026-10-01T05:43:00.000Z'
    );
    expect(SQL_TIMESTAMPTZ_TEXT.parse('2026-10-01 11:13:00+05:30')?.toISOString()).toBe(
      '2026-10-01T05:43:00.000Z'
    );
    expect(SQL_TIMESTAMPTZ_TEXT.parse('2026-09-30 21:43:00-08')?.toISOString()).toBe(
      '2026-10-01T05:43:00.000Z'
    );
    expect(SQL_TIMESTAMPTZ_TEXT.parse('2026-10-01T05:43:00Z')?.toISOString()).toBe(
      '2026-10-01T05:43:00.000Z'
    );
    expect(SQL_TIMESTAMPTZ_TEXT.format(new Date(Date.UTC(2026, 9, 1, 5, 43)))).toBe(
      '2026-10-01 05:43:00+00'
    );
    expect(SQL_TIMESTAMPTZ_TEXT.parse('2026-10-01 05:43:00')).toBeNull();
  });

  it('a pick keeps the fraction the text had while its milliseconds still match', () => {
    const before = '2026-10-01 05:43:00.123456+00';
    const instant = SQL_TIMESTAMPTZ_TEXT.parse(before)!;
    // Another day, the same clock.
    const moved = new Date(instant.getTime() + 24 * 3600_000);
    expect(SQL_TIMESTAMPTZ_TEXT.format(moved, before)).toBe('2026-10-02 05:43:00.123456+00');
    // A new clock with other milliseconds drops the old fraction.
    expect(SQL_TIMESTAMPTZ_TEXT.format(new Date(Date.UTC(2026, 9, 2, 5, 43, 0, 500)), before)).toBe(
      '2026-10-02 05:43:00.500+00'
    );
    expect(
      SQL_TIMESTAMP_TEXT.format(
        SQL_TIMESTAMP_TEXT.parse('2026-10-01 05:43:00.5')!,
        '2026-10-01 05:43:00.5'
      )
    ).toBe('2026-10-01 05:43:00.5');
  });

  it("MongoDB's default stays ISO text", () => {
    expect(ISO_DATE_TEXT.format(new Date(Date.UTC(2026, 9, 1)))).toBe('2026-10-01T00:00:00.000Z');
    expect(ISO_DATE_TEXT.parse('not a date')).toBeNull();
    expect(ISO_DATE_TEXT.withTime && ISO_DATE_TEXT.zoned).toBe(true);
  });
});

describe('a fraction near the next second', () => {
  it('keeps its second: .9996 is 999 ms, never the next second', () => {
    const late = SQL_TIMESTAMPTZ_TEXT.parse('2026-10-01 23:59:59.999999+00');
    expect(late?.toISOString()).toBe('2026-10-01T23:59:59.999Z');
    expect(SQL_TIMESTAMPTZ_TEXT.parse('2026-10-01 05:43:00.9996+00')?.toISOString()).toBe(
      '2026-10-01T05:43:00.999Z'
    );
    // A pick of another day keeps the second and the whole fraction.
    const moved = new Date(Date.UTC(2026, 9, 2, 5, 43, 0, 999));
    expect(SQL_TIMESTAMPTZ_TEXT.format(moved, '2026-10-01 05:43:00.999999+00')).toBe(
      '2026-10-02 05:43:00.999999+00'
    );
    // A fraction whose float times 1000 is below its digits (0.029) keeps them.
    expect(SQL_TIMESTAMPTZ_TEXT.parse('2026-10-01 05:43:00.029+00')?.getUTCMilliseconds()).toBe(29);
  });
});
