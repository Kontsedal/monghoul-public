/**
 * Sidecar discovery: the first thing the renderer does, and the one thing that must work before
 * anything else can.
 *
 * `initBridge` is called once from the real entry point and every other test file mocks this
 * module away wholesale (see the note in `platform.client.test.ts`), so this file is the
 * only one that runs the three discovery paths, the 20-second deadline and the token retry. A
 * regression in any of them is a client that boots to a blank window, or one that makes every
 * call without an `Authorization` header and gets 401s.
 *
 * It also waits for a store migration (10 minutes from the first `STORE_MIGRATING`), and stops at
 * once on `STARTUP_FAILED` or a sidecar exit.
 *
 * Module-level `let`s hold the resolved URL and token, so every case re-imports through
 * `vi.resetModules()` rather than sharing one instance.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string) => null as unknown);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));

/** The handlers the module registers, by event name, captured so a case can fire them. */
type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();
const unlistened: string[] = [];
let readyHandler: ((event: { payload: number }) => void) | null = null;
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: Handler) => {
    handlers.set(name, handler);
    if (name === 'sidecar-ready') readyHandler = handler;
    return () => {
      unlistened.push(name);
    };
  }
}));

const fire = (name: string, payload: unknown) => handlers.get(name)?.({ payload });

type Bridge = typeof import('@renderer/platform/bridge');

const loadBridge = async (): Promise<Bridge> => {
  vi.resetModules();
  return import('@renderer/platform/bridge');
};

const setSearch = (search: string) => window.history.replaceState({}, '', `/${search}`);

beforeEach(() => {
  readyHandler = null;
  handlers.clear();
  unlistened.length = 0;
  invoke.mockReset();
  invoke.mockResolvedValue(null);
  setSearch('');
  delete (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'];
  delete (window as unknown as Record<string, unknown>)['__TAURI__'];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('bridge — before initialisation', () => {
  it('refuses to build a tRPC URL, rather than silently pointing at the wrong origin', async () => {
    const bridge = await loadBridge();
    expect(() => bridge.getTrpcUrl()).toThrow('Bridge not initialized');
    expect(bridge.getAuthHeaders()).toEqual({});
    expect(bridge.getAuthHeaders()).toEqual({});
  });
});

describe('bridge — query-param discovery (standalone Vite)', () => {
  it('takes the port and token from the URL and asks Tauri nothing', async () => {
    setSearch('?port=41234&token=dev-token');
    const bridge = await loadBridge();

    await bridge.initBridge();

    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:41234/trpc');
    expect(bridge.getAuthHeaders()).toEqual({ Authorization: 'Bearer dev-token' });
    expect(bridge.getAuthHeaders()).toEqual({ Authorization: 'Bearer dev-token' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends no Authorization header when the URL carries a port but no token', async () => {
    setSearch('?port=41234');
    const bridge = await loadBridge();

    await bridge.initBridge();

    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:41234/trpc');
    expect(bridge.getAuthHeaders()).toEqual({});
    expect(bridge.getAuthHeaders()).toEqual({});
  });

  it('wins over the Tauri path when both are available', async () => {
    // A detached window opened with ?port= must not go asking the shell again.
    setSearch('?port=5000&token=t');
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    const bridge = await loadBridge();

    await bridge.initBridge();

    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:5000/trpc');
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('bridge — Tauri discovery', () => {
  it('takes the port from the command when the sidecar is already up', async () => {
    // The webview-started-late case: the very first `get_server_port` answers, before the
    // `sidecar-ready` listener would even be registered.
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_server_port' ? 41111 : 'shell-token'
    );
    const bridge = await loadBridge();

    await bridge.initBridge();

    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:41111/trpc');
    expect(bridge.getAuthHeaders()).toEqual({ Authorization: 'Bearer shell-token' });
  });

  it('recognises the legacy __TAURI__ global too', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI__'] = {};
    invoke.mockImplementation(async (cmd: string) => (cmd === 'get_server_port' ? 42222 : 'tok'));
    const bridge = await loadBridge();

    await bridge.initBridge();

    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:42222/trpc');
  });

  it('takes the port from the sidecar-ready event when the command has nothing yet', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_server_port' ? null : 'event-token'
    );
    const bridge = await loadBridge();

    const pending = bridge.initBridge();
    // Let the dynamic import of `@tauri-apps/api/event` land and the listener register.
    await vi.waitFor(() => expect(readyHandler).not.toBeNull());
    readyHandler!({ payload: 43333 });
    await pending;

    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:43333/trpc');
    expect(bridge.getAuthHeaders()).toEqual({ Authorization: 'Bearer event-token' });
  });

  it('retries the token, because the shell stores it just before the port', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    let tokenCalls = 0;
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_server_port') return 41112;
      tokenCalls++;
      return tokenCalls < 3 ? null : 'late-token';
    });
    const bridge = await loadBridge();

    await bridge.initBridge();

    expect(tokenCalls).toBe(3);
    expect(bridge.getAuthHeaders()).toEqual({ Authorization: 'Bearer late-token' });
  });

  it('boots without a token rather than hanging when the shell never has one', async () => {
    // 40 attempts, 25ms apart. A token-less client 401s on every call, but that is a visible
    // failure — hanging the boot for it would not be.
    vi.useFakeTimers();
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_server_port' ? 41113 : (null as unknown)
    );
    const bridge = await loadBridge();

    const pending = bridge.initBridge();
    await vi.advanceTimersByTimeAsync(40 * 25 + 100);
    await pending;

    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:41113/trpc');
    expect(bridge.getAuthHeaders()).toEqual({});
    expect(bridge.getAuthHeaders()).toEqual({});
  });

  it('gives up after 20 seconds and says so', async () => {
    vi.useFakeTimers();
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    // The command is not registered at all — the retry-on-throw branch.
    invoke.mockImplementation(async () => {
      throw new Error('command not found');
    });
    const bridge = await loadBridge();

    const pending = bridge.initBridge();
    const settled = pending.then(
      () => 'resolved',
      (error: Error) => error
    );
    await vi.advanceTimersByTimeAsync(20_500);

    const error = await settled;
    expect(error).toBeInstanceOf(bridge.StartupFailedError);
    expect((error as InstanceType<Bridge['StartupFailedError']>).failure).toEqual({
      code: bridge.STARTUP_TIMEOUT,
      message: null,
      backupFile: null,
      appVersion: null,
      dataDir: null
    });
  });
});

describe('bridge — a store that migrates', () => {
  const MIGRATING: { phase: string; stage: string | null; backupFile: string } = {
    phase: 'backup',
    stage: null,
    backupFile: 'backups/b.db'
  };
  const FAILURE = {
    code: 'STORE_STAGE_FAILED',
    message: 'Migration stage m09 failed and changed nothing.',
    backupFile: 'backups/monghoul-v2.20261007T120000000Z.from-2.0.0.db',
    appVersion: null,
    dataDir: '/data/monghoul'
  };

  /** A shell with no port yet, whose startup state is `status`. */
  const shell = (status: () => unknown) => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_startup_state' ? status() : cmd === 'get_server_port' ? null : 'tok'
    );
  };
  const outcome = (pending: Promise<void>) =>
    pending.then(
      () => 'resolved' as const,
      (error: unknown) => error as InstanceType<Bridge['StartupFailedError']>
    );

  it('keeps waiting while the store migrates', async () => {
    vi.useFakeTimers();
    let port: number | null = null;
    shell(() => ({ migrating: MIGRATING, failure: null, dataDir: '/data/monghoul' }));
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_server_port') return port;
      if (cmd === 'get_startup_state')
        return { migrating: MIGRATING, failure: null, dataDir: '/data/monghoul' };
      return 'tok';
    });
    const onMigrating = vi.fn();
    const bridge = await loadBridge();

    const settled = outcome(bridge.initBridge({ onMigrating }));
    // Five minutes: far past the 20-second deadline, inside the 10-minute bound.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    port = 41500;
    await vi.advanceTimersByTimeAsync(200);

    expect(await settled).toBe('resolved');
    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:41500/trpc');
    // Once, at the first line; the poll sees the same state every 100 ms.
    expect(onMigrating).toHaveBeenCalledTimes(1);
    expect(onMigrating).toHaveBeenCalledWith(MIGRATING);
  });

  it('a sidecar-migrating event moves the deadline too', async () => {
    vi.useFakeTimers();
    shell(() => null);
    const bridge = await loadBridge();

    const settled = outcome(bridge.initBridge());
    await vi.waitFor(() => expect(handlers.has('sidecar-migrating')).toBe(true));
    await vi.advanceTimersByTimeAsync(15_000);
    fire('sidecar-migrating', MIGRATING);
    // Past the 20-second deadline, still waiting.
    await vi.advanceTimersByTimeAsync(60_000);
    fire('sidecar-ready', 41501);

    expect(await settled).toBe('resolved');
    expect(bridge.getTrpcUrl()).toBe('http://127.0.0.1:41501/trpc');
  });

  it('stops waiting at the bound, ten minutes from the first line, with the backup', async () => {
    vi.useFakeTimers();
    let migrating = MIGRATING;
    shell(() => ({ migrating, failure: null, dataDir: '/data/monghoul' }));
    const bridge = await loadBridge();

    const settled = outcome(bridge.initBridge());
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    // A later line does not extend the bound.
    migrating = { phase: 'stage', stage: 'm09-later', backupFile: 'backups/b.db' };
    await vi.advanceTimersByTimeAsync(60_000 + 500);

    const error = await settled;
    expect(error).toBeInstanceOf(bridge.StartupFailedError);
    expect((error as InstanceType<Bridge['StartupFailedError']>).failure).toEqual({
      code: bridge.MIGRATION_TIMEOUT,
      message: null,
      backupFile: 'backups/b.db',
      appVersion: null,
      dataDir: '/data/monghoul',
      phase: 'stage'
    });
  });

  it('a bound that passes while a backup is written names no backup, which does not exist yet', async () => {
    vi.useFakeTimers();
    shell(() => ({ migrating: MIGRATING, failure: null, dataDir: '/data/monghoul' }));
    const bridge = await loadBridge();

    const settled = outcome(bridge.initBridge());
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 500);

    const error = await settled;
    expect((error as InstanceType<Bridge['StartupFailedError']>).failure).toMatchObject({
      code: bridge.MIGRATION_TIMEOUT,
      backupFile: null,
      phase: 'backup'
    });
  });

  it('shows the failure with its backup path and does not retry', async () => {
    vi.useFakeTimers();
    shell(() => ({ migrating: MIGRATING, failure: null, dataDir: '/data/monghoul' }));
    const bridge = await loadBridge();

    const settled = outcome(bridge.initBridge());
    await vi.waitFor(() => expect(handlers.has('sidecar-failed')).toBe(true));
    fire('sidecar-failed', FAILURE);
    const error = await settled;
    const calls = invoke.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);

    expect(error).toBeInstanceOf(bridge.StartupFailedError);
    expect((error as InstanceType<Bridge['StartupFailedError']>).failure).toEqual(FAILURE);
    expect((error as Error).message).toBe(FAILURE.message);
    // No poll and no second attempt after the stop; the listeners are gone.
    expect(invoke.mock.calls.length).toBe(calls);
    expect(unlistened.sort()).toEqual(['sidecar-failed', 'sidecar-migrating', 'sidecar-ready']);
  });

  it('stops waiting when the sidecar exits, and fills in the data folder', async () => {
    vi.useFakeTimers();
    let failure: unknown = null;
    shell(() => ({ migrating: null, failure, dataDir: '/data/monghoul' }));
    const bridge = await loadBridge();

    const settled = outcome(bridge.initBridge());
    await vi.advanceTimersByTimeAsync(1_000);
    // The shell's own failure for an exit with no line, as a webview that polls sees it.
    failure = {
      code: 'SIDECAR_EXITED',
      message: null,
      backupFile: null,
      appVersion: null,
      dataDir: null
    };
    await vi.advanceTimersByTimeAsync(200);

    const error = await settled;
    expect((error as InstanceType<Bridge['StartupFailedError']>).failure).toEqual({
      code: 'SIDECAR_EXITED',
      message: null,
      backupFile: null,
      appVersion: null,
      dataDir: '/data/monghoul'
    });
    expect((error as Error).message).toBe('SIDECAR_EXITED');
  });

  it('opens the data folder through the shell, with no path from the renderer', async () => {
    invoke.mockResolvedValue(null);
    const bridge = await loadBridge();

    await bridge.openDataFolder();

    expect(invoke).toHaveBeenCalledWith('open_data_folder');
  });
});

describe('bridge — same-origin fallback', () => {
  it('serves itself from the page origin when there is no shell and no params', async () => {
    const bridge = await loadBridge();

    await bridge.initBridge();

    expect(bridge.getTrpcUrl()).toBe(`${window.location.origin}/trpc`);
    expect(bridge.getAuthHeaders()).toEqual({});
  });
});

describe('bridge — a sidecar that stops after it was ready', () => {
  const ready = () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_server_port' ? 41111 : 'shell-token'
    );
  };

  it('sends nothing to the old port once the shell reports the stop, and drops the token', async () => {
    ready();
    const bridge = await loadBridge();
    await bridge.initBridge();
    const network = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const seen = vi.fn();
    bridge.onServerStopped(seen);

    await bridge.bridgeFetch(`${bridge.getTrpcUrl()}/system.getVersion`);
    expect(network).toHaveBeenCalledTimes(1);
    expect(bridge.isServerStopped()).toBe(false);

    fire('sidecar-stopped', null);

    expect(seen).toHaveBeenCalledTimes(1);
    expect(bridge.isServerStopped()).toBe(true);
    expect(bridge.getAuthHeaders()).toEqual({});
    await expect(bridge.bridgeFetch(`${bridge.getTrpcUrl()}/tabs.setCode`)).rejects.toThrow(
      'background service stopped'
    );
    expect(network).toHaveBeenCalledTimes(1);
    network.mockRestore();
  });

  it('tells a listener that subscribes after the stop at once, and each listener once', async () => {
    ready();
    const bridge = await loadBridge();
    await bridge.initBridge();
    const early = vi.fn();
    const gone = vi.fn();
    bridge.onServerStopped(early);
    bridge.onServerStopped(gone)();

    fire('sidecar-stopped', null);
    fire('sidecar-stopped', null);
    const late = vi.fn();
    bridge.onServerStopped(late);

    expect(early).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('a window that starts after the stop shows the failure screen at once', async () => {
    (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    const stopped = {
      code: 'SIDECAR_STOPPED',
      message: null,
      backupFile: null,
      appVersion: null,
      dataDir: '/data/monghoul'
    };
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_startup_state'
        ? { migrating: null, failure: stopped, dataDir: '/data/monghoul' }
        : null
    );
    const bridge = await loadBridge();

    const error = await bridge.initBridge().catch((e: unknown) => e);

    expect((error as InstanceType<Bridge['StartupFailedError']>).failure.code).toBe(
      'SIDECAR_STOPPED'
    );
  });
});
