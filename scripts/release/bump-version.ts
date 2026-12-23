/**
 * Bump the app version across all manifest files.
 *
 * Usage:
 *   bun run scripts/release/bump-version.ts <version>
 *   bun run scripts/release/bump-version.ts 1.2.0
 *   bun run scripts/release/bump-version.ts 1.2.0 --force   # bump a version WORKING_VERSION.txt does not name
 *
 * Before writing anything it checks the version against `WORKING_VERSION.txt` — the file that
 * says which release log has been collecting this cycle's notes. A mismatch almost always means
 * that file was not advanced after the previous release, in which case the notes for the version
 * you are about to ship went into the *previous* version's log. See
 * `.wiki/guides/release-log-style.md`.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { METAINFO_FILES, withRelease } from '../lib/release/metainfoRelease';

const VERSION_FILES = [
  { path: 'package.json', type: 'json' as const, key: 'version' },
  { path: 'src-tauri/tauri.conf.json', type: 'json' as const, key: 'version' },
  { path: 'src-tauri/Cargo.toml', type: 'toml' as const, key: 'version' },
  /**
   * The lockfile carries the `monghoul` package's own version, so it drifts from `Cargo.toml`
   * unless something rewrites it. `cargo build` would, but the bump has no reason to compile Rust,
   * so this edits the one entry, by name.
   */
  { path: 'src-tauri/Cargo.lock', type: 'lock' as const, key: 'monghoul' }
];

/** The version currently in development — line 1 of `WORKING_VERSION.txt`, or null if absent. */
function workingVersion(): string | null {
  const path = resolve('WORKING_VERSION.txt');
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf-8').split('\n')[0]?.trim() || null;
}

/**
 * Rewrite ONE key's string value in place, without reserializing the file.
 *
 * A `JSON.parse` and `JSON.stringify(json, null, 2)` round trip is wrong here, because
 * `JSON.stringify` has one array style and Biome has another: it expands
 * `"externalBin": ["binaries/server"]` onto three lines. A round trip would rewrite four lines of
 * `tauri.conf.json` that have nothing to do with the version, and `bunx biome format .`, a CI
 * step, would then fail on the release commit.
 *
 * The value is still parsed first, to find the old string and to reject a file that is not JSON.
 * The replacement is anchored on the key AND its current value, and it insists on exactly one
 * match rather than taking the first: a dependency pinned to the same version as the app would
 * otherwise be a silent wrong edit.
 */
function updateJson(filePath: string, key: string, version: string) {
  const content = readFileSync(filePath, 'utf-8');
  const current = JSON.parse(content)[key];
  if (typeof current !== 'string') {
    console.error(`No string \`${key}\` in ${filePath} — left unchanged.`);
    process.exit(1);
  }
  if (current === version) return;

  const needle = `"${key}": "${current}"`;
  const matches = content.split(needle).length - 1;
  if (matches !== 1) {
    console.error(
      `Found ${matches} occurrences of \`${needle}\` in ${filePath}, expected exactly 1 — ` +
        'left unchanged. Edit it by hand and say why here.'
    );
    process.exit(1);
  }
  writeFileSync(filePath, content.replace(needle, `"${key}": "${version}"`));
}

function updateToml(filePath: string, _key: string, version: string) {
  let content = readFileSync(filePath, 'utf-8');
  content = content.replace(/^(version\s*=\s*")[^"]*(")/m, `$1${version}$2`);
  writeFileSync(filePath, content);
}

/**
 * Rewrite ONE package's version in a Cargo lockfile, found by its `name = "…"` line. A blind
 * first-match replace like `updateToml`'s would hit whichever dependency sorts first.
 */
function updateLock(filePath: string, packageName: string, version: string) {
  const content = readFileSync(filePath, 'utf-8');
  const pattern = new RegExp(`(name = "${packageName}"\\nversion = ")[^"]*(")`);
  if (!pattern.test(content)) {
    console.error(`No \`${packageName}\` package entry in ${filePath} — left unchanged.`);
    process.exit(1);
  }
  writeFileSync(filePath, content.replace(pattern, `$1${version}$2`));
}

function main() {
  const version = process.argv[2];
  if (!version) {
    console.error('Usage: bun run scripts/release/bump-version.ts <version>');
    console.error('Example: bun run scripts/release/bump-version.ts 1.2.0');
    process.exit(1);
  }

  // Basic semver validation
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
    console.error(`Invalid version format: "${version}". Expected semver (e.g. 1.2.0)`);
    process.exit(1);
  }

  const working = workingVersion();
  const force = process.argv.includes('--force');
  if (working && working !== version && !force) {
    console.error(`WORKING_VERSION.txt says ${working}, but you are bumping to ${version}.`);
    console.error(
      `\nThat file names the release log this cycle's notes have been going into` +
        ` (release-logs/${working}.md), so a mismatch usually means it was not advanced after the` +
        ` last release — and ${version}'s notes are in the wrong file.`
    );
    console.error(`\nFix WORKING_VERSION.txt (and the log), or re-run with --force.`);
    process.exit(1);
  }
  if (!working) {
    console.warn(`No WORKING_VERSION.txt — create it with ${version} on line 1.\n`);
  }

  const logPath = `release-logs/${version}.md`;
  if (!existsSync(resolve(logPath))) {
    console.warn(
      `No ${logPath}. The log is written as work lands, not now — if this release has any` +
        ` user-visible change, it should already exist.\n`
    );
  }

  for (const file of VERSION_FILES) {
    const fullPath = resolve(file.path);
    if (file.type === 'json') {
      updateJson(fullPath, file.key, version);
    } else if (file.type === 'lock') {
      updateLock(fullPath, file.key, version);
    } else {
      updateToml(fullPath, file.key, version);
    }
    console.log(`  Updated ${file.path} → ${version}`);
  }

  // A final release gets a `<release>` entry dated today, the day of `release:prepare`.
  const today = new Date().toISOString().slice(0, 10);
  for (const file of METAINFO_FILES) {
    const fullPath = resolve(file);
    const before = readFileSync(fullPath, 'utf-8');
    const after = withRelease(before, version, today);
    if (after !== before) {
      writeFileSync(fullPath, after);
      console.log(`  Added release ${version} to ${file}`);
    }
  }

  console.log(`\nVersion bumped to ${version}`);
  console.log(
    `\nA release bumps through \`bun run release:prepare ${version}\`. See RELEASING.md.`
  );
}

main();
