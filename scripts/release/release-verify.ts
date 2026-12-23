#!/usr/bin/env bun
/**
 * The release checks; each prints its problems and exits 1 on any.
 *
 * ```sh
 * bun run release:verify -- tag v3.0.0                     # may this tag be built?
 * bun run release:verify -- files v3.0.0 --dir dist/release  # is this folder a complete release?
 * bun run release:verify -- draft v3.0.0                   # is the draft in GitHub complete?
 * bun run release:verify -- updater v3.0.0                 # does the updater URL serve it?
 * ```
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { $ } from 'bun';
import { blake2bFile } from '../lib/release/minisign';
import {
  baseVersion,
  isPrerelease,
  type Lookup,
  notesFile,
  publishFlags,
  RELEASE_REPO,
  type Release,
  sameText,
  tagProblems,
  UPDATER_URL,
  versionOfTag
} from '../lib/release/releaseDraft';
import {
  hashFile,
  isTextAsset,
  readReleaseFolder,
  updaterAssets,
  updaterPublicKey
} from '../lib/release/releaseFolder';
import { allReleases, latestRelease } from '../lib/release/releaseGh';
import { type ReleaseContents, verifyRelease } from '../lib/release/releaseVerify';

const ROOT = join(import.meta.dir, '..', '..');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function fail(title: string, problems: string[]): never {
  console.error(`❌ ${title}\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

function report(title: string, problems: string[]): void {
  if (problems.length > 0) fail(title, problems);
  console.log(`✅ ${title}`);
}

function fileVersions(): Record<string, string> {
  const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8')).version;
  const cargo = readFileSync(join(ROOT, 'src-tauri/Cargo.toml'), 'utf8');
  return {
    'package.json': json('package.json'),
    'src-tauri/tauri.conf.json': json('src-tauri/tauri.conf.json'),
    'src-tauri/Cargo.toml': /^version\s*=\s*"([^"]*)"/m.exec(cargo)?.[1] ?? '(none)'
  };
}

async function checkTag(tag: string, repo: string): Promise<void> {
  const version = versionOfTag(tag);
  const problems: string[] = [];
  const ref = process.env['GITHUB_REF'];
  if (ref && ref !== `refs/tags/${tag}`) {
    problems.push(
      `This run is for ${ref}. Run the workflow on the tag: gh workflow run release.yml --ref ${tag}`
    );
  }
  if (version === null) fail(`tag ${tag}`, [...problems, `${tag} is not a release tag.`]);
  // Exit 1 means "not an ancestor". Any other code is a git error, not an answer.
  const ancestor =
    await $`git merge-base --is-ancestor ${`${tag}^{commit}`} ${arg('--main') ?? 'origin/main'}`
      .cwd(ROOT)
      .nothrow()
      .quiet();
  if (ancestor.exitCode > 1) {
    fail(`tag ${tag}`, [`git merge-base failed: ${ancestor.stderr.toString().trim()}`]);
  }
  const releases = await allReleases(repo);
  const existing =
    releases.find((r) => r.tag_name === tag && !r.draft) ??
    releases.find((r) => r.tag_name === tag);
  problems.push(
    ...tagProblems({
      tag,
      versions: fileVersions(),
      onMain: ancestor.exitCode === 0,
      existing: existing ? { draft: existing.draft } : null,
      releases,
      latest: await latestRelease(repo)
    })
  );
  const notes = notesFile(version);
  if (!existsSync(join(ROOT, notes))) {
    problems.push(`${notes} does not exist.`);
  } else {
    const lint =
      await $`bun run scripts/checks/release-log-lint.ts ${baseVersion(version)} --release`
        .cwd(ROOT)
        .nothrow();
    if (lint.exitCode !== 0)
      problems.push(`${notes} does not pass the release-log lint as a finished note.`);
  }
  report(`tag ${tag}`, problems);

  const outputs = {
    tag,
    version,
    prerelease: String(isPrerelease(version)),
    notes,
    'publish-flags': publishFlags(version).join(' ')
  };
  for (const [key, value] of Object.entries(outputs)) console.log(`  ${key}=${value}`);
  const outputFile = process.env['GITHUB_OUTPUT'];
  if (outputFile) {
    appendFileSync(
      outputFile,
      Object.entries(outputs)
        .map(([k, v]) => `${k}=${v}\n`)
        .join('')
    );
  }
}

async function checkFiles(tag: string, version: string): Promise<void> {
  const dirArg = arg('--dir') ?? fail('files', ['Pass the release folder with --dir.']);
  const dir = isAbsolute(dirArg) ? dirArg : join(ROOT, dirArg);
  if (!existsSync(dir)) fail('files', [`${dir} does not exist.`]);
  const marked = process.argv.includes('--prerelease')
    ? true
    : process.argv.includes('--final')
      ? false
      : isPrerelease(version);
  const release = await readReleaseFolder(dir, version, marked);
  report(`folder ${dir} as ${tag} (${release.names.length} files)`, verifyRelease(release));
}

/**
 * Big assets by GitHub's SHA-256; updater assets downloaded, since their signatures sign the file.
 */
async function checkDraft(tag: string, version: string, repo: string): Promise<void> {
  const matching = (await allReleases(repo)).filter((r) => r.tag_name === tag);
  if (matching.length !== 1 || !matching[0]?.draft) {
    const found = matching
      .map((r) => `${r.draft ? 'draft' : 'published'} ${r.html_url}`)
      .join(', ');
    fail(`draft for ${tag}`, [`Wanted one draft for ${tag}, found: ${found || 'none'}.`]);
  }
  const release = matching[0] as Release;
  const temp = mkdtempSync(join(tmpdir(), 'monghoul-draft-'));
  const download = (id: number) => `repos/${repo}/releases/assets/${id}`;
  const accept = 'Accept: application/octet-stream';
  try {
    const contents: ReleaseContents = {
      version,
      markedPrerelease: release.prerelease,
      names: release.assets.map((a) => a.name).sort(),
      texts: {},
      hashes: {},
      updater: { publicKey: updaterPublicKey(), blake2b: {} },
      repo
    };
    const signed = updaterAssets(version);
    for (const asset of release.assets) {
      if (isTextAsset(asset.name)) {
        contents.texts[asset.name] = await $`gh api -H ${accept} ${download(asset.id)}`
          .quiet()
          .text();
      }
      const digest = asset.digest?.startsWith('sha256:')
        ? asset.digest.slice('sha256:'.length)
        : null;
      if (digest) contents.hashes[asset.name] = digest;
      if (digest && !signed.has(asset.name)) continue;
      const file = join(temp, asset.name);
      await $`gh api -H ${accept} ${download(asset.id)} > ${file}`.quiet();
      if (!digest) contents.hashes[asset.name] = await hashFile(file);
      if (signed.has(asset.name)) {
        contents.updater.blake2b[asset.name] = (await blake2bFile(file)).toString('hex');
      }
    }
    const problems = verifyRelease(contents);
    const notes = readFileSync(join(ROOT, notesFile(version)), 'utf8');
    if (!sameText(release.body ?? '', notes)) {
      problems.push(`The draft's notes are not ${notesFile(version)}.`);
    }
    report(`draft ${release.html_url} as ${tag}`, problems);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * What the updater URL serves now. A 404 means no final release exists, which is an answer. Any
 * other failure is not one: a check that needs the answer must not read it as "nothing served".
 */
async function servedVersion(): Promise<Lookup<string>> {
  try {
    const response = await fetch(UPDATER_URL, { cache: 'no-store', redirect: 'follow' });
    if (response.status === 404) return { kind: 'absent' };
    if (!response.ok) return { kind: 'failed', reason: `HTTP ${response.status}` };
    const served = (await response.json()) as { version?: unknown };
    return typeof served.version === 'string'
      ? { kind: 'found', value: served.version }
      : { kind: 'failed', reason: 'the manifest has no version' };
  } catch (error) {
    return { kind: 'failed', reason: (error as Error).message };
  }
}

const describe = (served: Lookup<string>) =>
  served.kind === 'found' ? served.value : served.kind === 'absent' ? 'nothing' : served.reason;

/** A final release must be served by the updater URL; a pre-release must not. */
async function checkUpdater(tag: string, version: string): Promise<void> {
  const minutes = Number(arg('--minutes') ?? (isPrerelease(version) ? '1' : '10'));
  const deadline = Date.now() + minutes * 60_000;
  if (isPrerelease(version)) {
    await Bun.sleep(minutes * 60_000);
    let served = await servedVersion();
    for (let retry = 0; served.kind === 'failed' && retry < 3; retry++) {
      console.log(`  the updater URL did not answer (${served.reason}); retrying`);
      await Bun.sleep(20_000);
      served = await servedVersion();
    }
    console.log(`  the updater URL serves ${describe(served)}`);
    const problems =
      served.kind === 'failed'
        ? [`${UPDATER_URL} did not answer, so the check cannot pass: ${served.reason}`]
        : served.kind === 'found' && served.value === tag
          ? [`${UPDATER_URL} serves the pre-release ${tag}.`]
          : [];
    report(`updater URL after the pre-release ${tag}`, problems);
    return;
  }
  let served = await servedVersion();
  while (!(served.kind === 'found' && served.value === tag) && Date.now() < deadline) {
    console.log(`  the updater URL serves ${describe(served)}; waiting for ${tag}`);
    await Bun.sleep(20_000);
    served = await servedVersion();
  }
  const problems =
    served.kind === 'found' && served.value === tag
      ? []
      : [`${UPDATER_URL} serves ${describe(served)}, not ${tag}, after ${minutes} minutes.`];
  report(`updater URL after ${tag}`, problems);
}

async function main(): Promise<void> {
  const [command, tag = ''] = process.argv.slice(2);
  const repo = arg('--repo') ?? RELEASE_REPO;
  if (command === 'tag') return checkTag(tag, repo);
  const version =
    versionOfTag(tag) ?? fail('arguments', [`Pass a release tag such as v3.0.0, not "${tag}".`]);
  if (command === 'files') return checkFiles(tag, version);
  if (command === 'draft') return checkDraft(tag, version, repo);
  if (command === 'updater') return checkUpdater(tag, version);
  fail('arguments', ['Use one of: tag, files, draft, updater.']);
}

if (import.meta.main) await main();
