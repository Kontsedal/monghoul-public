import {
  CLICKHOUSE_DATE_TEXT,
  CLICKHOUSE_DATETIME_TEXT,
  clickhouseDateCodecOf
} from '@shared/providers/clickhouse/clickhouseDateText';
import { describe, expect, it } from 'vitest';

/**
 * The calendar's text of ClickHouse's date types. The live round trip on both servers is
 * `tests/integration/providers/clickhouse/run/clickhouseParameterDates.integration.test.ts`.
 */

const at = (ms = 0) => new Date(Date.UTC(2026, 9, 28, 13, 45, 7, ms));

describe('clickhouseDateCodecOf', () => {
  it('picks the form by the type, through Nullable and LowCardinality; another type has none', () => {
    expect(clickhouseDateCodecOf('Date')).toBe(CLICKHOUSE_DATE_TEXT);
    expect(clickhouseDateCodecOf('Date32')).toBe(CLICKHOUSE_DATE_TEXT);
    expect(clickhouseDateCodecOf('LowCardinality(Nullable(Date))')).toBe(CLICKHOUSE_DATE_TEXT);
    expect(clickhouseDateCodecOf('DateTime')).toBe(CLICKHOUSE_DATETIME_TEXT);
    expect(clickhouseDateCodecOf("DateTime('Asia/Tokyo')")).toBe(CLICKHOUSE_DATETIME_TEXT);
    expect(clickhouseDateCodecOf("Nullable(DateTime64(6, 'UTC'))")?.placeholder).toBe(
      'YYYY-MM-DD HH:MM:SS.ffffff'
    );
    expect(clickhouseDateCodecOf('DateTime64(0)')?.placeholder).toBe('YYYY-MM-DD HH:MM:SS');
    for (const type of ['String', 'Array(Date)', 'UInt32', 'DateTime64', 'Time']) {
      expect(clickhouseDateCodecOf(type), type).toBeNull();
    }
  });

  it('a date: YYYY-MM-DD, no clock, no zone; an impossible day reads as nothing', () => {
    expect(CLICKHOUSE_DATE_TEXT.withTime).toBe(false);
    expect(CLICKHOUSE_DATE_TEXT.zoned).toBe(false);
    expect(CLICKHOUSE_DATE_TEXT.format(at())).toBe('2026-10-28');
    expect(CLICKHOUSE_DATE_TEXT.parse('2026-10-28')?.toISOString()).toBe(
      '2026-10-28T00:00:00.000Z'
    );
    expect(CLICKHOUSE_DATE_TEXT.parse('2026-02-31')).toBeNull();
    expect(CLICKHOUSE_DATE_TEXT.parse('today')).toBeNull();
  });

  it('a DateTime writes no fraction, and reads the wall clock as UTC parts', () => {
    expect(CLICKHOUSE_DATETIME_TEXT.zoned).toBe(false);
    expect(CLICKHOUSE_DATETIME_TEXT.format(at(999))).toBe('2026-10-28 13:45:07');
    expect(CLICKHOUSE_DATETIME_TEXT.parse('2026-10-28T13:45:07')?.toISOString()).toBe(
      '2026-10-28T13:45:07.000Z'
    );
    expect(CLICKHOUSE_DATETIME_TEXT.parse('2026-10-28 13:45:07.5')).toBeNull();
    expect(CLICKHOUSE_DATETIME_TEXT.parse('2026-10-28 24:00:00')).toBeNull();
  });

  it('a DateTime64 writes at most its digits and keeps a fraction the text had', () => {
    const three = clickhouseDateCodecOf('DateTime64(3)')!;
    expect(three.format(at(123))).toBe('2026-10-28 13:45:07.123');
    expect(three.format(at())).toBe('2026-10-28 13:45:07');
    const one = clickhouseDateCodecOf('DateTime64(1)')!;
    expect(one.format(at(987))).toBe('2026-10-28 13:45:07.9');
    expect(one.parse('2026-10-28 13:45:07.12')).toBeNull();
    const six = clickhouseDateCodecOf('DateTime64(6)')!;
    const read = six.parse('2026-10-28 13:45:07.123456');
    expect(read?.getUTCMilliseconds()).toBe(123);
    // Another day keeps the fraction past milliseconds; another millisecond drops it.
    const nextDay = new Date(read!.getTime() + 86_400_000);
    expect(six.format(nextDay, '2026-10-28 13:45:07.123456')).toBe('2026-10-29 13:45:07.123456');
    expect(six.format(at(500), '2026-10-28 13:45:07.123456')).toBe('2026-10-28 13:45:07.500');
  });
});
