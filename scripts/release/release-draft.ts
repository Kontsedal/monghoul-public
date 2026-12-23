#!/usr/bin/env bun
/**
 * Create the GitHub draft (after checking the folder and deleting leftover drafts), or publish it.
 *
 * ```sh
 * bun run release:draft -- create v3.0.0 --dir dist/release   # one complete draft
 * bun run release:draft -- publish v3.0.0                     # the draft goes public
 * ```
 */
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { $ } from 'bun';
import {
  assertDeletableDraft,
  isPrerelease,
  notesFile,
  orderProblems,
  publishFlags,
  RELEASE_REPO,
  type Release,
  staleDrafts,
  versionOfTag
} from '../lib/release/releaseDraft';
import { readReleaseFolder } from '../lib/release/releaseFolder';
import { allReleases, latestRelease } from '../lib/release/releaseGh';
import { verifyRelease } from '../lib/release/releaseVerify';

const ROOT = join(import.meta.dir, '..', '..');

function fail(message: string): never {
  console.error(`\n❌ ${message}`);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function releasesFor(repo: string, tag: string): Promise<Release[]> {
  return (await allReleases(repo)).filter((r) => r.tag_name === tag);
}

async function readRelease(repo: string, id: number): Promise<Release> {
  return JSON.parse(await $`gh api ${`repos/${repo}/releases/${id}`}`.quiet().text());
}

async function create(tag: string, version: string, repo: string): Promise<void> {
  const dirArg = arg('--dir') ?? fail('Pass the release folder with --dir.');
  const dir = isAbsolute(dirArg) ? dirArg : join(ROOT, dirArg);
  const notes = join(ROOT, notesFile(version));
  if (!existsSync(notes)) fail(`${notesFile(version)} does not exist.`);

  const release = await readReleaseFolder(dir, version, isPrerelease(version));
  const problems = verifyRelease(release);
  if (problems.length > 0)
    fail(`The folder is not a complete release:\n  ${problems.join('\n  ')}`);

  const { drafts, problems: published } = staleDrafts(await releasesFor(repo, tag), tag);
  if (published.length > 0) fail(published.join('\n'));
  for (const draft of drafts) {
    // Read again just before the delete, so a draft published since the list is never deleted.
    assertDeletableDraft(await readRelease(repo, draft.id), tag);
    await $`gh api -X DELETE ${`repos/${repo}/releases/${draft.id}`}`.quiet();
    console.log(`🗑️  Deleted the stale draft ${draft.html_url}`);
  }

  const files = release.names.map((name) => join(dir, name));
  const flags = [
    '--draft',
    '--verify-tag',
    '--latest=false',
    ...(isPrerelease(version) ? ['--prerelease'] : [])
  ];
  console.log(`\n📦 Creating the draft ${tag} in ${repo} with ${files.length} files`);
  await $`gh release create ${tag} --repo ${repo} --title ${`Monghoul ${tag}`} --notes-file ${notes} ${flags} ${files}`.cwd(
    ROOT
  );
  console.log(`\n✅ Draft ${tag} created. Check it with: bun run release:verify -- draft ${tag}`);
}

async function publish(tag: string, version: string, repo: string): Promise<void> {
  const releases = await allReleases(repo);
  const matching = releases.filter((r) => r.tag_name === tag);
  if (matching.length !== 1 || !matching[0]?.draft) {
    fail(
      `Wanted one draft for ${tag}, found ${matching.length} release(s). Nothing was published.`
    );
  }
  // Checked again here, right before the flip: another tag may have been published since
  // verify-tag, and the updater must never move to an older version.
  const order = orderProblems({ tag, releases, latest: await latestRelease(repo) });
  if (order.length > 0) fail(`${order.join('\n')}\nNothing was published.`);
  const flags = publishFlags(version);
  console.log(`\n🚀 gh release edit ${tag} ${flags.join(' ')}`);
  await $`gh release edit ${tag} --repo ${repo} ${flags}`.cwd(ROOT);
  const after = await readRelease(repo, (matching[0] as Release).id);
  if (after.draft) fail(`${tag} is still a draft: ${after.html_url}`);
  if (after.prerelease !== isPrerelease(version)) fail(`${tag} has the wrong pre-release mark.`);
  const latest = await latestRelease(repo);
  const latestTag = latest.kind === 'found' ? latest.value : null;
  if (latest.kind === 'failed') fail(`${tag} is published, but the latest mark could not be read.`);
  if (isPrerelease(version) && latestTag === tag)
    fail(`${tag} is a pre-release and marked latest.`);
  if (!isPrerelease(version) && latestTag !== tag) {
    fail(`${tag} is published, but GitHub marks ${latestTag ?? 'no release'} latest.`);
  }
  console.log(`✅ Published ${after.html_url}`);
}

async function main(): Promise<void> {
  const [command, tag = ''] = process.argv.slice(2);
  const version = versionOfTag(tag) ?? fail(`Pass a release tag such as v3.0.0, not "${tag}".`);
  const repo = arg('--repo') ?? RELEASE_REPO;
  if (command === 'create') return create(tag, version, repo);
  if (command === 'publish') return publish(tag, version, repo);
  fail('Use: release:draft -- create <tag> --dir <folder>, or release:draft -- publish <tag>.');
}

if (import.meta.main) await main();
