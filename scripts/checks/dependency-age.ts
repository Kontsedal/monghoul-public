/**
 * Fails when a locked dependency version is younger than the minimum age. The rule and its reason
 * are in `.wiki/decisions/dependency-overrides.md`: a version gets a week for a compromise or a
 * bad release to be noticed before the project takes it.
 *
 *   bun run lint:deps-age                       # the versions that differ from the base ref
 *   bun run lint:deps-age -- --all              # every locked registry version
 *   bun run lint:deps-age -- --base <ref>       # diff against another ref
 *   bun run lint:deps-age -- --min-days 7       # the minimum age, in days (default 7)
 *   bun run lint:deps-age -- --all --record-young <YYYY-MM-DD> --reason <text>
 *
 * It reads `bun.lock` and `src-tauri/Cargo.lock`. The base is the merge base with `origin/main`
 * when that ref exists; with no base, every version is checked. Publish dates come from the npm
 * registry and from crates.io, and are cached in the OS temp folder, because a published date
 * never changes. Workspace, path, git and tarball entries are skipped and counted. A patched
 * package is checked as the registry version it patches.
 *
 * `scripts/checks/dependency-age.allow.json` holds the exceptions: `{ name, version, reason, until }`.
 * An entry stops counting after its `until` day, so an exception expires on its own.
 * `--record-young` writes one entry for each version that is too young now, all with the same
 * `until` and reason. It is for a sweep that takes many new versions at once, so the list is
 * generated from the lockfiles and not typed.
 *
 * Exit codes: 0 every version is old enough or allowed, 1 a version is too young, 2 a date could
 * not be read (the registry did not answer). A version the gate could not check never passes.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type AllowEntry,
  ageInDays,
  judge,
  type LockedVersion,
  newVersions,
  type ParsedLock,
  parseAllowList,
  parseBunLock,
  parseCargoLock,
  type Verdict,
  versionKey
} from '../lib/dependencyAge';

const ROOT = join(import.meta.dir, '..', '..');
const LOCKS = [
  { path: 'bun.lock', parse: parseBunLock },
  { path: 'src-tauri/Cargo.lock', parse: parseCargoLock }
] as const;
const ALLOW_FILE = join(ROOT, 'scripts/checks/dependency-age.allow.json');
const CACHE_FILE = join(tmpdir(), 'monghoul-dependency-age', 'published.json');
const USER_AGENT = 'dependency-age-check/1 (publish-date gate of an open source project)';
const NPM_CONCURRENCY = 6;
/** crates.io asks automated clients for at most one request a second. */
const CRATES_GAP_MS = 1000;
const MAX_ATTEMPTS = 5;
const PROGRESS_EVERY = 100;

interface Options {
  readonly all: boolean;
  readonly base: string | null;
  readonly minDays: number;
  readonly recordUntil: string | null;
  readonly reason: string | null;
}

function parseArgs(argv: string[]): Options {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const minDays = Number(value('--min-days') ?? 7);
  if (!Number.isFinite(minDays) || minDays < 0) {
    throw new Error('--min-days takes a number of days.');
  }
  const recordUntil = value('--record-young') ?? null;
  const reason = value('--reason') ?? null;
  if (recordUntil !== null && !reason) throw new Error('--record-young needs --reason <text>.');
  return {
    all: argv.includes('--all'),
    base: value('--base') ?? null,
    minDays,
    recordUntil,
    reason
  };
}

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024
    });
  } catch {
    return null;
  }
}

/** The ref to diff against, or null to check every version. */
function baseRef(options: Options): string | null {
  if (options.all) return null;
  if (options.base) {
    if (git(['rev-parse', '--verify', `${options.base}^{commit}`]) === null) {
      throw new Error(`The base ref ${options.base} does not exist.`);
    }
    return options.base;
  }
  if (git(['rev-parse', '--verify', 'origin/main^{commit}']) === null) return null;
  return git(['merge-base', 'HEAD', 'origin/main'])?.trim() || null;
}

function lockedAt(
  ref: string | null,
  path: string,
  parse: (text: string) => ParsedLock
): ParsedLock | null {
  if (ref === null) return parse(readFileSync(join(ROOT, path), 'utf8'));
  const text = git(['show', `${ref}:${path}`]);
  return text === null ? null : parse(text);
}

type Cache = Record<string, string>;

function readCache(): Cache {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as Cache;
  } catch {
    return {};
  }
}

function writeCache(cache: Cache): void {
  mkdirSync(dirname(CACHE_FILE), { recursive: true });
  writeFileSync(CACHE_FILE, JSON.stringify(cache));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET with a generic User-Agent. A 429 or a 5xx is retried, and `Retry-After` is honoured. */
async function getJson(url: string): Promise<unknown> {
  let wait = 1000;
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }
    });
    if (response.ok) return response.json();
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= MAX_ATTEMPTS) {
      throw new Error(`${url} answered HTTP ${response.status}`);
    }
    const after = Number(response.headers.get('retry-after'));
    await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : wait);
    wait *= 2;
  }
}

async function npmPublished(v: LockedVersion): Promise<string> {
  const doc = (await getJson(`https://registry.npmjs.org/${v.name.replace('/', '%2F')}`)) as {
    time?: Record<string, string>;
  };
  const time = doc.time?.[v.version];
  if (!time) throw new Error(`the npm registry gives no publish time for ${v.name}@${v.version}`);
  return time;
}

async function cratePublished(v: LockedVersion): Promise<string> {
  const doc = (await getJson(`https://crates.io/api/v1/crates/${v.name}/${v.version}`)) as {
    version?: { created_at?: string };
  };
  const time = doc.version?.created_at;
  if (!time) throw new Error(`crates.io gives no publish time for ${v.name}@${v.version}`);
  return time;
}

type Published = Date | { error: string };

/** Publish dates for the versions, from the cache first. A failure is kept as its message. */
async function publishDates(
  versions: LockedVersion[],
  cache: Cache
): Promise<Map<string, Published>> {
  const out = new Map<string, Published>();
  const missing = versions.filter((v) => {
    const hit = cache[versionKey(v)];
    if (hit) out.set(versionKey(v), new Date(hit));
    return !hit;
  });
  let done = 0;
  const fetchOne = async (v: LockedVersion) => {
    try {
      const time = v.ecosystem === 'npm' ? await npmPublished(v) : await cratePublished(v);
      cache[versionKey(v)] = time;
      out.set(versionKey(v), new Date(time));
    } catch (error) {
      out.set(versionKey(v), { error: error instanceof Error ? error.message : String(error) });
    }
    // A full audit asks crates.io once a second, so it says how far it is and keeps what it has.
    if (++done % PROGRESS_EVERY === 0) {
      console.log(`  ${done} of ${missing.length} versions asked for`);
      writeCache(cache);
    }
  };
  const npmQueue = missing.filter((v) => v.ecosystem === 'npm');
  const crates = missing.filter((v) => v.ecosystem === 'crates');
  const npmWorkers = Array.from({ length: NPM_CONCURRENCY }, async () => {
    for (let v = npmQueue.shift(); v; v = npmQueue.shift()) await fetchOne(v);
  });
  const cratesWorker = (async () => {
    for (const [i, v] of crates.entries()) {
      if (i > 0) await sleep(CRATES_GAP_MS);
      await fetchOne(v);
    }
  })();
  await Promise.all([...npmWorkers, cratesWorker]);
  return out;
}

function line(verdict: Verdict, now: Date): string {
  const v = verdict.version;
  const id = `${v.ecosystem === 'npm' ? 'npm' : 'crate'} ${v.name}@${v.version}`;
  if (verdict.kind === 'too young' || verdict.kind === 'ok') {
    const day = verdict.published.toISOString().slice(0, 10);
    const age = ageInDays(verdict.published, now);
    return `  ${id}: published ${day}, ${age} ${age === 1 ? 'day' : 'days'} ago`;
  }
  if (verdict.kind === 'allowed') {
    return `  ${id}: allowed until ${verdict.entry.until} (${verdict.entry.reason})`;
  }
  return `  ${id}: could not check, ${verdict.error}`;
}

/** Adds one entry per too-young version to the allow-list, and keeps the entries already there. */
function recordYoung(young: Verdict[], current: AllowEntry[], until: string, reason: string): void {
  const added = young.map((v) => ({
    name: v.version.name,
    version: v.version.version,
    reason,
    until
  }));
  writeFileSync(ALLOW_FILE, `${JSON.stringify([...current, ...added], null, 2)}\n`);
  console.log(
    `\nRecorded ${added.length} versions in scripts/checks/dependency-age.allow.json, until ${until}.`
  );
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const now = new Date();
  const base = baseRef(options);
  const allow = existsSync(ALLOW_FILE) ? parseAllowList(readFileSync(ALLOW_FILE, 'utf8')) : [];
  const toCheck: LockedVersion[] = [];
  let skipped = 0;
  for (const lock of LOCKS) {
    const current = lockedAt(null, lock.path, lock.parse);
    if (!current) throw new Error(`${lock.path} is missing.`);
    skipped += current.skipped.length;
    const before = base === null ? null : lockedAt(base, lock.path, lock.parse);
    toCheck.push(...newVersions(current.versions, before ? before.versions : null));
  }
  const scope =
    base === null ? 'every locked version' : `the versions that differ from ${base.slice(0, 12)}`;
  console.log(
    `Checking ${toCheck.length} versions (${scope}), minimum age ${options.minDays} days.`
  );
  console.log(`Skipped ${skipped} workspace, path, git and tarball entries.`);

  const cache = readCache();
  const dates = await publishDates(toCheck, cache);
  writeCache(cache);
  const verdicts = toCheck.map((v) =>
    judge(v, dates.get(versionKey(v)) ?? { error: 'no answer' }, allow, now, options.minDays)
  );
  const young = verdicts.filter((v) => v.kind === 'too young');
  const unknown = verdicts.filter((v) => v.kind === 'unknown');
  const allowedNow = verdicts.filter((v) => v.kind === 'allowed');
  if (allowedNow.length > 0) {
    console.log(`\nAllowed by scripts/checks/dependency-age.allow.json (${allowedNow.length}):`);
    for (const v of allowedNow) console.log(line(v, now));
  }
  if (options.recordUntil !== null && options.reason !== null && young.length > 0) {
    recordYoung(young, allow, options.recordUntil, options.reason);
    return unknown.length > 0 ? 2 : 0;
  }
  if (young.length > 0) {
    console.error(
      `\n❌ Too young: ${young.length} versions were published less than ${options.minDays} days ago.`
    );
    for (const v of young) console.error(line(v, now));
    console.error(
      'Take an older version, or add a reasoned, dated entry to scripts/checks/dependency-age.allow.json.'
    );
  }
  if (unknown.length > 0) {
    console.error(`\n❌ Could not check ${unknown.length} versions: no publish date came back.`);
    for (const v of unknown) console.error(line(v, now));
    console.error('This is not a pass. Check the network and run the gate again.');
  }
  if (young.length > 0) return 1;
  if (unknown.length > 0) return 2;
  console.log(`\n✅ Every checked version is at least ${options.minDays} days old, or allowed.`);
  return 0;
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    });
}
