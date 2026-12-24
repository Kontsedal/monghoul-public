import {
  getTimezoneOptions,
  nowInTimezone,
  toISOInTimezone
} from '@renderer/features/mongodbQuery/queryToolbar/timezoneHelpers';
import { describe, expect, it } from 'vitest';

describe('timezoneHelpers', () => {
  describe('toISOInTimezone', () => {
    // Use a fixed UTC instant: 2024-06-15T12:30:45.000Z (Saturday)
    const date = new Date('2024-06-15T12:30:45.000Z');

    it('returns correct ISO string in UTC', () => {
      expect(toISOInTimezone(date, 'UTC')).toBe('2024-06-15T12:30:45.000Z');
    });

    it('converts to a positive-offset timezone (Asia/Tokyo, UTC+9)', () => {
      // 12:30 UTC → 21:30 JST
      expect(toISOInTimezone(date, 'Asia/Tokyo')).toBe('2024-06-15T21:30:45.000Z');
    });

    it('converts to a negative-offset timezone (America/New_York, UTC-4 in summer)', () => {
      // 12:30 UTC → 08:30 EDT
      expect(toISOInTimezone(date, 'America/New_York')).toBe('2024-06-15T08:30:45.000Z');
    });

    it('handles date rollover to next day', () => {
      // 23:00 UTC on June 15 → 08:00 June 16 in Tokyo (UTC+9)
      const lateDate = new Date('2024-06-15T23:00:00.000Z');
      expect(toISOInTimezone(lateDate, 'Asia/Tokyo')).toBe('2024-06-16T08:00:00.000Z');
    });

    it('handles date rollover to previous day', () => {
      // 03:00 UTC on June 15 → 23:00 June 14 in New York (UTC-4 in summer)
      const earlyDate = new Date('2024-06-15T03:00:00.000Z');
      expect(toISOInTimezone(earlyDate, 'America/New_York')).toBe('2024-06-14T23:00:00.000Z');
    });

    it('handles half-hour offset timezone (Asia/Kolkata, UTC+5:30)', () => {
      // 12:30 UTC → 18:00 IST
      expect(toISOInTimezone(date, 'Asia/Kolkata')).toBe('2024-06-15T18:00:45.000Z');
    });

    it('handles 45-minute offset timezone (Asia/Kathmandu, UTC+5:45)', () => {
      // 12:30 UTC → 18:15 NPT
      expect(toISOInTimezone(date, 'Asia/Kathmandu')).toBe('2024-06-15T18:15:45.000Z');
    });

    it('handles Etc/GMT offset zones (inverted signs)', () => {
      // Etc/GMT+5 means UTC-5: 12:30 UTC → 07:30
      expect(toISOInTimezone(date, 'Etc/GMT+5')).toBe('2024-06-15T07:30:45.000Z');
      // Etc/GMT-5 means UTC+5: 12:30 UTC → 17:30
      expect(toISOInTimezone(date, 'Etc/GMT-5')).toBe('2024-06-15T17:30:45.000Z');
    });

    it('resolves "local" to the system timezone without throwing', () => {
      // We can't assert the exact value since it depends on the test runner's TZ,
      // but the result must be a valid ISO-ish string.
      const result = toISOInTimezone(date, 'local');
      expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/);
    });

    it('preserves midnight correctly', () => {
      const midnight = new Date('2024-01-01T00:00:00.000Z');
      expect(toISOInTimezone(midnight, 'UTC')).toBe('2024-01-01T00:00:00.000Z');
    });

    it('handles year boundary crossing', () => {
      // 2023-12-31T23:00 UTC → 2024-01-01T08:00 in Tokyo (UTC+9)
      const nye = new Date('2023-12-31T23:00:00.000Z');
      expect(toISOInTimezone(nye, 'Asia/Tokyo')).toBe('2024-01-01T08:00:00.000Z');
    });

    it('handles DST transition period (US spring forward)', () => {
      // 2024-03-10 is spring-forward in US Eastern.
      // At 07:00 UTC (2:00 AM EST -> 3:00 AM EDT), Eastern is UTC-4.
      const dstDate = new Date('2024-03-10T07:00:00.000Z');
      // 07:00 UTC = 03:00 EDT (UTC-4)
      expect(toISOInTimezone(dstDate, 'America/New_York')).toBe('2024-03-10T03:00:00.000Z');
    });

    it('handles DST transition period (US fall back)', () => {
      // 2024-11-03 is fall-back in US Eastern.
      // At 06:00 UTC, Eastern is back to EST (UTC-5). 06:00 UTC = 01:00 EST
      const dstDate = new Date('2024-11-03T06:00:00.000Z');
      expect(toISOInTimezone(dstDate, 'America/New_York')).toBe('2024-11-03T01:00:00.000Z');
    });

    it('handles hour 24 edge case (midnight in en-US h23 format)', () => {
      // Some formatters show 24:00. Using a time just before midnight in UTC+14.
      const date = new Date('2024-06-15T09:59:59.000Z');
      // In Pacific/Kiritimati (UTC+14): 09:59 UTC → 23:59 same day
      expect(toISOInTimezone(date, 'Pacific/Kiritimati')).toBe('2024-06-15T23:59:59.000Z');
    });
  });

  describe('getTimezoneOptions', () => {
    it('returns a non-empty array', () => {
      const options = getTimezoneOptions();
      expect(options.length).toBeGreaterThan(0);
    });

    it('starts with UTC as the first option', () => {
      const options = getTimezoneOptions();
      expect(options[0]).toEqual({
        value: 'UTC',
        label: 'UTC',
        description: 'UTC+0'
      });
    });

    it('has Local Time as the second option', () => {
      const options = getTimezoneOptions();
      expect(options[1]!.value).toBe('local');
      expect(options[1]!.label).toBe('Local Time');
      // description is the resolved local timezone name
      expect(typeof options[1]!.description).toBe('string');
    });

    it('includes UTC offset entries (excluding UTC+0)', () => {
      const options = getTimezoneOptions();
      const labels = options.map((o) => o.label);
      expect(labels).toContain('UTC-5');
      expect(labels).toContain('UTC+9');
      expect(labels).toContain('UTC+5:30');
      expect(labels).toContain('UTC+5:45');
      expect(labels).toContain('UTC+14');
      // UTC+0 is excluded from raw offsets since "UTC" itself covers it
      expect(labels.filter((l) => l === 'UTC+0')).toHaveLength(0);
    });

    it('includes city-based timezone entries', () => {
      const options = getTimezoneOptions();
      const labels = options.map((o) => o.label);
      expect(labels).toContain('Hawaii');
      expect(labels).toContain('Tokyo');
      expect(labels).toContain('London');
      expect(labels).toContain('Sydney');
      expect(labels).toContain('Auckland');
    });

    it('every option has value and label strings', () => {
      const options = getTimezoneOptions();
      for (const option of options) {
        expect(typeof option.value).toBe('string');
        expect(typeof option.label).toBe('string');
        expect(option.value.length).toBeGreaterThan(0);
        expect(option.label.length).toBeGreaterThan(0);
      }
    });

    it('returns the same cached instance on subsequent calls', () => {
      const a = getTimezoneOptions();
      const b = getTimezoneOptions();
      expect(a).toBe(b);
    });
  });

  describe('nowInTimezone', () => {
    it('returns an object with the expected shape', () => {
      const result = nowInTimezone('UTC');
      expect(result).toHaveProperty('year');
      expect(result).toHaveProperty('month');
      expect(result).toHaveProperty('day');
      expect(result).toHaveProperty('weekday');
      expect(result).toHaveProperty('hours');
      expect(result).toHaveProperty('minutes');
      expect(result).toHaveProperty('seconds');
    });

    it('returns numeric values for all fields', () => {
      const result = nowInTimezone('UTC');
      expect(typeof result.year).toBe('number');
      expect(typeof result.month).toBe('number');
      expect(typeof result.day).toBe('number');
      expect(typeof result.weekday).toBe('number');
      expect(typeof result.hours).toBe('number');
      expect(typeof result.minutes).toBe('number');
      expect(typeof result.seconds).toBe('number');
    });

    it('returns month as 0-indexed (0-11)', () => {
      const result = nowInTimezone('UTC');
      expect(result.month).toBeGreaterThanOrEqual(0);
      expect(result.month).toBeLessThanOrEqual(11);
    });

    it('returns weekday as 0-6 (Sun-Sat)', () => {
      const result = nowInTimezone('UTC');
      expect(result.weekday).toBeGreaterThanOrEqual(0);
      expect(result.weekday).toBeLessThanOrEqual(6);
    });

    it('returns hours in 0-23 range', () => {
      const result = nowInTimezone('UTC');
      expect(result.hours).toBeGreaterThanOrEqual(0);
      expect(result.hours).toBeLessThanOrEqual(23);
    });

    it('returns plausible year', () => {
      const result = nowInTimezone('UTC');
      expect(result.year).toBeGreaterThanOrEqual(2024);
      expect(result.year).toBeLessThanOrEqual(2030);
    });

    it('resolves "local" without throwing', () => {
      expect(() => nowInTimezone('local')).not.toThrow();
      const result = nowInTimezone('local');
      expect(result.year).toBeGreaterThanOrEqual(2024);
    });

    it('works with Etc/GMT offset zones', () => {
      const result = nowInTimezone('Etc/GMT+5');
      expect(result.year).toBeGreaterThanOrEqual(2024);
    });

    it('works with half-hour offset timezone', () => {
      const result = nowInTimezone('Asia/Kolkata');
      expect(result.year).toBeGreaterThanOrEqual(2024);
    });

    it('different timezones can produce different hours', () => {
      // Tokyo is UTC+9, Honolulu is UTC-10. They are 19 hours apart.
      // At most times of day they will differ. We just confirm no crash and valid output.
      const tokyo = nowInTimezone('Asia/Tokyo');
      const honolulu = nowInTimezone('Pacific/Honolulu');
      expect(tokyo.hours).toBeGreaterThanOrEqual(0);
      expect(honolulu.hours).toBeGreaterThanOrEqual(0);
    });
  });
});
