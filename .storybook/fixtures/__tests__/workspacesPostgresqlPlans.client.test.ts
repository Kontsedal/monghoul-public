import { describe, expect, it } from 'vitest';
import * as fixtures from '../workspacesPostgresqlPlans';

/**
 * The PostgreSQL scenes' results hold times the sidecar can give: its `executionTimeMs` holds the
 * connection time (`postgresqlReads.ts` `baseResult`), so the header's time less the connection is
 * never below 0. The write plan scene showed `-1ms` when its result kept the orders read's 4 ms of
 * connection under a 3 ms run.
 */

/** Every object under `value` that has both times. */
function timesOf(
  value: unknown,
  out: Array<{ executionTimeMs: number; connectionTimeMs: number }>
) {
  if (Array.isArray(value)) {
    for (const item of value) timesOf(item, out);
    return out;
  }
  if (value === null || typeof value !== 'object') return out;
  const record = value as Record<string, unknown>;
  if (
    typeof record['executionTimeMs'] === 'number' &&
    typeof record['connectionTimeMs'] === 'number'
  ) {
    out.push({
      executionTimeMs: record['executionTimeMs'],
      connectionTimeMs: record['connectionTimeMs']
    });
  }
  for (const child of Object.values(record)) timesOf(child, out);
  return out;
}

describe('the PostgreSQL scene fixtures', () => {
  it('the plan scenes keep the connection time under the run time', () => {
    for (const scene of [fixtures.POSTGRESQL_DRAFT_PLAN, fixtures.POSTGRESQL_DRAFT_PLAN_WRITE]) {
      const times = timesOf(scene, []);
      expect(times.length).toBeGreaterThan(0);
      for (const { executionTimeMs, connectionTimeMs } of times) {
        expect(executionTimeMs - connectionTimeMs).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
