/**
 * App version — injected at compile time via `--define __APP_VERSION__` in production,
 * or read from package.json in dev mode.
 */
export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined'
    ? __APP_VERSION__
    : (() => {
        try {
          return require('../../../package.json').version;
        } catch {
          return 'dev';
        }
      })();

// Make TypeScript aware of the global defines
declare const __APP_VERSION__: string;
