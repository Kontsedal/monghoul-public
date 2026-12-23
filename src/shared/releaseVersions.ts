/**
 * Semantic versions as the release notes read them, and the releases GitHub publishes. The
 * renderer picks and joins the notes (`platform/releaseNotes.ts`); the sidecar reads them from GitHub
 * (`sidecar/system/releaseNotes.ts`), because the webview connects only to the app and its sidecar.
 */

/** The GitHub repository whose releases carry the notes. The updater reads the same one. */
export const RELEASES_REPO = 'Kontsedal/monghoul-public';

export interface PublishedRelease {
  version: string;
  body: string | null;
}

export interface ParsedVersion {
  core: [number, number, number];
  pre: (string | number)[];
}

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** `null` for a string that is not a semantic version. */
export function parseVersion(version: string): ParsedVersion | null {
  const match = VERSION_RE.exec(version.trim());
  if (!match) return null;
  const pre = match[4] ? match[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id)) : [];
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre };
}

/**
 * Semantic-version order: negative when `a` comes first. A prerelease comes before its final
 * release (`2.0.0-rc.1` < `2.0.0`), and numeric identifiers compare as numbers (`rc.10` > `rc.9`).
 */
export function compareParsed(a: ParsedVersion, b: ParsedVersion): number {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length;
  const length = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < length; i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x === 'number') return -1;
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** `null` when either side is not a semantic version. */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  return compareParsed(pa, pb);
}
