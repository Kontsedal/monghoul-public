// Bridge module — resolves the sidecar server URL and auth token.
//
// In Tauri the sidecar port + token are discovered from the `sidecar-ready` event the Rust shell
// emits when it parses `SERVER_READY` off the sidecar's stdout, with the `get_server_port` /
// `get_server_token` commands as both the already-ready path and the fallback. As a further
// fallback (e.g. standalone Vite dev) both can be passed via ?port= / ?token= query params of the
// page. Only dev tools open such a page (`scripts/checks/csp-check.ts`, the video stage). The token then
// travels in the `Authorization` header alone (`getAuthHeaders`), never in a request's address,
// and `/trpc` refuses `?token=`.
//
// The shell also forwards the sidecar's `STORE_MIGRATING` and
// `STARTUP_FAILED` lines (`sidecar-migrating`, `sidecar-failed`, and `get_startup_state` for a
// webview that starts later), and reports a sidecar that exited before `SERVER_READY`.
//
// A sidecar that exits after `SERVER_READY` is `sidecar-stopped`. The shell forgets the port and
// the token, and this module drops its copy of the token and refuses every later request
// (`bridgeFetch`). So no request, and no write a save lane kept, goes to a port the OS may give
// another process.

let _baseUrl: string | null = null;
let _authToken: string | null = null;
let _stopped = false;
const stopListeners = new Set<() => void>();

/** The error of a request made after the sidecar stopped. */
export const SERVER_STOPPED_MESSAGE = "Monghoul's background service stopped.";

/** Total time we will wait for the sidecar before giving up, and the fallback poll cadence. */
const READY_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 100;
/** How long the renderer waits from the first `STORE_MIGRATING` line; later lines do not extend it. */
export const MIGRATION_BOUND_MS = 10 * 60_000;

/** The code of a sidecar that showed no sign of life within `READY_TIMEOUT_MS`. */
export const STARTUP_TIMEOUT = 'STARTUP_TIMEOUT';
/** The code of a store migration that did not finish within `MIGRATION_BOUND_MS`. */
export const MIGRATION_TIMEOUT = 'STORE_MIGRATING_TIMEOUT';
/** The shell's code for a sidecar that exited after `SERVER_READY` (`startup.rs`). */
export const SIDECAR_STOPPED = 'SIDECAR_STOPPED';

type Invoke = <T>(cmd: string) => Promise<T>;

/** A `STORE_MIGRATING` line: the slow step of startup that runs now. */
export interface StoreMigrating {
  phase: 'copy' | 'backup' | 'stage' | 'vacuum';
  stage: string | null;
  backupFile: string | null;
}

/**
 * Why startup stopped: a `STARTUP_FAILED` line, the shell's `SIDECAR_EXITED`, or one of the two
 * timeouts above. `backupFile` is relative to `dataDir`.
 */
export interface StartupFailure {
  code: string;
  message: string | null;
  backupFile: string | null;
  appVersion: string | null;
  dataDir: string | null;
  /** For `STORE_MIGRATING_TIMEOUT`: the step that ran past the bound. */
  phase?: StoreMigrating['phase'];
}

interface StartupStatus {
  migrating: StoreMigrating | null;
  failure: StartupFailure | null;
  dataDir: string | null;
}

/** Startup stopped. `main.tsx` shows `failure` on the failure screen and does not retry. */
export class StartupFailedError extends Error {
  readonly failure: StartupFailure;

  constructor(failure: StartupFailure) {
    super(failure.message ?? failure.code);
    this.name = 'StartupFailedError';
    this.failure = failure;
  }
}

export interface InitBridgeOptions {
  /** Called once, at the first `STORE_MIGRATING` line: the boot screen says the data upgrades. */
  onMigrating?: (migrating: StoreMigrating) => void;
}

/**
 * Wait for the sidecar: the `sidecar-ready` event or the `get_server_port` poll, whichever answers
 * first; reject with `StartupFailedError` on `sidecar-failed`, on a failure `get_startup_state`
 * reports, or at the deadline. The event is the fast path; the poll serves a webview that starts
 * after the sidecar was ready (a detached window, a reload) and a missed event, and also reads the
 * startup state. The deadline is 20 seconds; the first `STORE_MIGRATING` moves it once to 10
 * minutes from then.
 */
async function waitForSidecar(invoke: Invoke, options: InitBridgeOptions): Promise<number> {
  const { listen } = await import('@tauri-apps/api/event');
  return new Promise<number>((resolve, reject) => {
    let settled = false;
    let deadline = Date.now() + READY_TIMEOUT_MS;
    let migrating: StoreMigrating | null = null;
    let dataDir: string | null = null;
    const unlisteners: Promise<() => void>[] = [];

    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      settle();
      for (const unlisten of unlisteners) void unlisten.then((stop) => stop()).catch(() => {});
    };
    const seeMigrating = (line: StoreMigrating) => {
      if (migrating === null) {
        deadline = Date.now() + MIGRATION_BOUND_MS;
        options.onMigrating?.(line);
      }
      migrating = line;
    };
    const fail = (failure: StartupFailure) =>
      finish(() =>
        reject(new StartupFailedError({ ...failure, dataDir: failure.dataDir ?? dataDir }))
      );
    const timeout = (): StartupFailure =>
      migrating === null
        ? { code: STARTUP_TIMEOUT, message: null, backupFile: null, appVersion: null, dataDir }
        : {
            code: MIGRATION_TIMEOUT,
            message: null,
            // A backup still being written does not exist yet, so it is no restore point.
            backupFile: migrating.phase === 'backup' ? null : migrating.backupFile,
            appVersion: null,
            dataDir,
            phase: migrating.phase
          };

    unlisteners.push(
      listen<number>('sidecar-ready', (event) => finish(() => resolve(event.payload))),
      listen<StoreMigrating>('sidecar-migrating', (event) => seeMigrating(event.payload)),
      listen<StartupFailure>('sidecar-failed', (event) => fail(event.payload))
    );

    void (async () => {
      while (!settled) {
        try {
          const port = await invoke<number | null>('get_server_port');
          if (port) return finish(() => resolve(port));
          const status = await invoke<StartupStatus | null>('get_startup_state');
          if (settled) return;
          dataDir = status?.dataDir ?? dataDir;
          if (status?.failure) return fail(status.failure);
          if (status?.migrating) seeMigrating(status.migrating);
        } catch {
          // Command not yet available — retry
        }
        if (Date.now() >= deadline) return fail(timeout());
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
    })();
  });
}

/**
 * The auth token, which the shell stores just BEFORE the port (`sidecar.rs`) — so by the time either
 * discovery path has a port it is already there. The retry covers the ordering anyway, because a
 * token-less client would fail every call with a 401 and that is a worse failure than waiting 1s.
 */
async function readToken(invoke: Invoke): Promise<string | null> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const token = await invoke<string | null>('get_server_token').catch(() => null);
    if (token) return token;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}

/** The shell's `sidecar-stopped`: tells each listener once. */
function markServerStopped(): void {
  if (_stopped) return;
  _stopped = true;
  _authToken = null;
  for (const listener of [...stopListeners]) listener();
}

/** True after the shell reported that the sidecar exited while the app was open. */
export function isServerStopped(): boolean {
  return _stopped;
}

/** Calls `listener` once when the sidecar stops, at once if it stopped already. */
export function onServerStopped(listener: () => void): () => void {
  if (_stopped) {
    listener();
    return () => {};
  }
  stopListeners.add(listener);
  return () => {
    stopListeners.delete(listener);
  };
}

/** `fetch` for every request to the sidecar. After the stop it rejects and sends nothing. */
export function bridgeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return _stopped ? Promise.reject(new TypeError(SERVER_STOPPED_MESSAGE)) : fetch(input, init);
}

/**
 * Initialize the bridge by discovering the sidecar server port and auth token.
 * Must be called (and awaited) before any tRPC client is created.
 */
export async function initBridge(options: InitBridgeOptions = {}): Promise<void> {
  // 1. Check URL query params — used when running Vite standalone against
  //    a manually-started sidecar.
  const params = new URLSearchParams(window.location.search);
  const urlPort = params.get('port');
  const urlToken = params.get('token');
  if (urlPort) {
    _baseUrl = `http://127.0.0.1:${urlPort}`;
    if (urlToken) _authToken = urlToken;
    return;
  }

  // 2. Running inside Tauri — take whichever answers first, the event or the command.
  if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) {
    const { invoke } = await import('@tauri-apps/api/core');
    // First, so a stop while this window starts is not missed. It stays for the window's life.
    const { listen } = await import('@tauri-apps/api/event');
    void listen('sidecar-stopped', () => markServerStopped()).catch(() => {});
    const port = await waitForSidecar(invoke as Invoke, options);
    _baseUrl = `http://127.0.0.1:${port}`;
    _authToken = await readToken(invoke as Invoke);
    return;
  }

  // 3. Fallback — same origin (e.g. sidecar serves static files directly)
  _baseUrl = window.location.origin;
}

/** Opens the data folder in the file manager, from the failure screen. The shell knows the path. */
export async function openDataFolder(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_data_folder');
}

function getBaseUrl(): string {
  if (!_baseUrl) {
    throw new Error('Bridge not initialized. Call initBridge() first.');
  }
  return _baseUrl;
}

export function getTrpcUrl(): string {
  return `${getBaseUrl()}/trpc`;
}

export function getAuthHeaders(): Record<string, string> {
  return _authToken ? { Authorization: `Bearer ${_authToken}` } : {};
}
