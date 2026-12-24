/**
 * Boot the REAL sidecar, outside Tauri.
 *
 * `bun run src/sidecar/index.ts` is the same entry Tauri spawns, so a caller gets the real HTTP
 * server, the real tRPC router, real models and repositories and a real SQLite file. The only
 * substitutions are `MONGHOUL_DATA_DIR` (a fresh temp dir per sidecar, so nothing touches the
 * developer's app data) and an empty Mixpanel token.
 *
 * The handshake is the sidecar's own: it prints
 * `{"type":"SERVER_READY","port":N,"token":"…"}` on stdout once the server is listening
 * (`src/sidecar/app.ts`), which is how the Tauri shell discovers both. The port is dynamic and the
 * token is regenerated per start, so nothing here may be hardcoded.
 *
 * ## Two consumers, and why this lives in `scripts/lib/`
 *
 * The client-integration suite (`tests/clientIntegration/harness.ts`) and the video harness
 * (`bun run video`) both boot through it. Each detail below has a reason: the Windows
 * `shell: true`, the `exit` listener that has to be removed before an ordinary shutdown, and the
 * second `SIGKILL` because Bun on Windows sometimes ignores the first signal. A second copy would
 * get one of them wrong. `tests/` importing `scripts/` is the right direction; the reverse would
 * not be.
 */
import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseServerReady, type ServerReady } from './serverReady';

export interface SidecarOptions {
  /**
   * Extra environment for the sidecar process, merged over the defaults below.
   *
   * The approval broker reads its hold window and TTL from `process.env` at CALL time
   * (`approvalBroker.ts`), which is what lets a client-integration case drive a real gated tool
   * without a 55-second wait. Keep it to knobs the sidecar reads that way — anything the app
   * stores belongs in a `trpc` call, where the test states it the way a user would.
   */
  env?: Record<string, string>;
}

export interface Sidecar {
  /** Port the sidecar's HTTP server bound to. */
  port: number;
  /** Bearer token this sidecar accepts on `/trpc`. */
  token: string;
  /** The secret of the host routes, from `SERVER_READY`. */
  hostSecret: string;
  /** A dialog grant for `path`, issued by the sidecar's host route as the Tauri host asks for one. */
  grant(path: string, purpose: 'read' | 'write' | 'directory'): Promise<string>;
  /** `http://127.0.0.1:{port}/trpc` — what the tRPC client points at. */
  url: string;
  /** The temp data dir holding this sidecar's SQLite file. */
  dataDir: string;
  /** Everything the sidecar wrote to stderr, for failure messages. */
  stderr(): string;
  /** Everything the sidecar wrote to stdout: the handshake and its log lines. */
  stdout(): string;
  stop(): Promise<void>;
}

const READY_TIMEOUT_MS = 60_000;

export async function startSidecar(options: SidecarOptions = {}): Promise<Sidecar> {
  const dataDir = mkdtempSync(join(tmpdir(), 'monghoul-it-'));
  return bootSidecar(dataDir, options.env);
}

/**
 * An app restart: stop the sidecar's process and boot a new one on the same data dir, so the new
 * process reads the store the old one wrote. The caller stops the new one, which removes the data
 * dir.
 */
export async function restartSidecar(sidecar: Sidecar): Promise<Sidecar> {
  await (sidecar as Sidecar & { stopProcess?: () => Promise<void> }).stopProcess?.();
  return bootSidecar(sidecar.dataDir);
}

/**
 * The handshake in one stdout line, by the shell's rule (`serverReady.ts`). `null` for any other
 * line, a partial one, and a `SERVER_READY` with a bad port or token, which the shell ignores too.
 * A `SERVER_READY` with no `hostSecret` throws: every grant would then fail later with a 401.
 */
export function readyFromLine(line: string): ServerReady | null {
  const trimmed = line.trim();
  // The handshake is one JSON object on its own line; everything else the
  // sidecar writes to stdout is pino output and is not parsed.
  if (!trimmed.startsWith('{')) return null;
  const handshake = parseServerReady(trimmed);
  if (handshake === null) return null;
  if ('ready' in handshake) return handshake.ready;
  if (handshake.malformed === 'hostSecret') {
    throw new Error('sidecar reported SERVER_READY with no hostSecret');
  }
  return null;
}

/** The command that starts the sidecar from source. Tauri runs the same entry in a debug build. */
const SIDECAR_COMMAND = ['bun', 'run', 'src/sidecar/index.ts'] as const;

/**
 * `MONGHOUL_SIDECAR_BINARY`: the path of a compiled sidecar to boot in place of the source entry.
 * A release build runs the compiled binary, so a suite run with this set tests what users get.
 * The binary bakes `NODE_ENV=production`, so a case that needs a test-only route fails there.
 */
const SIDECAR_BINARY = process.env['MONGHOUL_SIDECAR_BINARY'] ?? '';

async function bootSidecar(
  dataDir: string,
  extraEnv?: Record<string, string>
): Promise<Sidecar & { stopProcess(): Promise<void> }> {
  const options: SpawnOptions = {
    cwd: process.cwd(),
    env: {
      ...process.env,
      MONGHOUL_DATA_DIR: dataDir,
      MIXPANEL_TOKEN: '',
      NODE_ENV: 'test',
      ...extraEnv
    },
    stdio: ['pipe', 'pipe', 'pipe']
  };
  // Windows needs a shell to find `bun`. Node 24 and later warn (DEP0190) when `shell: true` gets
  // an argument array, because the shell joins the arguments without escaping them. So on Windows
  // the shell gets one command string, and elsewhere `spawn` gets the array and no shell.
  // A compiled binary needs no shell: `spawn` gets its path.
  const proc: ChildProcess = SIDECAR_BINARY
    ? spawn(SIDECAR_BINARY, [], options)
    : process.platform === 'win32'
      ? spawn(SIDECAR_COMMAND.join(' '), { ...options, shell: true })
      : spawn(SIDECAR_COMMAND[0], SIDECAR_COMMAND.slice(1), options);

  let stderr = '';
  proc.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  let stdout = '';
  proc.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });

  const ready = await new Promise<{ port: number; token: string; hostSecret: string }>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(`sidecar did not report SERVER_READY in ${READY_TIMEOUT_MS}ms\n${stderr}`)
        );
      }, READY_TIMEOUT_MS);

      let buffer = '';
      proc.stdout?.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        // The handshake is one JSON object on its own line; everything else the
        // sidecar writes to stdout is pino output and is not parsed.
        for (const line of buffer.split('\n')) {
          let found: ReturnType<typeof readyFromLine>;
          try {
            found = readyFromLine(line);
          } catch (err) {
            clearTimeout(timer);
            proc.kill();
            reject(err);
            return;
          }
          if (found) {
            clearTimeout(timer);
            resolve(found);
            return;
          }
        }
      });

      proc.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`sidecar exited with code ${code} before SERVER_READY\n${stderr}`));
      });
    }
  );

  // The `exit` rejection above must not fire for the ordinary shutdown below.
  proc.removeAllListeners('exit');

  /** Stop the process but KEEP the data dir — what a re-boot against the same DB needs. */
  const stopProcess = async () => {
    await new Promise<void>((resolve) => {
      if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
      proc.once('exit', () => resolve());
      /*
       * Close stdin, as the Tauri host quits the sidecar. On Windows `proc` is the `cmd.exe`
       * wrapper, and a kill ends only the wrapper: its `exit` can come while the sidecar under it
       * still holds the store, so a second boot's open fails with `disk I/O error` and the data
       * dir's `rmSync` with `EPERM`. With stdin closed, the sidecar shuts down and the wrapper
       * exits after it.
       */
      proc.stdin?.end();
      // A sidecar that does not stop in time: don't hang the suite.
      setTimeout(() => {
        proc.kill('SIGKILL');
        resolve();
      }, 5_000);
    });
  };

  return {
    port: ready.port,
    token: ready.token,
    hostSecret: ready.hostSecret,
    grant: async (path, purpose) => {
      const response = await fetch(`http://127.0.0.1:${ready.port}/host/dialog-grant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Monghoul-Host-Secret': ready.hostSecret },
        body: JSON.stringify({ path, purpose })
      });
      if (!response.ok) throw new Error(`the host route refused a grant: ${response.status}`);
      return ((await response.json()) as { grant: string }).grant;
    },
    url: `http://127.0.0.1:${ready.port}/trpc`,
    dataDir,
    stderr: () => stderr,
    stdout: () => stdout,
    stopProcess,
    stop: async () => {
      await stopProcess();
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // a Windows file lock on the SQLite file — the temp dir is disposable
      }
    }
  };
}
