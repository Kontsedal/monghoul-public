import type { DateInterval } from './chartConfig';

/**
 * The key of a date's bucket at an interval, in local time. The chart labels its date buckets
 * with these keys (`chartView/chartData/chartDates.ts`), and the suggestion rules read them to check that
 * no two dates of a grouped result share a bucket (`chartRecommendContext.ts`).
 */

/**
 * The ISO week of the local day, and the year that week belongs to. The Thursday of the week
 * decides the year, so 2018-12-31 is in `2019-W01` and 2021-01-01 is in `2020-W53`.
 */
const getIsoWeek = (date: Date): { year: number; week: number } => {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: d.getUTCFullYear(), week };
};

/**
 * Local-time getters throughout, so a bucket labelled `2026-08-22` is that day in the machine's
 * own zone. `DateAggregationConfig` carries no timezone for exactly this reason — see its note.
 */
export const formatDateByInterval = (date: Date, interval: DateInterval): string => {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hour = date.getHours();

  switch (interval) {
    case 'hour':
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:00`;
    case 'day':
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    case 'week': {
      const iso = getIsoWeek(date);
      return `${iso.year}-W${String(iso.week).padStart(2, '0')}`;
    }
    case 'month':
      return `${year}-${String(month).padStart(2, '0')}`;
    case 'quarter':
      return `${year}-Q${Math.ceil(month / 3)}`;
    case 'year':
      return String(year);
    default:
      return date.toISOString();
  }
};

/** Every date, in epoch milliseconds, has a bucket of its own at the interval. */
export function keepsDatesApart(dates: readonly number[], interval: DateInterval): boolean {
  const keys = new Set<string>();
  for (const ms of dates) keys.add(formatDateByInterval(new Date(ms), interval));
  return keys.size === new Set(dates).size;
}
