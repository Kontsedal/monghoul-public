/**
 * Defensive about `navigator` on purpose. `navigator.platform` is a deprecated DOM field typed as
 * `string`, and the type is a lie off the browser: the client-integration suite runs on
 * `environment: 'node'`, where `globalThis.navigator` exists with a `userAgent` and no `platform`
 * at all, so a bare `navigator.platform.toUpperCase()` would throw at module load for anything that
 * imported this file. `userAgent` is the fallback because it carries "Mac OS X" in a real browser
 * and "Node.js/22" headlessly, which answers false, which is right.
 */
export const isMac = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.platform || navigator.userAgent || '';
  return platform.toUpperCase().includes('MAC');
};

/** Cached platform flags (evaluated once) */
export const IS_MAC = isMac();
