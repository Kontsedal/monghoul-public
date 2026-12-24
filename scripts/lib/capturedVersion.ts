/**
 * Warn when the version the app is about to STAMP is not the version being developed.
 *
 * ## Why this exists
 *
 * The footer prints `__APP_VERSION__`, which `vite.config.ts` defines from `package.json`. That
 * file carries the last SHIPPED version for most of a cycle, because `bun run bump` runs at
 * release time. So a screenshot or a video taken during a cycle stamps the PREVIOUS version in the
 * status bar, and only a person looking at the picture would notice.
 *
 * A note in a guide does not catch this, because the person capturing an asset is not reading the
 * release guide. The capture itself has to say it, so both `bun run shot` and `bun run video`
 * call this before they take anything.
 *
 * It WARNS rather than fails. A shot of a bug during a cycle is a normal thing to want, and a
 * blocked capture would be worked around within a day. The fix is one command, and it is printed.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Line 1 of `WORKING_VERSION.txt` — the version in development, or null if the file is absent. */
function workingVersion(): string | null {
  const path = resolve('WORKING_VERSION.txt');
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf-8').split('\n')[0]?.trim() || null;
}

/** The version the renderer will print, which is `package.json`'s and nothing else. */
function stampedVersion(): string | null {
  const path = resolve('package.json');
  if (!existsSync(path)) return null;
  const version = JSON.parse(readFileSync(path, 'utf-8')).version;
  return typeof version === 'string' ? version : null;
}

/**
 * Print a warning if the captured asset will show the wrong version. Returns what it found, so a
 * caller can report it too.
 */
export function warnOnStaleCaptureVersion(): { stamped: string; working: string } | null {
  const stamped = stampedVersion();
  const working = workingVersion();
  if (stamped === null || working === null || stamped === working) return null;

  console.warn('');
  console.warn(`  WARNING  this capture stamps v${stamped}, but the tree develops v${working}.`);
  console.warn(`           The footer, the About drawer and every poster frame will read`);
  console.warn(`           "Monghoul v${stamped}". Bump first, or the asset dates itself:`);
  console.warn('');
  console.warn(`             bun run bump ${working}`);
  console.warn('');
  return { stamped, working };
}
