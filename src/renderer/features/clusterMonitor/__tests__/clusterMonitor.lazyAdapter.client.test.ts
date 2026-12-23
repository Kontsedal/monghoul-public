/**
 * The PostgreSQL adapter loads with the first PostgreSQL monitor tab. While its module loads, the
 * tab says Connecting and shows no sample: nothing reads a PostgreSQL sample with MongoDB's
 * adapter. The poll does not wait for the module, so the first sample is in the history when the
 * adapter comes.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { defaultMonitorAdapter } from '@renderer/features/clusterMonitor/clusterMonitor.adapter';
import { clusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { ClusterMonitorTab } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PG_MONITOR_DATABASES,
  PG_SNAPSHOT
} from '../../../../../.storybook/fixtures/monitoringPostgresql';

/** The module load waits for `release`. */
const gate = vi.hoisted(() => {
  let release: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release: () => release() };
});

vi.mock(
  '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter',
  async (original) => {
    await gate.opened;
    return original();
  }
);

const TAB: ClusterMonitorTab = {
  id: 'tab-pg',
  type: 'cluster-monitor',
  title: 'Monitor: Analytics',
  order: 0,
  active: true,
  connectionId: 'pg-1',
  pollIntervalMs: 5000,
  providerId: 'postgresql'
};

function makeDeps() {
  const snapshotCalls: unknown[] = [];
  const deps = {
    trpc: {
      monitoring: {
        getServerStatus: {
          query: async () => {
            throw new Error('getServerStatus must not run for PostgreSQL');
          }
        },
        snapshot: {
          query: async (input: unknown) => {
            snapshotCalls.push(input);
            return PG_SNAPSHOT;
          }
        },
        listMonitorDatabases: { query: async () => PG_MONITOR_DATABASES }
      },
      tab: {
        get: { query: async () => TAB },
        setPollInterval: { mutate: async () => ({ ok: true }) }
      }
    },
    queryClient: {} as never,
    events: createAppEvents(),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => Date.now()
  } as unknown as Record<string, unknown>;
  return { deps, snapshotCalls };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the PostgreSQL adapter loads with its first tab', () => {
  it('says Connecting and shows no sample until the adapter is there', async () => {
    const h = makeDeps();
    const c = createTestController(clusterMonitorController, {
      deps: h.deps as never,
      props: { tabId: 'tab-pg', initialActive: true }
    });
    tabGetQuery.invalidate('tab-pg');
    await settle();
    await settle();
    // The poll runs: the sample is in the history, but the view gets none of it.
    expect(h.snapshotCalls.length).toBeGreaterThan(0);
    expect(c.api.history.value.map((entry) => entry.data)).toEqual([PG_SNAPSHOT]);
    expect(c.api.adapter.value).toBe(defaultMonitorAdapter);
    expect(c.api.snapshot.value).toBeUndefined();
    expect(c.api.model.value).toBeUndefined();
    expect(c.api.healthAlerts.value).toEqual([]);
    expect(c.api.isLoading.value).toBe(true);
    // The Operations view waits for the adapter too.
    c.api.setMonitorView('operations');
    await settle();
    expect(c.api.slowQueries.value).toBeNull();

    // The module's own load runs on real time.
    vi.useRealTimers();
    gate.release();
    await vi.waitFor(() => expect(c.api.adapter.value.providerId).toBe('postgresql'));
    expect(c.api.snapshot.value).toBe(PG_SNAPSHOT);
    expect(c.api.model.value).toBeDefined();
    expect(c.api.isLoading.value).toBe(false);
    c.dispose();
  });
});
