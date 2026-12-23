/**
 * The Tauri stub aliases every BROWSER host of the renderer needs.
 *
 * ## Why this is shared rather than written twice
 *
 * Two tools host the renderer in a plain browser: Storybook (`.storybook/main.ts`, for
 * `bun run shot` and `bun run layout:check`) and the video harness (`vite.video.config.ts`, for
 * `bun run video`). In both, a handful of Tauri modules reach `window.__TAURI_INTERNALS__`, which
 * does not exist outside the shell, and both need the same answer. A copy of the list is a list
 * one host will be missing an entry from (see `mocks/tauri-runtime.ts` for what each stub is for).
 *
 * ## The stubs themselves stay in `.storybook/mocks/`
 *
 * Storybook is their main consumer, and moving five files to express "two hosts use these" would
 * cost more than the pointer this module already is.
 *
 * ## Safe as plain aliases
 *
 * None of these keys is a prefix of another, so the alias-ordering problem `.storybook/main.ts`
 * describes at length for `@renderer` cannot reach them.
 */
import { resolve } from 'node:path';

const mocks = (file: string): string =>
  resolve(import.meta.dirname, '..', '..', '..', '.storybook', 'mocks', file);

/**
 * Module id → stub file, for `resolve.alias`.
 *
 * The two groups are not the same problem. The first reaches a WINDOW, and a story or a recording
 * wants those calls to be harmless no-ops. The second reaches the native BRIDGE, and without a
 * stub each one throws on import or on first effect — a `[DeepLink] getCurrent failed`, an
 * uncaught `transformCallback` TypeError from `listen()`, and a `getCurrentWindow().metadata`
 * throw out of `useWindowBounds`. None is fatal, and all three are noise in the one place a
 * person looks when something looks wrong.
 */
export function tauriStubAliases(): Record<string, string> {
  return {
    // Windows and dialogs — real calls, stubbed to no-ops.
    '@tauri-apps/api/window': mocks('tauri.ts'),
    '@tauri-apps/api/webviewWindow': mocks('tauri.ts'),
    '@tauri-apps/plugin-dialog': mocks('tauri-dialog.ts'),
    '@tauri-apps/plugin-opener': mocks('tauri-opener.ts'),
    // The file dialogs' `invoke`: the open dialog answers a fixed file, so a scene can
    // show a window after a file pick.
    '@tauri-apps/api/core': mocks('tauri-core.ts'),
    // The three that reach the native bridge. Added to Storybook 2026-08-22, when a test that
    // actually rendered a story showed what their absence cost.
    '@tauri-apps/api/event': mocks('tauri-runtime.ts'),
    '@tauri-apps/plugin-process': mocks('tauri-runtime.ts'),
    '@tauri-apps/plugin-updater': mocks('tauri-runtime.ts')
  };
}
