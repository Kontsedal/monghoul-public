/**
 * The update banner's background check, and the "was I just updated?" detector behind the
 * post-update changelog.
 *
 * `app.controller.client.test.ts` mocks `useAutoUpdater` away, which leaves both hooks unexercised, and
 * both fail silently. A background check that stops firing means users never learn there is a
 * new version; a changelog detector that records the version too eagerly means the release notes
 * are never shown again, and one that records too late means they are shown on every launch.
 *
 * `usePostUpdateChangelog`'s rules live in `platform/releaseNotes.ts` and its own test. This file
 * pins how the hook wires them to the sidecar, GitHub and the app.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const kv = {
  store: new Map<string, string>(),
  gets: [] as string[],
  sets: [] as { key: string; value: string }[],
  getThrows: null as Error | null
};
const appVersion = { current: '1.9.2', throws: null as Error | null };
/** `system.releasesSince`: what the sidecar answers, and the versions it was asked for. */
const releases = { answer: null as unknown, asked: [] as string[] };

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    system: {
      kvGet: {
        query: async ({ key }: { key: string }) => {
          kv.gets.push(key);
          if (kv.getThrows) throw kv.getThrows;
          return kv.store.get(key) ?? null;
        }
      },
      kvSet: {
        mutate: async (input: { key: string; value: string }) => {
          kv.sets.push(input);
          kv.store.set(input.key, input.value);
        }
      },
      releasesSince: {
        query: async ({ from }: { from: string }) => {
          releases.asked.push(from);
          return releases.answer;
        }
      }
    }
  }
}));

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: async () => {
    if (appVersion.throws) throw appVersion.throws;
    return appVersion.current;
  }
}));

/**
 * `use` / `useQuery` stand in for the olas React bindings, which would otherwise need a provider
 * in the tree. `use` reads the real `updaterState` signals, so the banner's view is the actual
 * module state and not a second copy of it.
 */
const uiReads = { autoUpdateEnabled: undefined as boolean | undefined };
vi.mock('@kontsedal/olas-react', () => ({
  useValue: (signal: { peek: () => unknown }) => signal.peek(),
  useQuery: () => ({ data: uiReads.autoUpdateEnabled })
}));
vi.mock('@renderer/hooks/useUiReads', () => ({
  useUiReads: () => ({ autoUpdateEnabled: 'token' })
}));

const updater = {
  checks: 0,
  installs: 0
};
vi.mock('@renderer/platform/updater', async () => {
  const { signal } = await import('@kontsedal/olas-core');
  const availableUpdate = signal<unknown>(null);
  const installing = signal(false);
  const installError = signal<string | null>(null);
  return {
    updaterState: { availableUpdate, installing, installError, lastCheck: signal(null) },
    checkForUpdates: async () => {
      updater.checks++;
    },
    installPendingUpdate: async () => {
      updater.installs++;
    }
  };
});

import { useAutoUpdater, usePostUpdateChangelog } from '@renderer/hooks/useAutoUpdater';
import { updaterState } from '@renderer/platform/updater';

/**
 * The mocked `updaterState` holds real writable signals; the module's own type calls them
 * `ReadSignal`, which is right for consumers and not for the test that drives them.
 */
const writable = <T>(signal: unknown) => signal as { set: (value: T) => void };

const KV_KEY = 'lastSeenVersion';

/**
 * The sidecar's answer for the release list. The renderer itself must not reach the network: the
 * page's Content Security Policy refuses any host but the app and its sidecar, so a global `fetch`
 * here fails the case.
 */
function releasesAnswering(body: unknown) {
  releases.answer = [
    { version: appVersion.current, body },
    { version: '1.9.1', body: 'older' }
  ];
  const direct: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    direct.push(url);
    throw new Error('the renderer fetched the network directly');
  });
  return direct;
}

/** Mount the changelog hook and let its async IIFE run to completion. */
async function mountChangelog(open: () => Promise<void> = async () => {}) {
  const onChangelog = vi.fn(open);
  renderHook(() => usePostUpdateChangelog(onChangelog));
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
  return onChangelog;
}

beforeEach(() => {
  kv.store.clear();
  kv.gets = [];
  kv.sets = [];
  kv.getThrows = null;
  appVersion.current = '1.9.2';
  appVersion.throws = null;
  releases.answer = null;
  releases.asked = [];
  uiReads.autoUpdateEnabled = undefined;
  updater.checks = 0;
  updater.installs = 0;
  writable<unknown>(updaterState.availableUpdate).set(null);
  writable<boolean>(updaterState.installing).set(false);
  writable<string | null>(updaterState.installError).set(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('usePostUpdateChangelog', () => {
  // The rules are `platform/releaseNotes.ts`'s and are tested there. These cases pin the wiring: the
  // KV key, the release list it reads, and that a failed open records nothing.
  it('opens the notes through the callback, then records the running version', async () => {
    kv.store.set(KV_KEY, '1.9.1');
    const direct = releasesAnswering('## What is new\n- things');

    const onChangelog = await mountChangelog();

    expect(onChangelog).toHaveBeenCalledWith({
      title: 'Release Notes v1.9.2',
      sourceLabel: 'Changelog v1.9.2',
      content: '## What is new\n- things'
    });
    expect([releases.asked, direct]).toEqual([['1.9.1'], []]);
    expect(kv.sets).toEqual([{ key: KV_KEY, value: '1.9.2' }]);
  });

  it('records nothing when the callback could not open the note', async () => {
    kv.store.set(KV_KEY, '1.9.1');
    releasesAnswering('notes');

    await mountChangelog(async () => {
      throw new Error('could not open');
    });

    expect(kv.sets).toEqual([]);
  });

  it('runs once, not once per render', async () => {
    kv.store.set(KV_KEY, '1.9.1');
    releasesAnswering('notes');
    const onChangelog = vi.fn(async () => {});
    const { rerender } = renderHook(() => usePostUpdateChangelog(onChangelog));
    rerender();
    rerender();
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });

    expect(onChangelog).toHaveBeenCalledTimes(1);
    expect(kv.gets).toEqual([KV_KEY]);
  });
});

describe('useAutoUpdater', () => {
  it('waits five seconds before checking, so it does not compete with startup', async () => {
    // No `shouldAdvanceTime`: with it the clock also runs with real time, so on a loaded machine the
    // five seconds pass before the second check below.
    vi.useFakeTimers();
    uiReads.autoUpdateEnabled = true;
    renderHook(() => useAutoUpdater());

    expect(updater.checks).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999);
    });
    expect(updater.checks).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(updater.checks).toBe(1);
  });

  it('never checks while the setting is still loading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    uiReads.autoUpdateEnabled = undefined;
    renderHook(() => useAutoUpdater());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(updater.checks).toBe(0);
  });

  it('never checks when the user has turned auto-update off', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    uiReads.autoUpdateEnabled = false;
    renderHook(() => useAutoUpdater());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(updater.checks).toBe(0);
  });

  it('cancels the pending check when the banner unmounts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    uiReads.autoUpdateEnabled = true;
    const { unmount } = renderHook(() => useAutoUpdater());
    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(updater.checks).toBe(0);
  });

  it('checks once even after re-renders', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    uiReads.autoUpdateEnabled = true;
    const { rerender } = renderHook(() => useAutoUpdater());
    rerender();
    rerender();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(updater.checks).toBe(1);
  });

  it('reports no update while there is none', () => {
    uiReads.autoUpdateEnabled = false;
    const { result } = renderHook(() => useAutoUpdater());
    expect(result.current.updateInfo).toBeNull();
  });

  it('reports the available version, its notes, and the install state', () => {
    uiReads.autoUpdateEnabled = false;
    writable<unknown>(updaterState.availableUpdate).set({ version: '2.0.0', body: 'shiny' });
    writable<boolean>(updaterState.installing).set(true);
    writable<string | null>(updaterState.installError).set('disk full');

    const { result } = renderHook(() => useAutoUpdater());

    expect(result.current.updateInfo).toEqual({
      version: '2.0.0',
      body: 'shiny',
      installing: true,
      error: 'disk full'
    });
  });

  it('installs through the shared updater state, not a private copy', async () => {
    uiReads.autoUpdateEnabled = false;
    const { result } = renderHook(() => useAutoUpdater());
    await result.current.installUpdate();
    expect(updater.installs).toBe(1);
  });
});
