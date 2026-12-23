/**
 * A bridge test: the real view rendered through the real bridge and the real `createAppRoot`,
 * because the seams below cannot break loudly anywhere else in the stack.
 *
 * Two kinds of seam live here.
 *
 * The pushes. `pollInterval` and `isPaused` are `ClusterMonitor`'s, and a controller test writes
 * those signals itself, so nothing but this file notices if a `useLayoutEffect` is deleted.
 * Dropping the `isPaused` push leaves the poll running through a pause, and dropping the
 * `pollInterval` push leaves it on the cadence the tab opened with. The phase is pinned by a
 * source scan: Testing Library cannot observe paint, and both values feed a render-time read.
 *
 * The memo dependency array. The bridge hands one object to a `memo()`-wrapped view, so a value
 * missing from the `useMemo` deps never arrives, but that is only observable when it is the only
 * thing that moved. Ten values can do that, and each has a case below: `expandedOp`,
 * `expandedProfilerIdx`, `killingOpId`, `killIsPending`, `exporting`, `newOpIds`,
 * `setLevelPending`, `level`, `slowms` and `statusError`. The five profiler-status ones look like
 * they must co-move with a fetch, and they do not: `setProfilingLevel` moves `level` without
 * touching `slowms`, and a kill confirm settling against an unchanged ops snapshot moves nothing at
 * all (olas structural-shares the identical payload). Everything list-shaped (`nsFilter`,
 * `opsSort`, `profilerSort`, `viewMode`, `excludeInternal`, the duration filters and the derived
 * counts) co-moves with `filtered` / `profilerFiltered`, which mint a fresh array on every
 * recompute, so those deps cannot be gated independently, and the bridge header says so.
 *
 * `vi.mock` on the vanilla client is the call the other bridge tests make: the root's `deps.trpc`
 * is that module, and there is nothing to inject past it. The Tauri core `invoke` is mocked
 * because `dialogService.saveFileGrant` dynamic-imports it, and it has no IPC here.
 * No `registerToastService`: every toast this feature raises is asserted in the controller test,
 * where the fake is real.
 */
import {
  __resetServicesForTest,
  registerConfirmService,
  registerToastService
} from '@renderer/platform/services';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => ({
  ops: { current: { operations: [] as Array<Record<string, unknown>> } },
  opsCalls: [] as Array<Record<string, unknown>>,
  profiler: { current: { entries: [] as Array<Record<string, unknown>> } },
  status: { current: { level: 1, slowms: 100 } },
  statusFails: { current: false },
  statusGate: { hold: false, release: null as null | (() => void) },
  databases: { current: { databases: ['admin'] } },
  killCalls: [] as unknown[],
  /** The profiles `adminProtection` reads for the kill's confirm. */
  profiles: { current: [] as unknown[] },
  /** Held so a test can observe the confirm's pending window. */
  killGate: { release: null as null | (() => void) },
  levelCalls: [] as unknown[],
  /** Held so a test can observe the level write's pending window. */
  levelGate: { release: null as null | (() => void) },
  /** Resolved by hand so a test can hold an export in flight. */
  exportGate: { release: null as null | (() => void) },
  savePath: { current: 'profiler-data.json' as string | null },
  /** Counts `useSession` constructions — the StrictMode case's premise. */
  constructions: { count: 0 }
}));

vi.mock('@renderer/platform/client', async () => {
  const { fakeProfileRoutes } = await import('@tests/helpers/client/fakeProfiles');
  return {
    trpcClient: {
      providerProfiles: fakeProfileRoutes(() => stores.profiles.current),
      monitoring: {
        getCurrentOps: {
          query: async (input: Record<string, unknown>) => {
            stores.opsCalls.push(input);
            return stores.ops.current;
          }
        },
        getProfilerData: { query: async () => stores.profiler.current },
        getProfilerStatus: {
          query: async () => {
            // Held only when a test opts in, so the *refetch* can be separated from the
            // mutation's own pending drop — otherwise React batches both writes into one
            // commit and the memo picks up the new status for free.
            if (stores.statusGate.hold) {
              await new Promise<void>((resolve) => {
                stores.statusGate.release = resolve;
              });
            }
            if (stores.statusFails.current) throw new Error('status unavailable');
            return stores.status.current;
          }
        },
        listDatabaseNames: { query: async () => stores.databases.current },
        killOp: {
          mutate: async (input: unknown) => {
            stores.killCalls.push(input);
            if (stores.killGate.release) {
              await new Promise<void>((resolve) => {
                stores.killGate.release = resolve;
              });
            }
            return { success: true as const };
          }
        },
        setProfilingLevel: {
          mutate: async (input: unknown) => {
            stores.levelCalls.push(input);
            if (stores.levelGate.release) {
              await new Promise<void>((resolve) => {
                stores.levelGate.release = resolve;
              });
            }
            return { success: true as const };
          }
        }
      },
      export: {
        exportQueryResultToJSON: {
          mutate: () =>
            new Promise((resolve) => {
              stores.exportGate.release = () => resolve({ success: true });
            })
        },
        exportQueryResultToCSV: { mutate: async () => ({ success: true as const }) }
      }
    }
  };
});

/**
 * Counts constructions, so the StrictMode case can assert its own premise instead of trusting
 * it. `defineController` returns `{ __olas, __factory }`, and reaching for the private field is
 * the only way to observe a construction from outside. The throw below makes a shape change in
 * olas fail loudly here instead of quietly turning the case vacuous.
 */
vi.mock('@renderer/features/clusterMonitor/slowQueries/slowQueries.controller', async () => {
  const actual = await vi.importActual<
    typeof import('@renderer/features/clusterMonitor/slowQueries/slowQueries.controller')
  >('@renderer/features/clusterMonitor/slowQueries/slowQueries.controller');
  const def = actual.slowQueriesController as unknown as Record<string, unknown>;
  const factory = def['__factory'];
  if (typeof factory !== 'function') {
    throw new Error('olas ControllerDef shape changed: no __factory to count constructions with');
  }
  return {
    ...actual,
    slowQueriesController: {
      ...def,
      __factory: (...args: unknown[]) => {
        stores.constructions.count++;
        return (factory as (...a: unknown[]) => unknown)(...args);
      }
    }
  };
});

// `dialogService.saveFileGrant` asks the host through `invoke('dialog_save')`, which answers the
// picked path with its grant (null = cancelled).
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => {
    if (cmd !== 'dialog_save') return null;
    const path = stores.savePath.current;
    return path === null ? null : { path, grant: `grant:${path}` };
  }
}));

// `SlowQueriesDetail` reaches `MonacoViewer` — the same call the row/detail view tests
// make. The mock only keeps the editor's `virtual:` module out of the import graph.
vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value }: { value: string }) => <pre>{value}</pre>
}));

import { mongodbMonitorAdapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import { SlowQueries } from '@renderer/features/clusterMonitor/slowQueries/slowQueries';
import { slowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.controller';
import type { SlowQueriesProps } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import { useSession } from '@tests/helpers/client/useSession';

/**
 * The mount point takes its `api` as a prop, and `clusterMonitorController` owns the child. This
 * harness stands in for that owner with a session of its own (the `resultViewer.bridge.client.test.tsx`
 * shape); bridge, controller and root are all real.
 */
function SlowQueriesHarness(props: SlowQueriesProps & { isStacked?: boolean }) {
  const api = useSession(slowQueriesController, {
    connectionId: props.connectionId,
    initialPollInterval: props.pollInterval,
    initialIsPaused: props.isPaused,
    operations: mongodbMonitorAdapter.operations
  });
  return <SlowQueries api={api} {...props} />;
}

import { pushPhaseOf, readRendererFile } from '@tests/helpers/client/sourceText';

const OP = {
  opid: 'op-1',
  type: 'query',
  namespace: 'mydb.users',
  durationSecs: 4,
  durationMicros: 4_000_000,
  planSummary: 'IXSCAN { _id: 1 }',
  commandShape: 'find({})',
  rawCommand: { find: 'users' },
  client: '10.0.0.1:5000',
  appName: 'MyApp',
  description: 'query mydb.users',
  waitingForLock: false,
  numYields: 3
};

const ENTRY = {
  ts: '2024-01-01T00:00:00Z',
  millis: 150,
  op: 'query',
  ns: 'mydb.users',
  planSummary: 'IXSCAN { _id: 1 }',
  keysExamined: 100,
  docsExamined: 50,
  nreturned: 50,
  responseLength: 2048,
  client: '10.0.0.1:5000',
  appName: 'MyApp',
  user: 'admin',
  command: { find: 'users' },
  commandShape: 'find({})'
};

/**
 * Whether `OperationRow` currently considers a row freshly seen. Read off `data-new-op`, not off
 * the tint: the tint is a `color-mix` over `--color-info`, which happy-dom discards entirely, so
 * `style.backgroundColor` comes back as `''`. The state itself is what this test is about, so the
 * row publishes it.
 */
const isNewRow = (row: Element) => row.hasAttribute('data-new-op');

async function renderSlowQueries(
  props: { pollInterval?: number; isPaused?: boolean; isStacked?: boolean } = {}
): Promise<ReturnType<typeof render>> {
  const { wrapper } = testHarness();
  const view = render(
    <SlowQueriesHarness
      connectionId="conn-1"
      pollInterval={props.pollInterval ?? 60_000}
      isPaused={props.isPaused ?? false}
      {...(props.isStacked ? { isStacked: true } : {})}
    />,
    { wrapper }
  );
  // The controller is built in `useSession`'s layout effect; the ops fetch it
  // issues at construction resolves a microtask later.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return view;
}

const rerenderWith = async (
  view: ReturnType<typeof render>,
  props: { pollInterval?: number; isPaused?: boolean }
) => {
  await act(async () => {
    view.rerender(
      <SlowQueriesHarness
        connectionId="conn-1"
        pollInterval={props.pollInterval ?? 60_000}
        isPaused={props.isPaused ?? false}
      />
    );
  });
};

const dataRows = (container: HTMLElement): HTMLElement[] =>
  Array.from(container.querySelectorAll('tbody tr'));

/** Flush a chain of dependent fetches (mode flip → database list → data + status). */
const flush = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Enter Profiler through the real toolbar button and settle the three hops. */
const enterProfiler = async (): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByRole('radio', { name: 'Profiler' }));
  });
  await flush();
};

/**
 * One segment of the profiling-level `SegmentedGroup`, which is a real `<input type="radio">`. So
 * the chosen state is `toBeChecked()` rather than a class: the element this returns carries only
 * `sr-only peer`, and the paint is on its sibling label.
 *
 * It also means re-selecting the current level writes nothing, because React calls `onChange`
 * only for a radio whose checked value moved. The cases below that need a write drive a real
 * change.
 */
const levelSegment = (label: string): HTMLElement => screen.getByRole('radio', { name: label });

beforeEach(() => {
  vi.useFakeTimers();
  stores.ops.current = { operations: [OP] };
  stores.profiles.current = [];
  stores.opsCalls.length = 0;
  stores.profiler.current = { entries: [ENTRY] };
  stores.status.current = { level: 1, slowms: 100 };
  stores.statusFails.current = false;
  stores.statusGate.hold = false;
  stores.statusGate.release = null;
  stores.databases.current = { databases: ['admin'] };
  stores.killCalls.length = 0;
  stores.killGate.release = null;
  stores.levelCalls.length = 0;
  stores.levelGate.release = null;
  stores.exportGate.release = null;
  stores.savePath.current = 'profiler-data.json';
  stores.constructions.count = 0;
  // Registered only to silence the `dropped()` warn this feature's toasts would otherwise log on
  // every case, not to assert on. Toast assertions belong in the controller test, where the fake
  // is the real injection point.
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SlowQueries bridge — the pushed pollInterval / isPaused pair', () => {
  it('opens on the interval the tab carries and polls on it', async () => {
    await renderSlowQueries({ pollInterval: 1000 });
    expect(stores.opsCalls).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(stores.opsCalls).toHaveLength(2);
  });

  it('stops polling when the pause prop flips, and keeps the rows on screen', async () => {
    // Red without the `isPaused` push: the controller keeps its construction value and
    // the poll runs straight through the pause.
    const view = await renderSlowQueries({ pollInterval: 1000, isPaused: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const before = stores.opsCalls.length;

    await rerenderWith(view, { pollInterval: 1000, isPaused: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(stores.opsCalls).toHaveLength(before);
    expect(screen.getByText('mydb.users')).toBeInTheDocument();
  });

  it('re-arms at the new gap when the interval prop changes', async () => {
    // Red without the `pollInterval` push: nothing fires inside the original 60s.
    const view = await renderSlowQueries({ pollInterval: 60_000 });
    expect(stores.opsCalls).toHaveLength(1);

    await rerenderWith(view, { pollInterval: 1000 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(stores.opsCalls).toHaveLength(2);
  });

  it('pushes both in a layout effect, not a passive one', () => {
    // Testing Library cannot observe paint, so the phase is pinned by a scan. Both pushes feed
    // a render-time read, so a passive push would let the poll and the resume refetch act on a
    // stale pause for one frame.
    const file = readRendererFile('features/clusterMonitor/slowQueries/slowQueries.bridge.ts');
    const pushes = file.calls.filter((name) => /^api\.\w+\.set$/.test(name)).sort();

    expect(pushes).toEqual(['api.isPaused.set', 'api.pollInterval.set']);
    for (const push of pushes) expect(pushPhaseOf(file, `${push}(`)).toBe('layout');
  });
});

/**
 * The mount point hands `isStacked` through the bridge to the view. The view test renders the
 * view alone, so dropping the prop in `SlowQueries` or `SlowQueriesBound` would pass every other
 * case.
 */
describe('SlowQueries hands the stacked layout to the view', () => {
  it('draws a stacked row for each operation, through the real bridge', async () => {
    const { container } = await renderSlowQueries({ isStacked: true });
    expect(screen.getByTestId('operation-stacked-row')).toHaveTextContent('mydb.users');
    expect(container.querySelector('thead')).toBeNull();
  });
});

describe('SlowQueries bridge — the memo dependency array', () => {
  it('expands a row when nothing else is moving', async () => {
    // The exactly-one-signal rule. The 60s poll has not fired, the sample is
    // unchanged, and the click writes `expandedOp` and nothing else — so without its
    // dep the row never opens.
    const { container } = await renderSlowQueries();
    const row = dataRows(container)[0] as HTMLElement;
    expect(row.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      fireEvent.click(row);
    });

    expect((dataRows(container)[0] as HTMLElement).getAttribute('aria-expanded')).toBe('true');
  });

  it('arms the Kill button when nothing else is moving', async () => {
    // `killingOpId` feeds no other computed, so it is a lone mover by construction.
    await renderSlowQueries();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kill operation op-1' }));
    });

    expect(screen.getByRole('button', { name: 'Confirm kill operation op-1' })).toBeInTheDocument();
    expect(stores.killCalls).toEqual([]);
  });

  it('clears the new-row highlight on its own 2s timer', async () => {
    // The only write in the feature that moves `newOpIds` alone: the batch's own
    // self-clear, two seconds after the sample that produced it, with the poll parked
    // at 60s so no new data can arrive in between.
    const { container } = await renderSlowQueries();
    expect(isNewRow(dataRows(container)[0] as Element)).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(isNewRow(dataRows(container)[0] as Element)).toBe(false);
  });

  it('re-enables the Kill buttons when the confirmed write settles', async () => {
    // `killIsPending` is the subtle one. At the confirm click `killingOpId` moves too,
    // so the memo recomputes — but when the write *settles*, its `onSuccess` refetch
    // returns the very same ops payload, olas structural-shares it, `data`'s identity
    // never moves, and `killIsPending: false` is the only thing left. Without its dep
    // every Kill button in the table stays disabled until the next poll.
    stores.killGate.release = () => {};
    await renderSlowQueries();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kill operation op-1' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm kill operation op-1' }));
    });
    expect(screen.getByRole('button', { name: 'Kill operation op-1' })).toBeDisabled();

    await act(async () => {
      stores.killGate.release?.();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole('button', { name: 'Kill operation op-1' })).not.toBeDisabled();
  });

  it('disables the level buttons while a profiling-level write is in flight', async () => {
    // `setLevelPending` moves alone on the click: no query is touched yet.
    await renderSlowQueries();
    await enterProfiler();
    stores.levelGate.release = () => {};

    await act(async () => {
      fireEvent.click(levelSegment('All'));
    });

    expect(levelSegment('All')).toBeDisabled();
    expect(levelSegment('Off')).toBeDisabled();
    expect(stores.levelCalls).toEqual([{ connectionId: 'conn-1', dbName: 'admin', level: 2 }]);

    await act(async () => {
      stores.levelGate.release?.();
    });
    await flush();
    expect(levelSegment('All')).not.toBeDisabled();
  });

  it('shows the level the write moved, in the commit the refetch lands in', async () => {
    // `level` alone, and getting there needs the status refetch held. Released together with the
    // write, React batches the `setLevelPending` drop and the new status into one commit, and the
    // memo picks the level up for free off the pending dep, so the case would pass with `level`
    // dropped. Held, the refetch lands in its own commit and only `level` has moved
    // (`setProfilingLevel` does not touch `slowms`).
    await renderSlowQueries();
    await enterProfiler();
    expect(levelSegment('Slow')).toBeChecked();

    stores.statusGate.hold = true;
    stores.status.current = { level: 2, slowms: 100 };
    await act(async () => {
      fireEvent.click(levelSegment('All'));
    });
    await flush();
    // The write has settled; the refetch it started has not.
    expect(levelSegment('All')).not.toBeDisabled();
    expect(levelSegment('Slow')).toBeChecked();

    await act(async () => {
      stores.statusGate.release?.();
    });
    await flush();

    expect(levelSegment('All')).toBeChecked();
    expect(levelSegment('Slow')).not.toBeChecked();
  });

  it('shows a threshold another client moved, along with the level it set', async () => {
    /*
     * `slowms` arrives on the refetch a level write starts, and it is not what the write sent:
     * `setProfilingLevel` does not touch the threshold, so a different number coming back is
     * another client's.
     *
     * The case drives a real change of level, not a re-select of the current one: a radio whose
     * checked value does not move writes nothing, and the toolbar has its own Refresh.
     */
    await renderSlowQueries();
    await enterProfiler();
    expect(screen.getByText('100ms')).toBeInTheDocument();

    stores.statusGate.hold = true;
    stores.status.current = { level: 2, slowms: 250 };
    await act(async () => {
      fireEvent.click(levelSegment('All'));
    });
    await flush();
    expect(screen.getByText('100ms')).toBeInTheDocument();

    await act(async () => {
      stores.statusGate.release?.();
    });
    await flush();

    expect(screen.getByText('250ms')).toBeInTheDocument();
    expect(levelSegment('All')).toBeChecked();
  });

  it('hides the profiler controls when the post-write status refetch rejects', async () => {
    // `statusError` alone: olas retains `data` on a failed refetch, so `level` and
    // `slowms` do not move — only the error appears, and the widget's non-forbidden
    // branch then renders nothing at all.
    await renderSlowQueries();
    await enterProfiler();
    expect(screen.getByText('100ms')).toBeInTheDocument();

    stores.statusGate.hold = true;
    stores.statusFails.current = true;
    // `All`, not the already-chosen `Slow`: a radio whose checked value does not move writes
    // nothing, so re-selecting would start no refetch to reject.
    await act(async () => {
      fireEvent.click(levelSegment('All'));
    });
    await flush();
    expect(screen.getByText('100ms')).toBeInTheDocument();

    await act(async () => {
      stores.statusGate.release?.();
    });
    await flush();

    expect(screen.queryByText('100ms')).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Slow' })).toBeNull();
  });

  it('disables the export button while an export is in flight', async () => {
    // `exporting` moves alone: the dialog has resolved, the write has not, and no query
    // is moving behind it.
    await renderSlowQueries();
    await enterProfiler();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Export profiler data' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Export as JSON' }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole('button', { name: 'Export profiler data' })).toBeDisabled();

    await act(async () => {
      stores.exportGate.release?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('button', { name: 'Export profiler data' })).not.toBeDisabled();
  });

  it('expands a profiler row when nothing else is moving', async () => {
    const { container } = await renderSlowQueries();
    await enterProfiler();

    const row = dataRows(container)[0] as HTMLElement;
    expect(row.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      fireEvent.click(row);
    });

    expect((dataRows(container)[0] as HTMLElement).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('SlowQueries bridge — StrictMode', () => {
  it('constructs twice and still issues one ops request', async () => {
    // `useSession` runs construct → dispose → construct, and the always-enabled ops subscription
    // attach-fetches at construction. So this is the one place where the `enabled: () => true`
    // decision could double the app's request rate. It does not: both constructions land on the
    // same `ClientEntry` and share its in-flight fetch (the same holds for `getServerStatus`).
    //
    // The premise is asserted, not assumed. `<StrictMode>` has to be the outermost element,
    // which is `main.tsx`'s own shape: inside RTL's `wrapper` option it double-renders but does
    // not re-invoke effects, so there is one construction and `opsCalls === 1` holds trivially. The
    // counter below stops it silently regressing to that vacuous form.
    const { wrapper: Wrapper } = testHarness();
    render(
      <StrictMode>
        <Wrapper>
          <SlowQueriesHarness connectionId="conn-1" pollInterval={60_000} isPaused={false} />
        </Wrapper>
      </StrictMode>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(stores.constructions.count, 'StrictMode must construct twice').toBe(2);
    expect(stores.opsCalls).toHaveLength(1);
    expect(screen.getByText('mydb.users')).toBeInTheDocument();
  });
});

describe('SlowQueries bridge — the widgets that gave up their queries', () => {
  it('fills the database picker and the profiler controls from the controller', async () => {
    // Both widgets take their values from the controller. If those values stopped reaching them
    // the toolbar would render "Select DB" and no levels.
    stores.databases.current = { databases: ['admin', 'mydb'] };
    stores.status.current = { level: 2, slowms: 250 };
    await renderSlowQueries();
    await enterProfiler();

    expect(screen.getByRole('combobox', { name: 'Profiler database' })).toHaveTextContent('admin');
    expect(screen.getByText('250ms')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'All' })).toBeInTheDocument();
  });

  it('flips the user-ops switch through the narrowed toggle', async () => {
    // The view calls the narrowed `toggleExcludeInternal`, not `setExcludeInternal((v) => !v)`.
    // `aria-checked` is the observable half.
    await renderSlowQueries();
    const toggle = screen.getByRole('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      fireEvent.click(toggle);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(stores.opsCalls.at(-1)).toEqual({
      connectionId: 'conn-1',
      minDurationSecs: 0,
      excludeInternal: false
    });
  });
});

describe('SlowQueries bridge — a kill in write-protected scope', () => {
  it("asks the protected confirm for the row's namespace and sends the flag", async () => {
    stores.profiles.current = [
      {
        id: 'conn-1',
        name: 'Prod-EU',
        writeProtection: { enabled: true, protectedDatabases: ['mydb'] }
      }
    ];
    const ask = vi.fn(async (_options: unknown) => true);
    const unregister = registerConfirmService({ ask } as never);
    await renderSlowQueries();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kill operation op-1' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm kill operation op-1' }));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      protection: { connectionName: 'Prod-EU', dbName: 'mydb', collectionName: 'users' }
    });
    expect(stores.killCalls.at(-1)).toMatchObject({ opid: 'op-1', bypassWriteProtection: true });
    unregister();
  });
});
