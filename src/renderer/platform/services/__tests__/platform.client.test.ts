/**
 * The platform adapters whose whole job is a module or a web API call.
 *
 * These are the one place in the renderer where `vi.mock` is still the right tool: an adapter calls
 * a module (`@tauri-apps/plugin-opener`, `platform/bridge`) or a web API, so there is nothing to
 * inject. Controllers stay mock-free because they reach all of it through `ctx.deps`.
 *
 * `healthService` is the only adapter here that carries real logic: a timeout, an abort, and a
 * promise that must never reject.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real module throws until `initBridge()` has discovered the sidecar port,
// which no unit test does. Faking it is also what makes the URL assertion below
// mean something.
vi.mock('@renderer/platform/bridge', () => ({
  getTrpcUrl: () => 'http://localhost:41234/trpc',
  getAuthHeaders: () => ({ Authorization: 'Bearer probe-token' }),
  // Read at each call, so a case that stubs the global `fetch` still sees its stub.
  bridgeFetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
  onServerStopped: () => () => {}
}));

// Stands in for the Tauri plugin, which is not loadable outside the app shell —
// which is also the failure the `window.open` fallback exists for.
const tauriOpenUrl = vi.fn(async (_url: string) => {});
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: (url: string) => tauriOpenUrl(url)
}));

// The window a `focusWindow` finds. `unminimize` needs its own permission, which the app may not
// have; the focus must not depend on it.
const windowCalls: string[] = [];
const unminimize = vi.fn(async () => {
  windowCalls.push('unminimize');
});
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    getByLabel: async (label: string) =>
      label === 'main'
        ? {
            unminimize: () => unminimize(),
            setFocus: async () => {
              windowCalls.push('setFocus');
            }
          }
        : null
  }
}));

import {
  clipboardService,
  healthService,
  kvService,
  openerService,
  platformService,
  searchWorkerService
} from '@renderer/platform/services/platform';
import type { SearchIndex } from '@renderer/results/values/searchUtils';

describe('platformService.focusWindow', () => {
  beforeEach(() => {
    windowCalls.length = 0;
    unminimize.mockClear();
  });

  it('brings a window forward even when unminimize is refused', async () => {
    unminimize.mockRejectedValueOnce(new Error('window.unminimize not allowed'));
    await platformService.focusWindow('main');
    expect(windowCalls).toEqual(['setFocus']);
  });

  it('unminimizes first, then focuses; a window that is gone is no error', async () => {
    await platformService.focusWindow('main');
    expect(windowCalls).toEqual(['unminimize', 'setFocus']);
    await expect(platformService.focusWindow('win-gone')).resolves.toBeUndefined();
  });
});

describe('clipboardService', () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn(async (_text: string) => {});
    // happy-dom exposes `navigator.clipboard` as a getter-only property.
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      writable: true,
      configurable: true
    });
    document.execCommand = vi.fn(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the Clipboard API when it works, and nothing else', async () => {
    await clipboardService.writeText('hello');

    expect(writeText).toHaveBeenCalledWith('hello');
    expect(document.execCommand).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')).toBe(null);
  });

  it('falls back to a hidden textarea when the API rejects', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));

    await expect(clipboardService.writeText('fallback')).resolves.toBeUndefined();

    expect(document.execCommand).toHaveBeenCalledWith('copy');
    // Cleaned up again — the textarea must not linger in the document.
    expect(document.querySelector('textarea')).toBe(null);
  });

  it('rejects only when both paths fail', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    document.execCommand = vi.fn(() => {
      throw new Error('not supported');
    });

    await expect(clipboardService.writeText('nope')).rejects.toThrow('not supported');
  });

  it('treats an execCommand that merely returns false as a success', async () => {
    // Only a *throw* counts as a failure.
    writeText.mockRejectedValueOnce(new Error('denied'));
    document.execCommand = vi.fn(() => false);

    await expect(clipboardService.writeText('shrug')).resolves.toBeUndefined();
  });
});

describe('openerService.openUrl', () => {
  let windowOpen: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tauriOpenUrl.mockClear();
    tauriOpenUrl.mockImplementation(async (_url: string) => {});
    windowOpen = vi.spyOn(window, 'open').mockImplementation(() => null);
  });

  afterEach(() => {
    windowOpen.mockRestore();
  });

  it('hands the URL to the OS, and nothing else', async () => {
    await openerService.openUrl('https://github.com/Kontsedal/monghoul-public');

    expect(tauriOpenUrl).toHaveBeenCalledWith('https://github.com/Kontsedal/monghoul-public');
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it('falls back to window.open when the OS handler throws', async () => {
    // Every caller gets this fallback, not only the GitHub links.
    tauriOpenUrl.mockRejectedValueOnce(new Error('not available'));

    await expect(
      openerService.openUrl('https://github.com/Kontsedal/monghoul-public')
    ).resolves.toBeUndefined();

    expect(windowOpen).toHaveBeenCalledWith(
      'https://github.com/Kontsedal/monghoul-public',
      '_blank'
    );
  });

  it('rejects only when the fallback fails too', async () => {
    tauriOpenUrl.mockRejectedValueOnce(new Error('not available'));
    windowOpen.mockImplementation(() => {
      throw new Error('blocked');
    });

    await expect(openerService.openUrl('https://example.test')).rejects.toThrow('blocked');
  });
});

describe('healthService.ping', () => {
  const response = (ok: boolean) => ({ ok }) as Response;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => response(true));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('probes system.getVersion with the auth headers and an abort signal', async () => {
    await expect(healthService.ping(4_000)).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:41234/trpc/system.getVersion?input={}',
      expect.objectContaining({
        headers: { Authorization: 'Bearer probe-token' },
        signal: expect.any(AbortSignal)
      })
    );
  });

  it('is false for a non-2xx — the process answered, but not well', async () => {
    fetchMock.mockResolvedValueOnce(response(false));
    await expect(healthService.ping(4_000)).resolves.toBe(false);
  });

  it('is false rather than rejecting when the request fails outright', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(healthService.ping(4_000)).resolves.toBe(false);
  });

  it('aborts at the timeout it was given, and still resolves false', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(
      (_input: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          );
        })
    );

    const pending = healthService.ping(1_500);

    await vi.advanceTimersByTimeAsync(1_499);
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await expect(pending).resolves.toBe(false);
  });

  it('leaves no timer behind when the probe fails — the banner used to', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(healthService.ping(4_000)).resolves.toBe(false);

    // The abort timeout is cleared on the failure path too.
    expect(vi.getTimerCount()).toBe(0);
  });
});

/**
 * `kvService` is three lines per method, and all three exist for the failure path: `localStorage`
 * throws on a full quota, in Safari private mode and under a disabled-storage policy. A rethrow
 * here would take the Sidebar's search box down with it.
 */
describe('kvService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('round-trips a string', () => {
    kvService.set('monghoul-collections-filter', 'orders');
    expect(kvService.get('monghoul-collections-filter')).toBe('orders');
  });

  it('returns null for a key that was never set', () => {
    expect(kvService.get('monghoul-collections-filter')).toBeNull();
  });

  it('removes the key when set to null', () => {
    // The search box's "cleared" state calls `removeItem`, not `setItem('')`, so a cleared filter
    // leaves no key behind.
    kvService.set('monghoul-collections-filter', 'orders');
    kvService.set('monghoul-collections-filter', null);

    expect(kvService.get('monghoul-collections-filter')).toBeNull();
    expect(localStorage.getItem('monghoul-collections-filter')).toBeNull();
  });

  it('swallows a throwing read and reports absent', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('SecurityError');
      },
      setItem: () => {},
      removeItem: () => {}
    });

    expect(() => kvService.get('k')).not.toThrow();
    expect(kvService.get('k')).toBeNull();
  });

  it('swallows a throwing write', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('QuotaExceededError');
      },
      removeItem: () => {
        throw new DOMException('QuotaExceededError');
      }
    });

    expect(() => kvService.set('k', 'v')).not.toThrow();
    expect(() => kvService.set('k', null)).not.toThrow();
  });
});

/**
 * The search-index worker pool, the one adapter here with real lifecycle logic.
 *
 * Every controller test fakes `deps.searchWorker` (see `tableView.controller.client.test.ts`'s note),
 * which leaves this untested. Two things it owns are the kind that break silently:
 *
 * - **A ref-counted singleton Worker.** Two result views searching at once share one worker, and
 *   it is terminated when the LAST of them releases. Terminate a beat early and the other view's
 *   index never arrives; never terminate and a thread outlives every tab that used it.
 * - **`matches` memoises the last term.** The result viewer calls it per render, so a dropped
 *   cache turns an O(1) read into a full scan of every document on every keystroke.
 *
 * A fake `Worker` is installed on the global. The real service already has a "no Worker in this
 * environment" branch, which is what the suite would otherwise be testing forever.
 */
describe('searchWorkerService', () => {
  interface FakeWorkerInstance {
    posted: { id: number; docs: unknown[] }[];
    listeners: ((e: MessageEvent<unknown>) => void)[];
    terminated: number;
    reply: (id: number, texts: string[]) => void;
  }

  const workers: FakeWorkerInstance[] = [];
  let constructed = 0;

  class FakeWorker implements FakeWorkerInstance {
    posted: { id: number; docs: unknown[] }[] = [];
    listeners: ((e: MessageEvent<unknown>) => void)[] = [];
    terminated = 0;

    constructor() {
      constructed++;
      workers.push(this);
    }
    addEventListener(_type: string, handler: (e: MessageEvent<unknown>) => void) {
      this.listeners.push(handler);
    }
    removeEventListener(_type: string, handler: (e: MessageEvent<unknown>) => void) {
      this.listeners = this.listeners.filter((l) => l !== handler);
    }
    postMessage(message: { id: number; docs: unknown[] }) {
      this.posted.push(message);
    }
    terminate() {
      this.terminated++;
    }
    /** Deliver a worker response to every attached listener, as the real one would. */
    reply(id: number, texts: string[]) {
      for (const listener of [...this.listeners]) {
        listener({ data: { id, texts } } as MessageEvent<unknown>);
      }
    }
  }

  const live = () => workers[workers.length - 1]!;

  beforeEach(() => {
    workers.length = 0;
    constructed = 0;
    vi.stubGlobal('Worker', FakeWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds an index and hands it to the caller', () => {
    let index: SearchIndex | null = null;
    const release = searchWorkerService.build([{ a: 1 }, { a: 2 }], (i) => {
      index = i;
    });

    expect(live().posted).toEqual([{ id: expect.any(Number), docs: [{ a: 1 }, { a: 2 }] }]);
    expect(index).toBeNull(); // nothing until the worker answers

    live().reply(live().posted[0]!.id, ['alpha one', 'beta two']);

    expect(index).not.toBeNull();
    expect(index!.texts).toEqual(['alpha one', 'beta two']);
    expect(index!.matches('alpha')).toEqual([true, false]);
    expect(index!.matches('two')).toEqual([false, true]);
    expect(index!.matches('zzz')).toEqual([false, false]);
    release();
  });

  it('memoises the last term, so a re-render does not rescan every document', () => {
    let index: SearchIndex | null = null;
    const release = searchWorkerService.build([{}], (i) => {
      index = i;
    });
    live().reply(live().posted[0]!.id, ['alpha']);

    const first = index!.matches('alp');
    expect(index!.matches('alp')).toBe(first); // same array, not an equal one
    const second = index!.matches('ph');
    expect(second).not.toBe(first);
    expect(index!.matches('ph')).toBe(second);
    // And going back re-computes rather than answering from a stale slot.
    expect(index!.matches('alp')).toEqual([true]);
    release();
  });

  it('ignores a reply meant for a different request', () => {
    // Two builds share one worker, so every message reaches both handlers; the id is what keeps
    // one view's index from landing in the other.
    let a: SearchIndex | null = null;
    let b: SearchIndex | null = null;
    const releaseA = searchWorkerService.build([{}], (i) => {
      a = i;
    });
    const releaseB = searchWorkerService.build([{}, {}], (i) => {
      b = i;
    });

    const [reqA, reqB] = live().posted;
    live().reply(reqB!.id, ['for b', 'for b too']);

    expect(a).toBeNull();
    expect(b!.texts).toEqual(['for b', 'for b too']);

    live().reply(reqA!.id, ['for a']);
    expect(a!.texts).toEqual(['for a']);

    releaseA();
    releaseB();
  });

  it('shares ONE worker across concurrent builds and terminates it on the last release', () => {
    const releaseA = searchWorkerService.build([{}], () => {});
    const releaseB = searchWorkerService.build([{}], () => {});
    expect(constructed).toBe(1);

    releaseA();
    // Still in use by B — terminating here would strand B's index forever.
    expect(live().terminated).toBe(0);

    releaseB();
    expect(live().terminated).toBe(1);
  });

  it('builds a fresh worker after the pool has emptied', () => {
    searchWorkerService.build([{}], () => {})();
    expect(constructed).toBe(1);
    searchWorkerService.build([{}], () => {})();
    expect(constructed).toBe(2);
    expect(workers.every((w) => w.terminated === 1)).toBe(true);
  });

  it('is idempotent — releasing twice does not terminate a worker someone else holds', () => {
    // The composable can release on unmount and again on a data change; a second decrement
    // would take the count negative and kill the next consumer's worker.
    const releaseA = searchWorkerService.build([{}], () => {});
    releaseA();
    releaseA();

    const first = workers[0]!;
    expect(first.terminated).toBe(1);

    const releaseB = searchWorkerService.build([{}], () => {});
    expect(constructed).toBe(2);
    expect(live().terminated).toBe(0);
    releaseB();
    expect(live().terminated).toBe(1);
  });

  it('drops a reply that arrives after release', () => {
    // A view that navigated away must not have its `onReady` called — the controller it belonged
    // to is disposed.
    let calls = 0;
    const release = searchWorkerService.build([{}], () => {
      calls++;
    });
    const worker = live();
    const { id } = worker.posted[0]!;
    release();
    worker.reply(id, ['late']);

    expect(calls).toBe(0);
  });

  it('detaches its listener on release, so a shared worker sheds handlers', () => {
    const releaseA = searchWorkerService.build([{}], () => {});
    const releaseB = searchWorkerService.build([{}], () => {});
    expect(live().listeners).toHaveLength(2);
    releaseA();
    expect(live().listeners).toHaveLength(1);
    releaseB();
    expect(live().listeners).toHaveLength(0);
  });

  it('falls back to never answering when the environment has no Worker', () => {
    // The undefined-while-building state the synchronous match path exists for. It must be a
    // no-op release, not a throw, or every test that builds a root would crash here.
    vi.stubGlobal('Worker', undefined);
    let calls = 0;
    const release = searchWorkerService.build([{}], () => {
      calls++;
    });
    expect(calls).toBe(0);
    expect(() => release()).not.toThrow();
  });
});
