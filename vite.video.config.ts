/**
 * The Vite config the video harness serves the renderer from.
 *
 * ## Why a second config rather than a flag in the first
 *
 * `bun run video` runs the REAL app in a plain browser: the real sidecar over tRPC, real SQLite,
 * a real MongoDB. The one thing a browser cannot give it is Tauri, and a handful of modules reach
 * `window.__TAURI_INTERNALS__` on import or on their first effect. Storybook solved this years
 * ago with `resolve.alias` onto stub modules, and the answer here is the same list —
 * `scripts/lib/browser/tauriStubAliases.ts`, shared by both hosts.
 *
 * That list has no business in `vite.config.ts`. It exists to make the app work where Tauri is
 * absent, which in the shipped app is never, and a production config that carries a
 * "pretend Tauri isn't here" branch is a config someone will eventually ship with the branch on.
 * So it lives here, and this file is the real config with one thing merged over it.
 *
 * Everything else — the root, the aliases, the Monaco worker plugin and its long explanation, the
 * dev server middleware — comes from `vite.config.ts` unchanged. A video is only evidence about
 * the app if the app it records is built the way the app is built.
 */
import { defineConfig, mergeConfig, type UserConfig, type UserConfigFnObject } from 'vite';
import { tauriStubAliases } from './scripts/lib/browser/tauriStubAliases';
import baseConfig from './vite.config';

export default defineConfig((env) => {
  // `vite.config.ts` exports the function form (it branches on `command`), so it has to be called
  // with the env Vite handed us rather than spread as an object.
  const base = (baseConfig as UserConfigFnObject)(env) as UserConfig;

  return mergeConfig(base, {
    resolve: { alias: tauriStubAliases() },
    /*
     * A cache of its own. The aliases above change the dependency hash, so this server and
     * `bun run dev` re-optimized one shared `node_modules/.vite` over each other. Each re-optimize
     * reloads the other server's page: a take on 2026-10-02, recorded while `bun run dev` ran,
     * lost its query editor mid-scene and failed on `expectEditor`.
     */
    cacheDir: 'node_modules/.vite-video'
  } satisfies UserConfig);
});
