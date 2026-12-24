/**
 * Take the root key out of `process.env` at import, before anything can spawn a worker thread. The
 * Tauri host passes it in `MONGHOUL_SECRET_KEY` (`src-tauri/src/sidecar.rs`), and a worker keeps a
 * copy of its parent's environment for life, so the delete must precede the first worker. A delete
 * on first read in `secretKey.ts` would be too late in a dev build: the logger's `pino.transport`
 * spawns a worker at import. A leaf module with no imports, so it cannot be initialized late;
 * `secretKey.ts` decodes the captured value.
 */

const ENV_KEY = 'MONGHOUL_SECRET_KEY';
const ENV_SOURCE = 'MONGHOUL_SECRET_KEY_SOURCE';

export interface CapturedSecretKeyEnv {
  /** The raw value the host sent, undecoded. `undefined` when the host sent none. */
  raw: string | undefined;
  /** The host's label for where the key came from, unvalidated. */
  source: string | undefined;
}

function take(): CapturedSecretKeyEnv {
  const raw = process.env[ENV_KEY];
  const source = process.env[ENV_SOURCE];
  delete process.env[ENV_KEY];
  delete process.env[ENV_SOURCE];
  return { raw, source };
}

let captured = take();

/** What the environment held at import, after which it holds neither variable. */
export function capturedSecretKeyEnv(): CapturedSecretKeyEnv {
  return captured;
}

/**
 * Re-read the environment. Tests only.
 *
 * The capture is a module-load side effect and the bun test runner shares one process across a
 * file, so a test that writes `process.env` is writing it long after the capture. This is the
 * seam that lets a test set up a key state; nothing in `src/` calls it.
 */
export function __recaptureSecretKeyEnvForTests(): void {
  captured = take();
}
