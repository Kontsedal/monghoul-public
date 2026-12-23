import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createRunProfile,
  profiledResult,
  runProfileItems
} from '@renderer/features/sqlQuery/plan/providerQuery.runProfile';
import type {
  ClickhouseQueryLogProfile,
  ClickhouseQueryLogProfileState
} from '@shared/providers/clickhouse/clickhouseQueryLog';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * The profile of a ClickHouse read's run: which results have one, the section's states, the read
 * keyed by the operation, and the facts in words.
 */

const read = (operationId: string, patch: Partial<SqlResult> = {}): SqlResult =>
  ({
    version: 1,
    providerId: 'clickhouse',
    operationId,
    requestDigest: 'd',
    status: 'success',
    executedAt: '2026-11-30T00:00:00.000Z',
    executionTimeMs: 40,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'SELECT',
    payload: {
      kind: 'tabular',
      columns: [],
      rows: [],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    },
    ...patch
  }) as SqlResult;

const PROFILE: ClickhouseQueryLogProfile = {
  queryId: 'op-1',
  outcome: 'finished',
  queryDurationMs: 184,
  readRows: 1_286_144,
  readBytes: 41_156_608,
  resultRows: 1000,
  resultBytes: 2048,
  writtenRows: 0,
  writtenBytes: 0,
  memoryUsage: 1_048_576,
  peakThreadsUsage: 8,
  usedDataSkippingIndices: [],
  usedProjections: ['by_user'],
  usedJoinAlgorithms: ['hash'],
  events: {
    SelectedParts: 2,
    SelectedPartsTotal: 6,
    SelectedMarks: 3,
    SelectedMarksTotal: 1256,
    ExternalSortWritePart: 2,
    ExternalSortUncompressedBytes: 2048,
    ExternalJoinWritePart: 0,
    QueryConditionCacheHits: 1
  },
  distributed: false,
  notes: []
};

describe('profiledResult', () => {
  it('a finished ClickHouse read only: no plan, script, write, error or other engine', () => {
    expect(profiledResult(read('op'))).toBe(true);
    expect(profiledResult(null)).toBe(false);
    expect(profiledResult(read('op', { providerId: 'postgresql' }))).toBe(false);
    expect(profiledResult(read('op', { status: 'error' }))).toBe(false);
    expect(profiledResult(read('op', { explain: { mode: 'estimate', options: [] } }))).toBe(false);
    expect(profiledResult(read('op', { payload: undefined }))).toBe(false);
    expect(profiledResult(read('op', { statementClass: 'dml' }))).toBe(false);
  });
});

describe('runProfileItems', () => {
  it('says the duration, the read against the result, memory, threads, pruning and spills', () => {
    expect(runProfileItems(PROFILE).map((item) => [item.label, item.value])).toEqual([
      ['Duration', '184 ms'],
      ['Read', '1,286,144 rows, 39.3 MB'],
      ['Result', '1,000 rows, 2 KB'],
      ['Peak memory', '1 MB'],
      ['Threads', '8'],
      ['Parts', '2 / 6'],
      ['Marks', '3 / 1,256'],
      ['Sort spill', '2 parts, 2 KB'],
      ['Condition cache', '1 hits, 0 misses'],
      ['Skip indexes', 'none'],
      ['Projections', 'by_user'],
      ['Joins', 'hash']
    ]);
  });

  it('an error run leads with its error; a log with no column leaves the fact out', () => {
    const items = runProfileItems({
      ...PROFILE,
      outcome: 'exception',
      exception: { code: 394, message: 'Query was cancelled' },
      peakThreadsUsage: undefined,
      usedDataSkippingIndices: undefined,
      events: {}
    });
    expect(items[0]).toEqual({ label: 'Error', value: 'Code 394: Query was cancelled' });
    expect(items.map((item) => item.label)).not.toContain('Threads');
    expect(items.map((item) => item.label)).not.toContain('Skip indexes');
    expect(items.map((item) => item.label)).not.toContain('Parts');
  });
});

function setup(answer: () => Promise<ClickhouseQueryLogProfileState>) {
  const result = signal<SqlResult | null>(read('op-1'));
  const isPlan = signal(false);
  const query = vi.fn(answer);
  const host = defineController((ctx) => createRunProfile(ctx, { result, isPlan, tabId: 'tab-1' }));
  const c = createTestController(host, {
    deps: { trpc: { providerTabs: { runProfile: { query } } } } as never,
    props: undefined as never
  });
  return { api: c.api, result, isPlan, query };
}

describe('createRunProfile', () => {
  it('is off by default, opens on Last run, and loads the run by its tab and operation', async () => {
    const { api, query } = setup(async () => ({ state: 'found', profile: PROFILE }));
    expect(api.available.peek()).toBe(true);
    expect(api.open.peek()).toBe(false);
    expect(api.profile.peek()).toEqual({ state: 'idle' });
    api.toggle();
    expect(api.open.peek()).toBe(true);
    const done = api.load();
    expect(api.profile.peek()).toEqual({ state: 'loading' });
    await done;
    expect(query).toHaveBeenCalledWith({ tabId: 'tab-1', operationId: 'op-1' });
    expect(api.profile.peek()).toEqual({ state: 'found', profile: PROFILE });
    api.close();
    expect(api.open.peek()).toBe(false);
  });

  it('a pending answer keeps Retry, and a failed read says why', async () => {
    const answers: Array<() => Promise<ClickhouseQueryLogProfileState>> = [
      async () => ({ state: 'pending', text: 'The log has no row yet.', tries: 5 }),
      async () => {
        throw new Error('The result changed');
      }
    ];
    const { api } = setup(() =>
      (answers.shift() as () => Promise<ClickhouseQueryLogProfileState>)()
    );
    await api.load();
    expect(api.profile.peek()).toMatchObject({ state: 'pending' });
    await api.load();
    expect(api.profile.peek()).toEqual({ state: 'failed', text: 'The result changed' });
  });

  it('a new result closes the section and forgets the answer; a late answer does not land', async () => {
    let release: (state: ClickhouseQueryLogProfileState) => void = () => {};
    const { api, result } = setup(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const done = api.load();
    result.set(read('op-2'));
    expect(api.open.peek()).toBe(false);
    expect(api.profile.peek()).toEqual({ state: 'idle' });
    release({ state: 'no-access', text: 'No grant.' });
    await done;
    expect(api.profile.peek()).toEqual({ state: 'idle' });
  });

  it('a plan result has no profile', () => {
    const { api, isPlan } = setup(async () => ({ state: 'unavailable', text: 'No log.' }));
    isPlan.set(true);
    expect(api.available.peek()).toBe(false);
  });
});
