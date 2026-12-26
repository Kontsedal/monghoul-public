/** Release contents and the shared release rules, pure; `RELEASING.md` is the guide. */

import { compareParsed, parseVersion } from '../../../src/shared/releaseVersions';

/** The public repo. The download page, the package managers and the in-app updater read it. */
export const RELEASE_REPO = 'Kontsedal/monghoul-public';

/** The URL every shipped binary asks for updates. It serves the newest final release only. */
export const UPDATER_URL = `https://github.com/${RELEASE_REPO}/releases/latest/download/latest.json`;

/** One build leg: the `build-server.ts` target it compiles the sidecar for. */
export type BuildTarget = 'mac-arm64' | 'mac-x64' | 'win-x64' | 'linux-x64';

export const BUILD_TARGETS: readonly BuildTarget[] = [
  'mac-arm64',
  'mac-x64',
  'win-x64',
  'linux-x64'
];

/**
 * The updater platforms, in the order `latest.json` lists them, and the leg that builds each.
 *
 * The updater asks for `linux-x86_64-deb` in an app from the deb and `linux-x86_64-rpm` in one from
 * the rpm, and falls back to `linux-x86_64`, the AppImage, which neither can install. The rpm has no
 * entry on purpose: the updater runs `rpm -U`, and rpm 6 on Fedora refuses our unsigned package. An
 * rpm install reads the version from the fallback and opens the download page (`installKind.ts`).
 */
export const UPDATER_PLATFORMS: Readonly<Record<string, BuildTarget>> = {
  'windows-x86_64': 'win-x64',
  'linux-x86_64': 'linux-x64',
  'linux-x86_64-deb': 'linux-x64',
  'darwin-aarch64': 'mac-arm64',
  'darwin-x86_64': 'mac-x64'
};

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** `3.0.0` or `3.0.0-rc.1`. Build metadata (`+…`) is not used by this project. */
export function isVersion(version: string): boolean {
  return VERSION.test(version);
}

/** A version with a pre-release part, such as `3.0.0-rc.1`. A final version never has a `-`. */
export function isPrerelease(version: string): boolean {
  return version.includes('-');
}

/** `3.0.0-rc.1` → `3.0.0`. A release candidate shares the release log of its final version. */
export function baseVersion(version: string): string {
  const dash = version.indexOf('-');
  return dash === -1 ? version : version.slice(0, dash);
}

/** The release log a version publishes as its notes. */
export function notesFile(version: string): string {
  return `release-logs/${baseVersion(version)}.md`;
}

/**
 * Semver precedence (`compareParsed` in `src/shared/releaseVersions.ts`): negative when `a` is
 * older than `b`, zero when they are equal. Throws unless both are versions as `isVersion` reads
 * them.
 */
export function compareVersions(a: string, b: string): number {
  const pa = isVersion(a) ? parseVersion(a) : null;
  const pb = isVersion(b) ? parseVersion(b) : null;
  if (!pa || !pb) throw new Error(`Cannot compare ${a} with ${b}: not x.y.z versions.`);
  return compareParsed(pa, pb);
}

/** `2.0.4` → `2.0.5`. A pre-release such as `2.0.0-rc.1` has no obvious next number. */
export function nextPatch(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`${version} is not x.y.z. Pass the next version with --next.`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

/** `WORKING_VERSION.txt` with line 1 replaced; the lines below it stay. */
export function withWorkingVersion(text: string, version: string): string {
  const newline = text.indexOf('\n');
  return newline === -1 ? `${version}\n` : `${version}${text.slice(newline)}`;
}

function withSig(name: string): string[] {
  return [name, `${name}.sig`];
}

/**
 * The site and package managers read these names. A pre-release has no MSI (WiX needs a numeric
 * version). Only the five updater files carry a `.sig`, made by the updater key in `sign-updates`.
 * `tauri build` signs the MSI and the rpm too, with the leg's throwaway key, and those signatures stay
 * out of the release: no published key verifies them.
 */
export function expectedAssets(version: string): Record<BuildTarget, string[]> {
  return {
    'mac-arm64': [`Monghoul_${version}_aarch64.dmg`, ...withSig('Monghoul_aarch64.app.tar.gz')],
    'mac-x64': [`Monghoul_${version}_x64.dmg`, ...withSig('Monghoul_x64.app.tar.gz')],
    'win-x64': [
      ...withSig(`Monghoul_${version}_x64-setup.exe`),
      ...(isPrerelease(version) ? [] : [`Monghoul_${version}_x64_en-US.msi`])
    ],
    'linux-x64': [
      ...withSig(`Monghoul_${version}_amd64.deb`),
      `Monghoul-${version}-1.x86_64.rpm`,
      ...withSig(`Monghoul_${version}_amd64.AppImage`)
    ]
  };
}

/** On Windows the NSIS `.exe`, since an MSI cannot update an NSIS install. */
export function updaterAsset(platform: string, version: string): string {
  switch (platform) {
    case 'windows-x86_64':
      return `Monghoul_${version}_x64-setup.exe`;
    case 'linux-x86_64':
      return `Monghoul_${version}_amd64.AppImage`;
    case 'linux-x86_64-deb':
      return `Monghoul_${version}_amd64.deb`;
    case 'darwin-aarch64':
      return 'Monghoul_aarch64.app.tar.gz';
    case 'darwin-x86_64':
      return 'Monghoul_x64.app.tar.gz';
    default:
      throw new Error(`Unknown updater platform ${platform}`);
  }
}

/** The two software bills of materials: the npm packages and the Rust crates that ship. */
export function sbomAssets(version: string): { npm: string; cargo: string } {
  return {
    npm: `Monghoul_${version}_sbom-npm.cdx.json`,
    cargo: `Monghoul_${version}_sbom-cargo.cdx.json`
  };
}

export const MANIFEST = 'latest.json';
export const CHECKSUMS = 'SHA256SUMS';
/** The Arch package. A final release only, because a pacman version has no hyphen. */
export const PKGBUILD = 'PKGBUILD';

/** Every asset of a complete release, sorted by name. */
export function releaseAssets(version: string): string[] {
  const sboms = sbomAssets(version);
  return [
    ...Object.values(expectedAssets(version)).flat(),
    MANIFEST,
    CHECKSUMS,
    sboms.npm,
    sboms.cargo,
    ...(isPrerelease(version) ? [] : [PKGBUILD])
  ].sort();
}

/** `v3.0.0` → `3.0.0`, or null when the text is not a release tag. */
export function versionOfTag(tag: string): string | null {
  if (!tag.startsWith('v')) return null;
  const version = tag.slice(1);
  return isVersion(version) ? version : null;
}

/** What `release-verify.ts tag` found out about a pushed tag, before it judges it. */
export interface TagFacts {
  tag: string;
  /** The version each version file holds, by file name. */
  versions: Record<string, string>;
  /** The tagged commit is an ancestor of `origin/main`. */
  onMain: boolean;
  /** The release for this tag, when one exists. A draft is a leftover of a failed run. */
  existing: { draft: boolean } | null;
  /** Every release of the repository, drafts included. */
  releases: readonly ListedRelease[];
  /** What GitHub answered for the release it marks latest. */
  latest: Lookup<string>;
}

/** A release as the list reads it, cut to what the order check needs. */
export interface ListedRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
}

/**
 * The answer to one read from GitHub. A 404 is an answer: the thing does not exist. Any other
 * failure, such as a 5xx, a rate limit or no network, is `failed`, and a check that needs the
 * answer must stop rather than read it as "none".
 */
export type Lookup<T> =
  { kind: 'found'; value: T } | { kind: 'absent' } | { kind: 'failed'; reason: string };

/** What a `gh api` call printed and returned. */
export interface GhOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** A `gh api` result as a lookup. gh exits 1 on a 404 and prints `(HTTP 404)` on stderr. */
export function lookupOf(output: GhOutput): Lookup<string> {
  if (output.exitCode === 0) return { kind: 'found', value: output.stdout };
  let status: unknown;
  try {
    status = (JSON.parse(output.stdout) as { status?: unknown }).status;
  } catch {
    status = undefined;
  }
  if (/\(HTTP 404\)/.test(output.stderr) || status === '404') return { kind: 'absent' };
  return { kind: 'failed', reason: output.stderr.trim() || `gh exited ${output.exitCode}` };
}

/**
 * Whether `tag` may be published now without moving the updater backwards. The updater serves the
 * release GitHub marks latest, so a version must be newer than every published final release,
 * a release candidate included: `3.0.0-rc.2` after `3.0.0` is refused. Its own draft does not
 * count. A failed read of the latest release refuses too.
 */
export function orderProblems(input: {
  tag: string;
  releases: readonly ListedRelease[];
  latest: Lookup<string>;
}): string[] {
  const { tag, releases, latest } = input;
  const version = versionOfTag(tag);
  if (version === null) return [`${tag} is not a release tag.`];
  if (latest.kind === 'failed') {
    return [`The latest release could not be read, so the order is unknown: ${latest.reason}`];
  }
  const finals = releases
    .filter((r) => !r.draft && !r.prerelease && r.tag_name !== tag)
    .map((r) => r.tag_name);
  if (latest.kind === 'absent' && finals.length > 0) {
    return [`GitHub marks no release latest, but ${finals.join(', ')} is published. Check it.`];
  }
  const candidates = latest.kind === 'found' ? [...finals, latest.value] : finals;
  let newest: string | null = null;
  for (const candidate of candidates) {
    const candidateVersion = versionOfTag(candidate);
    if (candidateVersion === null) continue;
    const newestVersion = newest === null ? null : versionOfTag(newest);
    if (newestVersion === null || compareVersions(candidateVersion, newestVersion) > 0) {
      newest = candidate;
    }
  }
  const newestVersion = newest === null ? null : versionOfTag(newest);
  if (newestVersion !== null && compareVersions(version, newestVersion) <= 0) {
    return [`${tag} is not newer than the latest release ${newest}.`];
  }
  return [];
}

/** The problems that stop a tag from being built. Empty means it may go ahead. */
export function tagProblems(facts: TagFacts): string[] {
  const problems: string[] = [];
  const version = versionOfTag(facts.tag);
  if (version === null) {
    return [`${facts.tag} is not a release tag. A release tag is v<x.y.z> or v<x.y.z>-<pre>.`];
  }
  for (const [file, found] of Object.entries(facts.versions)) {
    if (found !== version) problems.push(`${file} says ${found}, not ${version}.`);
  }
  if (!facts.onMain) {
    problems.push(`${facts.tag} does not point at a commit on main. Tag the merged commit.`);
  }
  if (facts.existing && !facts.existing.draft) {
    problems.push(`${facts.tag} is published already. A new build needs a new version.`);
  }
  problems.push(...orderProblems(facts));
  return problems;
}

/** A final release becomes latest, which the updater serves; a pre-release never does. */
export function publishFlags(version: string): string[] {
  return isPrerelease(version)
    ? ['--draft=false', '--prerelease', '--latest=false']
    : ['--draft=false', '--latest'];
}

/** One release as `gh api repos/<repo>/releases` lists it, cut to what the scripts read. */
export interface Release {
  id: number;
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  body: string | null;
  html_url: string;
  assets: { id: number; name: string; digest?: string | null }[];
}

/** Leftover drafts for `tag`; none when the tag is already published. */
export function staleDrafts(
  releases: Release[],
  tag: string
): { drafts: Release[]; problems: string[] } {
  const matching = releases.filter((r) => r.tag_name === tag);
  const published = matching.filter((r) => !r.draft);
  if (published.length > 0) {
    return {
      drafts: [],
      problems: published.map((r) => `${tag} is published already (${r.html_url}).`)
    };
  }
  return { drafts: matching, problems: [] };
}

/** Throws unless `release` is a draft for `tag`. Call it on a fresh read, just before a delete. */
export function assertDeletableDraft(release: Release, tag: string): void {
  if (release.tag_name !== tag) {
    throw new Error(`Release ${release.id} is for ${release.tag_name}, not ${tag}.`);
  }
  if (!release.draft) {
    throw new Error(`Refusing to delete ${release.html_url}: it is published, not a draft.`);
  }
}

/** Text compared the way GitHub keeps it: line endings and the trailing newline do not count. */
export function sameText(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\r\n/g, '\n').trim();
  return norm(a) === norm(b);
}
