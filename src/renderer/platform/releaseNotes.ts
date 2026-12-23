/**
 * The release notes the app shows on its first launch after an update. Someone who skips versions
 * sees every release after the recorded version up to the running one, newest first.
 *
 * The recorded version (`lastSeenVersion` in the sidecar's key-value store) decides whether notes
 * show again:
 *
 * - Nothing recorded is a first install: record the running version, show nothing.
 * - The same version: do nothing, no network.
 * - An older running version is a downgrade: show nothing and keep the newer record.
 * - A failed fetch, a list without the running version yet, or a note that could not open: record
 *   nothing, so the next launch retries.
 * - A list with nothing to show: record the version, so GitHub is not called on every launch.
 *
 * A release candidate is left out when its final release is in the range too; moving between
 * candidates still shows each one's notes.
 */

import {
  compareParsed,
  compareVersions,
  type ParsedVersion,
  type PublishedRelease,
  parseVersion,
  RELEASES_REPO
} from '@shared/releaseVersions';

export { compareVersions, parseVersion };

/** The key in the sidecar's key-value store. One of `RENDERER_KV_KEYS`. */
export const LAST_SEEN_VERSION_KEY = 'lastSeenVersion';

/** More releases than this are not put in one note. The rest get a link to the release page. */
export const MAX_RELEASES_SHOWN = 20;

/**
 * The releases after `from`, up to and including `to`, newest first. A candidate is left out when
 * the final release of the same version is in the range.
 */
export function releasesBetween(
  releases: PublishedRelease[],
  from: string,
  to: string
): PublishedRelease[] {
  const lower = parseVersion(from);
  const upper = parseVersion(to);
  if (!lower || !upper) return [];
  const inRange: { release: PublishedRelease; parsed: ParsedVersion }[] = [];
  const seen = new Set<string>();
  for (const release of releases) {
    const parsed = parseVersion(release.version);
    if (!parsed) continue;
    if (compareParsed(parsed, lower) <= 0 || compareParsed(parsed, upper) > 0) continue;
    const key = `${parsed.core.join('.')}-${parsed.pre.join('.')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    inRange.push({ release, parsed });
  }
  const finals = new Set(
    inRange.filter((r) => r.parsed.pre.length === 0).map((r) => r.parsed.core.join('.'))
  );
  return inRange
    .filter((r) => r.parsed.pre.length === 0 || !finals.has(r.parsed.core.join('.')))
    .sort((a, b) => compareParsed(b.parsed, a.parsed))
    .map((r) => r.release);
}

export interface ReleaseNote {
  title: string;
  sourceLabel: string;
  content: string;
}

/** A body opens with "Monghoul 1.14.1" on its own line. A heading names it in a joined note. */
function withoutTitleLine(body: string, version: string): string {
  const lines = body.replace(/^\s+/, '').split(/\r?\n/);
  if (lines[0]?.trim() === `Monghoul ${version}`) return lines.slice(1).join('\n').trim();
  return body.trim();
}

/**
 * One note for the releases `releasesBetween` picked. One release keeps its body as it is.
 * Several get a heading each, under a line that names the update.
 * `null` when no release has a body.
 */
export function composeReleaseNote(
  releases: PublishedRelease[],
  from: string,
  to: string
): ReleaseNote | null {
  const withBody = releases.filter((r) => r.body?.trim());
  if (withBody.length === 0) return null;
  if (withBody.length === 1) {
    const only = withBody[0] as PublishedRelease;
    return {
      title: `Release Notes v${only.version}`,
      sourceLabel: `Changelog v${only.version}`,
      content: (only.body as string).trim()
    };
  }
  const shown = withBody.slice(0, MAX_RELEASES_SHOWN);
  const hidden = withBody.length - shown.length;
  const parts = [
    `You updated from v${from} to v${to}. These are the notes of the ${withBody.length} releases in between, newest first.`
  ];
  for (const release of shown) {
    parts.push(
      `# v${release.version}\n\n${withoutTitleLine(release.body as string, release.version)}`
    );
  }
  if (hidden > 0) {
    parts.push(
      `${hidden} earlier releases are not shown here. Their notes are on the [releases page](https://github.com/${RELEASES_REPO}/releases).`
    );
  }
  return {
    title: `Release Notes v${from} to v${to}`,
    sourceLabel: `Changelog v${from} to v${to}`,
    content: parts.join('\n\n---\n\n')
  };
}

export interface PostUpdateDeps {
  getVersion: () => Promise<string>;
  /** The recorded version, `null` when there is none. */
  readLastSeen: () => Promise<string | null>;
  recordSeen: (version: string) => Promise<void>;
  /**
   * The published releases down to a version, newest first, or `null`: `system.releasesSince`,
   * which reads GitHub in the sidecar. The page connects to nothing but the app and its sidecar.
   */
  listReleases: (from: string) => Promise<PublishedRelease[] | null>;
  /** Opens the note. A throw means it did not open, so nothing is recorded. */
  open: (note: ReleaseNote) => Promise<void>;
}

/**
 * The whole first-launch check. Never throws: every failure leaves the record as it was, which is
 * what makes the next launch try again.
 */
export async function showPostUpdateNotes(deps: PostUpdateDeps): Promise<void> {
  try {
    const current = await deps.getVersion();
    const lastSeen = await deps.readLastSeen();
    if (lastSeen === current) return;
    const order = lastSeen ? compareVersions(current, lastSeen) : null;
    // A first install, or a record this code cannot read. There is no range to show.
    if (!lastSeen || order === null) {
      await deps.recordSeen(current);
      return;
    }
    // A downgrade. The newer record stays, so the way back up shows nothing already read.
    if (order <= 0) return;

    const releases = await deps.listReleases(lastSeen);
    if (!releases) return;
    // The running version is not published yet: try again on the next launch.
    if (!releases.some((r) => compareVersions(r.version, current) === 0)) return;

    const note = composeReleaseNote(
      releasesBetween(releases, lastSeen, current),
      lastSeen,
      current
    );
    if (note) await deps.open(note);
    await deps.recordSeen(current);
  } catch {
    // No network, no sidecar yet, not in Tauri, or the note did not open. Nothing was recorded.
  }
}
