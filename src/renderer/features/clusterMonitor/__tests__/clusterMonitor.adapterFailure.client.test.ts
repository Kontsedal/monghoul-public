/**
 * A monitor adapter whose module did not load: the tab shows the error panel with the reason, not
 * "Connecting" for ever, and Retry loads the module again. The first import of the PostgreSQL
 * adapter fails here; the second loads it.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { clusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { ClusterMonitorTab } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PG_MONITOR_DATABASES,
  PG_SNAPSHOT
} from '../../../../../.storybook/fixtures/monitoringPostgresql';

const loads = vi.hoisted(() => ({ count: 0 }));

vi.mock(
  '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter',
  async (original) => {
    loads.count++;
    if (loads.count === 1) throw new Error('chunk load failed');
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

describe('a monitor adapter that did not load', () => {
  it('shows the error with its reason, and Retry loads the adapter again', async () => {
    const h = makeDeps();
    const c = createTestController(clusterMonitorController, {
      deps: h.deps as never,
      props: { tabId: 'tab-pg', initialActive: true }
    });
    tabGetQuery.invalidate('tab-pg');
    await settle();
    await settle();
    // The module's own load runs on real time.
    vi.useRealTimers();
    await vi.waitFor(() => expect(c.api.isError.value).toBe(true));
    expect(loads.count).toBe(1);
    expect(c.api.isLoading.value).toBe(false);
    // The reason is the import's error; vitest wraps the mock's own in its text.
    expect(c.api.errorMessage.value).toMatch(
      /^The Cluster Monitor of this database type did not load: ./
    );
    expect(c.api.model.value).toBeUndefined();
    c.api.refetch();
    await vi.waitFor(() => expect(c.api.adapter.value.providerId).toBe('postgresql'));
    expect(loads.count).toBe(2);
    await vi.waitFor(() => expect(c.api.model.value).toBeDefined());
    expect(c.api.isError.value).toBe(false);
    expect(c.api.errorMessage.value).toBeUndefined();
    c.dispose();
  });
});
