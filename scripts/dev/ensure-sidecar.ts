/**
 * Build the sidecar binary for this machine when it is missing. `bun run dev` runs this first.
 *
 * `tauri dev` runs `tauri-build`, which fails when the `externalBin` file does not exist, though a
 * debug run starts the sidecar from source. Without this step a fresh clone needs one
 * `bun run build:server` before its first `bun run dev`. When the file exists, this does nothing.
 */
import { existsSync } from 'node:fs';
import { detectCurrentTarget, sidecarFile } from '../release/build-server';

interface EnsureDeps {
  readonly exists: (path: string) => boolean;
  /** Runs `build-server.ts` and returns its exit code. */
  readonly build: () => Promise<number>;
}

/** Builds the sidecar only when `path` is missing. Throws when the build fails. */
export async function ensureSidecar(path: string, deps: EnsureDeps): Promise<'present' | 'built'> {
  if (deps.exists(path)) return 'present';
  console.log(`No sidecar binary at ${path}. Building it once with build-server.ts...`);
  const code = await deps.build();
  if (code !== 0) throw new Error(`build-server.ts failed with exit code ${code}`);
  if (!deps.exists(path)) throw new Error(`build-server.ts did not write ${path}`);
  return 'built';
}

async function buildServer(): Promise<number> {
  const proc = Bun.spawn(['bun', 'run', 'scripts/release/build-server.ts'], {
    stdout: 'inherit',
    stderr: 'inherit'
  });
  return proc.exited;
}

if (import.meta.main) {
  try {
    await ensureSidecar(sidecarFile(detectCurrentTarget()), {
      exists: existsSync,
      build: buildServer
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
