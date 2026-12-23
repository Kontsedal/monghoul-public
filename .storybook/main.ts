import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineMain } from '@storybook/react-vite/node';
import type { Plugin } from 'vite';
import { tauriStubAliases } from '../scripts/lib/browser/tauriStubAliases';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fromRoot = (path: string) => resolve(__dirname, '..', path);

/** Vite ids use forward slashes; `node:path` gives backslashes on Windows. */
const asId = (path: string) => path.replace(/\\/g, '/');

/**
 * Swap the sidecar transport for the mock by redirecting the file, not the specifier.
 *
 * An alias for `@renderer/platform/client` does not work: `@renderer` matches it as a prefix, and the alias
 * order is not ours to control, because Storybook merges `vite.config.ts` and its own defaults over
 * `viteFinal`'s result. An ordered array seems to work after an HMR re-transform, but a cold server
 * still resolves the real module.
 *
 * So the plugin resolves the specifier the way Vite would and compares the answer with the real
 * client's path. That works whichever alias won, and for a relative `'../client'` too.
 *
 * The swap is needed because the real client throws `Bridge not initialized` until `initBridge()`
 * runs and has no seam for another transport. Every controller reaches the sidecar through
 * `ctx.deps.trpc`, so one swap serves the whole tree (see `mocks/client.ts`).
 *
 * When this breaks, every app-level story shows Storybook's error panel, and only `bun run shot` on
 * a cold Storybook finds it.
 */
function mockSidecarTransport(): Plugin {
  const realClient = asId(fromRoot('src/renderer/platform/client.ts'));
  const mockClient = asId(resolve(__dirname, 'mocks/client.ts'));

  return {
    name: 'monghoul:mock-sidecar-transport',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      // `skipSelf` so asking Vite to resolve does not re-enter this hook.
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      return asId(resolved.id.split('?')[0] ?? '') === realClient ? mockClient : null;
    }
  };
}

export default defineMain({
  stories: ['../src/renderer/**/*.stories.@(ts|tsx)'],
  framework: '@storybook/react-vite',
  async viteFinal(config) {
    const { default: tailwindcss } = await import('@tailwindcss/vite');

    config.plugins = [...(config.plugins || []), tailwindcss(), mockSidecarTransport()];

    /**
     * The path aliases and the Tauri stubs. Plain aliases are safe here because none is a prefix of
     * another; `@renderer/platform/client` is handled by `mockSidecarTransport`. The Tauri entries come from
     * `scripts/lib/browser/tauriStubAliases.ts`, which the video harness shares.
     */
    config.resolve = {
      ...config.resolve,
      alias: {
        ...config.resolve?.alias,
        '@renderer': fromRoot('src/renderer'),
        '@shared': fromRoot('src/shared'),
        '@sidecar': fromRoot('src/sidecar'),
        ...tauriStubAliases()
      }
    };

    /**
     * The version the status bar and the About drawer print. `vite.config.ts` defines it from
     * `package.json`, which holds the last shipped version until the release bump. A capture for
     * the release in development sets `MONGHOUL_STAMP_VERSION` instead: `scripts/storybook/readme-shots.ts`
     * starts its own Storybook with line 1 of `WORKING_VERSION.txt`.
     */
    const stamp = process.env['MONGHOUL_STAMP_VERSION'];
    if (stamp) config.define = { ...config.define, __APP_VERSION__: JSON.stringify(stamp) };

    return config;
  }
});
