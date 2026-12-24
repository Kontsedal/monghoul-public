/**
 * The Cluster Monitor's markup, pinned. The other suites pin values and wiring; this one pins the
 * markup: every element, every class string, every inline style and every text the tab renders,
 * for the three metric states (a replica set with history, a standalone with no WiredTiger
 * section, an idle server) and the three operations modes.
 *
 * It drives the real root, the real controllers, the real bridges and the real views, with only
 * the sidecar faked. So nothing here names a controller field, and a refactor cannot pass this
 * test by editing a fixture. A change to the snapshot file is a change to what a user sees.
 *
 * Two things are normalised, because they are not facts about the markup:
 * - React's `useId` values (`InfoTip` ids, `aria-describedby`, a radio group's `name`). They follow
 *   the tree's shape, not the content.
 * - A wall-clock time (`HH:MM:SS`). The profiler prints `ts` in the local time zone.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IDLE_SERVER_STATUS,
  idleServerStatus,
  movingServerStatus,
  SERVER_STATUS
} from '../../../../../.storybook/fixtures/monitoring';

const stores = vi.hoisted(() => ({
  tab: { current: undefined as unknown },
  status: { current: (() => null) as () => unknown },
  shell: {
    current: undefined as unknown
  }
}));

vi.mock('@renderer/platform/client', async () => {
  const { fakeProfileRoutes } = await import('@tests/helpers/client/fakeProfiles');
  const fixtures = await import('../../../../../.storybook/fixtures/monitoring');
  return {
    trpcClient: {
      workspace: { getShell: { query: async () => stores.shell.current } },
      providerProfiles: fakeProfileRoutes(() => [{ id: 'conn-1', name: 'shop' }]),
      tab: {
        get: { query: async () => stores.tab.current },
        setPollInterval: { mutate: async () => ({ ok: true }) }
      },
      monitoring: {
        getServerStatus: { query: async () => stores.status.current() },
        getCurrentOps: { query: async () => fixtures.CURRENT_OPS },
        listDatabaseNames: { query: async () => fixtures.DATABASE_NAMES },
        getProfilerStatus: { query: async () => fixtures.PROFILER_STATUS },
        getProfilerData: { query: async () => fixtures.PROFILER_ENTRIES }
      }
    }
  };
});

vi.mock('simplebar-react', () => ({
  default: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) =>
    React.createElement('div', props, children)
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value }: { value: string }) => <pre>{value}</pre>
}));

import { tabGetQuery } from '@renderer/data/queries/tab';
import { ClusterMonitor } from '@renderer/features/clusterMonitor/index';

function shellFor(connectionId: string) {
  return {
    version: 1,
    activePanelId: 'p1',
    windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
    panels: { p1: { id: 'p1', tabIds: ['tab-1'], activeTabId: '__inactive__' } },
    tabMeta: { 'tab-1': { type: 'cluster-monitor', title: 'Monitor', connectionId } }
  };
}

/** Each case uses its own connection id, so no olas cache entry crosses from one to the next. */
async function renderMonitor(connectionId: string, samples: Array<() => unknown>) {
  stores.shell.current = shellFor(connectionId);
  stores.tab.current = {
    id: 'tab-1',
    type: 'cluster-monitor',
    title: 'Monitor',
    order: 0,
    active: true,
    connectionId,
    pollIntervalMs: 5000
  };
  let next = 0;
  stores.status.current = () => samples[Math.min(next++, samples.length - 1)]!();
  const harness = testHarness();
  const view = render(<ClusterMonitor tabId="tab-1" isActive />, { wrapper: harness.wrapper });
  const settle = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await harness.root.waitForIdle();
      await vi.advanceTimersByTimeAsync(0);
    });
  };
  await act(async () => {
    tabGetQuery.invalidate('tab-1');
  });
  await settle();
  // Pause and Resume is the app's own way to take one more sample: resuming refetches.
  for (let i = 1; i < samples.length; i++) {
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Pause monitoring'));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Resume monitoring'));
    });
    await settle();
  }
  return { view, settle };
}

/** One element per line, with the two normalisations from the file header. */
function markup(element: Element | null): string {
  if (!element) throw new Error('the pinned region is not on screen');
  return element.innerHTML
    .replace(/\b(id|for|name|aria-describedby|aria-controls|aria-labelledby)="[^"]*"/g, '$1="…"')
    .replace(/\b\d{2}:\d{2}:\d{2}\b/g, 'HH:MM:SS')
    .replace(/></g, '>\n<');
}

const metricsRegion = (container: HTMLElement) => container.querySelector('.max-w-\\[1800px\\]');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the metrics markup', () => {
  it('a replica set with three samples', async () => {
    const moving = movingServerStatus();
    const { view } = await renderMonitor('conn-pin-rs', [() => SERVER_STATUS, moving, moving]);
    expect(markup(metricsRegion(view.container))).toMatchSnapshot();
  });

  it('a standalone without a WiredTiger section', async () => {
    const moving = movingServerStatus();
    const bare = () => ({ ...moving(), wiredTiger: null, replication: null });
    const { view } = await renderMonitor('conn-pin-bare', [bare, bare]);
    expect(markup(metricsRegion(view.container))).toMatchSnapshot();
  });

  it('an idle server that reports no tickets', async () => {
    const idle = idleServerStatus();
    const { view } = await renderMonitor('conn-pin-idle', [() => IDLE_SERVER_STATUS, idle, idle]);
    expect(markup(metricsRegion(view.container))).toMatchSnapshot();
  });
});

describe('the operations markup', () => {
  it('live, history and profiler', async () => {
    const { view, settle } = await renderMonitor('conn-pin-ops', [() => SERVER_STATUS]);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Operations' }));
    });
    await settle();
    // The operations view's own root, below the monitor's toolbar.
    const region = () =>
      screen.getByRole('radiogroup', { name: 'Slow query view' }).closest('div.h-full.flex-col');

    // The first sample marks every row fresh. The highlight clears after 2s.
    expect(markup(region())).toMatchSnapshot('live, fresh rows');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    // One row expanded, and the Kill button of another armed.
    const rows = view.container.querySelectorAll('tbody tr[aria-expanded]');
    await act(async () => {
      fireEvent.click(rows[1]!);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: `Kill operation ${418_294_012}` }));
    });
    expect(markup(region())).toMatchSnapshot('live, expanded and armed');

    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'History' }));
    });
    await settle();
    expect(markup(region())).toMatchSnapshot('history');

    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Profiler' }));
    });
    await settle();
    await settle();
    expect(markup(region())).toMatchSnapshot('profiler');
  });
});
