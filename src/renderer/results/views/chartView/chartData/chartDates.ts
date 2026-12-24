import { formatDateByInterval } from '@shared/chart/chartDateKeys';
import { parseIsoDate } from '@shared/chart/chartProfileScan';
import type { DateInterval } from '@shared/types';

export { formatDateByInterval };

export const aggregateDateByInterval = (date: Date, interval: DateInterval): Date => {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = d.getMonth();

  switch (interval) {
    case 'hour':
      d.setMinutes(0, 0, 0);
      return d;
    case 'day':
      d.setHours(0, 0, 0, 0);
      return d;
    case 'week': {
      const dayOfWeek = d.getDay();
      const diff = d.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1);
      const weekStart = new Date(d.setDate(diff));
      weekStart.setHours(0, 0, 0, 0);
      return weekStart;
    }
    case 'month':
      return new Date(year, month, 1, 0, 0, 0, 0);
    case 'quarter':
      return new Date(year, Math.floor(month / 3) * 3, 1, 0, 0, 0, 0);
    case 'year':
      return new Date(year, 0, 1, 0, 0, 0, 0);
    default:
      return d;
  }
};

/** The most buckets a date axis is filled to. Past it, the axis keeps only the buckets with rows. */
const MAX_FILLED_BUCKETS = 2000;

/** The start of the bucket after the one that starts at `start`, in local time. */
const nextBucketStart = (start: Date, interval: DateInterval): Date => {
  const d = new Date(start);
  switch (interval) {
    case 'hour':
      // By the clock and not by `setHours`, so a daylight-saving change cannot stop the walk.
      return new Date(d.getTime() + 3_600_000);
    case 'day':
      d.setDate(d.getDate() + 1);
      return d;
    case 'week':
      d.setDate(d.getDate() + 7);
      return d;
    case 'month':
      d.setMonth(d.getMonth() + 1);
      return d;
    case 'quarter':
      d.setMonth(d.getMonth() + 3);
      return d;
    default:
      d.setFullYear(d.getFullYear() + 1);
      return d;
  }
};

/**
 * Every bucket key from the bucket of `first` to the bucket of `last`, in order, so that a time
 * axis is even. `null` when there are more than `MAX_FILLED_BUCKETS` keys.
 */
export const bucketKeysBetween = (
  first: Date,
  last: Date,
  interval: DateInterval
): string[] | null => {
  const end = formatDateByInterval(aggregateDateByInterval(last, interval), interval);
  const keys: string[] = [];
  let at = aggregateDateByInterval(first, interval);
  for (let step = 0; step < MAX_FILLED_BUCKETS; step++) {
    const key = formatDateByInterval(at, interval);
    // The hour a clock goes back repeats its label, and one label is one bucket.
    if (keys.at(-1) !== key) keys.push(key);
    if (key === end) return keys;
    // An hour moves by elapsed time and is not truncated again: on the night a clock goes back,
    // the local setters of `aggregateDateByInterval` turn the second 01:00 into the first one,
    // and the walk never passes it. A longer bucket starts at a local midnight, so it truncates.
    const next = nextBucketStart(at, interval);
    at = interval === 'hour' ? next : aggregateDateByInterval(next, interval);
  }
  return null;
};

/** Text that starts as an ISO date. Only the ISO parser reads it. */
const ISO_START = /^\d{4}-\d{2}-\d{2}/;

/**
 * The date a value names, or `null`. ISO text goes to `parseIsoDate`, the parser of the result
 * profile, so the profile and the chart agree on every ISO date: a space or a `T`, a fraction, a
 * zone of `Z`, `+02`, `+0200` or `+02:00`, and local time when there is no zone. ISO text that
 * parser refuses, such as 31 February, is no date. Any other value goes to the `Date` parser.
 */
export const parseDate = (value: unknown): Date | null => {
  if (typeof value === 'string' && ISO_START.test(value)) {
    const ms = parseIsoDate(value);
    return ms === undefined ? null : new Date(ms);
  }
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Sort date-formatted keys by parsing the canonical format produced by formatDateByInterval */
export const sortDateKeys = (keys: string[]): string[] =>
  [...keys].sort((a, b) => a.localeCompare(b));
