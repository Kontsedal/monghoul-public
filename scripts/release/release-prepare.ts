#!/usr/bin/env bun
/**
 * Release day, step 1 of `RELEASING.md`: check the release log and tree, bump the version, and
 * commit on a new `release/<version>` branch. No tag, no push.
 *
 * ```sh
 * bun run release:prepare 3.0.0              # a final release
 * bun run release:prepare 3.0.0-rc.1         # a release candidate of 3.0.0
 * bun run release:prepare 3.0.0 --dry-run    # the checks only; changes nothing
 * ```
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import { METAINFO_FILES } from '../lib/release/metainfoRelease';
import { baseVersion, isPrerelease, isVersion, notesFile } from '../lib/release/releaseDraft';

const ROOT = join(import.meta.dir, '..', '..');
const VERSION_FILES = [
  'package.json',
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock'
];

function fail(message: string): never {
  console.error(`\n❌ ${message}`);
  process.exit(1);
}

function workingVersion(): string {
  return readFileSync(join(ROOT, 'WORKING_VERSION.txt'), 'utf8').split(/\r?\n/)[0]?.trim() ?? '';
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const version =
    args.find((arg) => !arg.startsWith('--')) ??
    fail('Pass the version: bun run release:prepare 3.0.0');
  const dryRun = args.includes('--dry-run');
  if (!isVersion(version)) fail(`${version} is not x.y.z or x.y.z-<pre>.`);
  const tag = `v${version}`;
  const log = notesFile(version);
  const branch = `release/${version}`;

  console.log(`\n🔎 Checking ${tag}`);
  const inDevelopment = workingVersion();
  if (baseVersion(version) !== inDevelopment) {
    fail(
      `WORKING_VERSION.txt says ${inDevelopment}. Release that version, or rename line 1 and its log first.`
    );
  }
  if (!existsSync(join(ROOT, log))) fail(`${log} does not exist.`);
  const dirty = (
    await $`git status --porcelain --untracked-files=no`.cwd(ROOT).quiet().text()
  ).trim();
  if (dirty) fail(`Commit or stash these first:\n${dirty}`);
  const tagged = await $`git rev-parse -q --verify ${`refs/tags/${tag}`}`
    .cwd(ROOT)
    .quiet()
    .nothrow();
  // `rev-parse -q --verify` exits 1 for a missing ref. Any other failure is not an answer.
  if (tagged.exitCode > 1) fail(`git rev-parse failed for the tag ${tag}.`);
  if (tagged.exitCode === 0)
    fail(`The tag ${tag} exists already. A new build needs a new version.`);
  const branchExists = await $`git rev-parse -q --verify ${`refs/heads/${branch}`}`
    .cwd(ROOT)
    .quiet()
    .nothrow();
  if (branchExists.exitCode > 1) fail(`git rev-parse failed for the branch ${branch}.`);
  if (branchExists.exitCode === 0) fail(`The branch ${branch} exists already.`);
  const lint = await $`bun run scripts/checks/release-log-lint.ts ${baseVersion(version)} --release`
    .cwd(ROOT)
    .nothrow();
  if (lint.exitCode !== 0) fail(`Fix ${log} first: it must read as a finished note.`);
  console.log('  -> version, log, clean tree, no tag');

  if (dryRun) {
    console.log(`\n✅ Ready. Without --dry-run this commits the bump to ${version} on ${branch}.`);
    return;
  }

  console.log(`\n🔢 Bump to ${version} on ${branch}`);
  await $`git switch -c ${branch}`.cwd(ROOT).quiet();
  // A candidate's version is not line 1 of WORKING_VERSION.txt, so the bump needs --force.
  const force = isPrerelease(version) ? ['--force'] : [];
  await $`bun run scripts/release/bump-version.ts ${version} ${force}`.cwd(ROOT).quiet();
  await $`git add ${VERSION_FILES} ${METAINFO_FILES} ${log}`.cwd(ROOT).quiet();
  await $`git commit -q -m ${`chore(release): ${version}`}`.cwd(ROOT);
  console.log(`  -> committed "chore(release): ${version}"`);

  console.log(`\n✅ Next, as RELEASING.md says:
   git push -u origin ${branch}        then open a pull request into main
   after the merge, on main:           git pull && git tag -a ${tag} -m "Monghoul ${version}"
                                       git push origin ${tag}`);
}

if (import.meta.main) await main();
