/**
 * The pure part of `scripts/checks/dependency-age.ts`: read the two lockfiles, diff them against a base,
 * apply the allow-list and judge each publish date against a minimum age. Nothing here touches the
 * network, the disk or the clock, so the tests pass all three in.
 *
 * A dependency version must be at least `minDays` old when the project takes it. A version
 * published days ago has had little time for a compromise or a bad release to be noticed.
 */

type Ecosystem = 'npm' | 'crates';

/** One resolved registry package version from a lockfile. */
export interface LockedVersion {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly version: string;
}

/** A lockfile entry the gate does not check, and why. */
interface SkippedEntry {
  readonly ecosystem: Ecosystem;
  readonly entry: string;
  readonly reason: 'workspace' | 'git' | 'path' | 'tarball' | 'other registry' | 'unreadable';
}

export interface ParsedLock {
  readonly versions: LockedVersion[];
  readonly skipped: SkippedEntry[];
}

/** One exception in `scripts/checks/dependency-age.allow.json`. */
export interface AllowEntry {
  readonly name: string;
  readonly version: string;
  readonly reason: string;
  /** `YYYY-MM-DD`. From the day after it, the entry no longer counts. */
  readonly until: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/;
const CRATES_IO = new Set([
  'registry+https://github.com/rust-lang/crates.io-index',
  'sparse+https://index.crates.io/'
]);

export function versionKey(v: LockedVersion): string {
  return `${v.ecosystem}:${v.name}@${v.version}`;
}

/**
 * Splits `name@spec` at the first `@` after the name's first character, so a scoped name keeps
 * its own and a git URL's `git@` stays in the spec.
 */
function splitSpec(spec: string): { name: string; rest: string } | null {
  const at = spec.indexOf('@', 1);
  if (at <= 0) return null;
  return { name: spec.slice(0, at), rest: spec.slice(at + 1) };
}

/**
 * Removes the comments and the trailing commas of `bun.lock`, which is JSON with both. A string
 * keeps its content: the scan skips over each one whole.
 */
function jsoncToJson(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j] ?? '')) j++;
      if (text[j] !== '}' && text[j] !== ']') out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * The registry versions of `bun.lock`. Each package entry is an array whose first item is
 * `name@version`. A registry entry has a plain version and a registry URL as its second item,
 * empty for the default registry. `workspace:`, `github:`, `git+`, `file:` and `link:` entries are
 * skipped, and so is a tarball URL.
 */
export function parseBunLock(text: string): ParsedLock {
  const lock = JSON.parse(jsoncToJson(text)) as { packages?: Record<string, unknown> };
  const versions = new Map<string, LockedVersion>();
  const skipped: SkippedEntry[] = [];
  for (const value of Object.values(lock.packages ?? {})) {
    const entry: unknown[] = Array.isArray(value) ? value : [];
    const first = entry[0];
    if (typeof first !== 'string') {
      skipped.push({ ecosystem: 'npm', entry: String(first), reason: 'unreadable' });
      continue;
    }
    const split = splitSpec(first);
    const reason = split ? npmSkipReason(split.rest, entry[1]) : 'unreadable';
    if (reason || !split) {
      skipped.push({ ecosystem: 'npm', entry: first, reason: reason ?? 'unreadable' });
      continue;
    }
    const v: LockedVersion = { ecosystem: 'npm', name: split.name, version: split.rest };
    versions.set(versionKey(v), v);
  }
  return { versions: [...versions.values()], skipped };
}

function npmSkipReason(rest: string, registry: unknown): SkippedEntry['reason'] | null {
  if (rest.startsWith('workspace:') || rest.startsWith('root:')) return 'workspace';
  if (/^(github:|gitlab:|bitbucket:|git\+|git:)/.test(rest)) return 'git';
  if (rest.startsWith('file:') || rest.startsWith('link:')) return 'path';
  if (/^https?:/.test(rest)) return 'tarball';
  if (!SEMVER.test(rest)) return 'unreadable';
  if (
    typeof registry === 'string' &&
    registry !== '' &&
    !registry.startsWith('https://registry.npmjs.org')
  ) {
    return 'other registry';
  }
  return null;
}

/**
 * The crates.io versions of `Cargo.lock`. A package with no `source` is a workspace or path crate,
 * and one with a `git+` source comes from git; both are skipped.
 */
export function parseCargoLock(text: string): ParsedLock {
  const versions = new Map<string, LockedVersion>();
  const skipped: SkippedEntry[] = [];
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const field = (key: string) => new RegExp(`^${key} = "([^"]*)"`, 'm').exec(block)?.[1];
    const name = field('name');
    const version = field('version');
    const source = field('source');
    if (!name || !version) {
      skipped.push({
        ecosystem: 'crates',
        entry: block.trim().split('\n')[0] ?? '',
        reason: 'unreadable'
      });
      continue;
    }
    const entry = `${name}@${version}`;
    if (!source) skipped.push({ ecosystem: 'crates', entry, reason: 'path' });
    else if (source.startsWith('git+')) skipped.push({ ecosystem: 'crates', entry, reason: 'git' });
    else if (!CRATES_IO.has(source))
      skipped.push({ ecosystem: 'crates', entry, reason: 'other registry' });
    else {
      const v: LockedVersion = { ecosystem: 'crates', name, version };
      versions.set(versionKey(v), v);
    }
  }
  return { versions: [...versions.values()], skipped };
}

/** The versions of `current` that `base` does not hold. A `null` base means every version. */
export function newVersions(
  current: LockedVersion[],
  base: LockedVersion[] | null
): LockedVersion[] {
  if (base === null) return current;
  const seen = new Set(base.map(versionKey));
  return current.filter((v) => !seen.has(versionKey(v)));
}

/** Throws on an entry with no reason or a date that does not parse. */
export function parseAllowList(text: string): AllowEntry[] {
  const raw = JSON.parse(text) as unknown;
  if (!Array.isArray(raw)) throw new Error('The allow-list must be a JSON array.');
  return raw.map((item, index) => {
    const e = item as Partial<AllowEntry>;
    const where = `allow-list entry ${index + 1}`;
    if (typeof e.name !== 'string' || !e.name) throw new Error(`${where}: "name" is required.`);
    if (typeof e.version !== 'string' || !e.version)
      throw new Error(`${where}: "version" is required.`);
    if (typeof e.reason !== 'string' || !e.reason.trim())
      throw new Error(`${where}: "reason" is required.`);
    if (
      typeof e.until !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(e.until) ||
      Number.isNaN(Date.parse(e.until))
    ) {
      throw new Error(`${where}: "until" must be a date, YYYY-MM-DD.`);
    }
    return { name: e.name, version: e.version, reason: e.reason, until: e.until };
  });
}

/** True while `now` is on or before the entry's `until` day, in UTC. */
export function allowActive(entry: AllowEntry, now: Date): boolean {
  return now.getTime() < Date.parse(entry.until) + DAY_MS;
}

function allowed(v: LockedVersion, entries: readonly AllowEntry[], now: Date): AllowEntry | null {
  return (
    entries.find((e) => e.name === v.name && e.version === v.version && allowActive(e, now)) ?? null
  );
}

/** Whole days between the publish time and `now`, rounded down. */
export function ageInDays(published: Date, now: Date): number {
  return Math.floor((now.getTime() - published.getTime()) / DAY_MS);
}

/** True when the version has been public for at least `minDays` full days. */
export function oldEnough(published: Date, now: Date, minDays: number): boolean {
  return now.getTime() - published.getTime() >= minDays * DAY_MS;
}

export type Verdict =
  | { readonly kind: 'ok'; readonly version: LockedVersion; readonly published: Date }
  | { readonly kind: 'allowed'; readonly version: LockedVersion; readonly entry: AllowEntry }
  | { readonly kind: 'too young'; readonly version: LockedVersion; readonly published: Date }
  | { readonly kind: 'unknown'; readonly version: LockedVersion; readonly error: string };

/** The verdict on one version, from its publish date or the error that kept the date away. */
export function judge(
  v: LockedVersion,
  published: Date | { error: string },
  entries: readonly AllowEntry[],
  now: Date,
  minDays: number
): Verdict {
  const entry = allowed(v, entries, now);
  if (entry) return { kind: 'allowed', version: v, entry };
  if (!(published instanceof Date)) return { kind: 'unknown', version: v, error: published.error };
  return oldEnough(published, now, minDays)
    ? { kind: 'ok', version: v, published }
    : { kind: 'too young', version: v, published };
}
