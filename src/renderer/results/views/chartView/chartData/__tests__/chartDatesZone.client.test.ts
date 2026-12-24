import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The date buckets across the clock changes of a zone with daylight saving time.
 *
 * The client suite runs on worker threads, and a thread cannot change its time zone: a
 * `process.env.TZ` set in a test file changes nothing there. So this test runs the walks in a
 * child `bun` process started with `TZ=America/New_York`, and reads its output. New York goes back
 * from 02:00 EDT to 01:00 EST on 2026-11-01 and forward from 02:00 EST to 03:00 EDT on 2026-03-08.
 */

const CHART_DATES = pathToFileURL(
  resolve('src/renderer/results/views/chartView/chartData/chartDates.ts')
).href;

const SCRIPT = `
import { bucketKeysBetween } from '${CHART_DATES}';
const walk = (a, b, interval) => bucketKeysBetween(new Date(a), new Date(b), interval);
console.log(JSON.stringify({
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  autumnHours: walk('2026-11-01T00:00:00-04:00', '2026-11-01T03:00:00-05:00', 'hour'),
  springHours: walk('2026-03-08T00:00:00-05:00', '2026-03-08T04:00:00-04:00', 'hour'),
  autumnDays: walk('2026-10-30T12:00:00-04:00', '2026-11-03T12:00:00-05:00', 'day'),
  springDays: walk('2026-03-06T12:00:00-05:00', '2026-03-10T12:00:00-04:00', 'day'),
  autumnWeeks: walk('2026-10-20T12:00:00-04:00', '2026-11-12T12:00:00-05:00', 'week'),
  springWeeks: walk('2026-02-24T12:00:00-05:00', '2026-03-19T12:00:00-04:00', 'week'),
  autumnMonths: walk('2026-10-15T12:00:00-04:00', '2026-12-15T12:00:00-05:00', 'month'),
  springMonths: walk('2026-02-15T12:00:00-05:00', '2026-04-15T12:00:00-04:00', 'month')
}));
`;

type Walks = Record<
  | 'zone'
  | 'autumnHours'
  | 'springHours'
  | 'autumnDays'
  | 'springDays'
  | 'autumnWeeks'
  | 'springWeeks'
  | 'autumnMonths'
  | 'springMonths',
  unknown
>;

function walksInNewYork(): Walks {
  const run = spawnSync('bun', ['-e', SCRIPT], {
    env: { ...process.env, TZ: 'America/New_York' },
    encoding: 'utf8',
    timeout: 30_000
  });
  if (run.status !== 0) throw new Error(`bun exited ${run.status}: ${run.stderr}`);
  return JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}');
}

describe('date buckets across the clock changes', () => {
  const walks = walksInNewYork();

  it('runs in New York', () => {
    expect(walks.zone).toBe('America/New_York');
  });

  it('fills the hours of the night the clock goes back, the repeated hour once', () => {
    expect(walks.autumnHours).toEqual([
      '2026-11-01 00:00',
      '2026-11-01 01:00',
      '2026-11-01 02:00',
      '2026-11-01 03:00'
    ]);
  });

  it('fills the hours of the night the clock goes forward, with no 02:00', () => {
    expect(walks.springHours).toEqual([
      '2026-03-08 00:00',
      '2026-03-08 01:00',
      '2026-03-08 03:00',
      '2026-03-08 04:00'
    ]);
  });

  it('fills days, weeks and months across both changes', () => {
    expect(walks.autumnDays).toEqual([
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
      '2026-11-03'
    ]);
    expect(walks.springDays).toEqual([
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
      '2026-03-10'
    ]);
    expect(walks.autumnWeeks).toEqual(['2026-W43', '2026-W44', '2026-W45', '2026-W46']);
    expect(walks.springWeeks).toEqual(['2026-W09', '2026-W10', '2026-W11', '2026-W12']);
    expect(walks.autumnMonths).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(walks.springMonths).toEqual(['2026-02', '2026-03', '2026-04']);
  });
});
