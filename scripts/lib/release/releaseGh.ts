/**
 * The GitHub reads the release scripts decide on. Each one tells a 404 ("there is none") from a
 * failure, retries a failure, and throws when a read that a decision needs still fails. It imports
 * only Bun and repository files, because the release jobs that hold a write token run it with no
 * `node_modules`.
 */
import { $ } from 'bun';
import { type GhOutput, type Lookup, lookupOf, type Release } from './releaseDraft';

/** Attempts of one read, and the wait before each retry. `RELEASE_GH_RETRY_MS` shortens it in a test. */
const ATTEMPTS = 3;
const RETRY_MS = Number(process.env['RELEASE_GH_RETRY_MS'] ?? 3000);

/** One `gh api` read, retried while it fails with anything but a 404. */
export async function ghRead(args: string[]): Promise<Lookup<string>> {
  let lookup: Lookup<string> = { kind: 'failed', reason: 'not run' };
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const result = await $`gh api ${args}`.nothrow().quiet();
    const output: GhOutput = {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString()
    };
    lookup = lookupOf(output);
    if (lookup.kind !== 'failed') return lookup;
    if (attempt < ATTEMPTS) {
      console.error(`  gh api ${args.join(' ')} failed (${lookup.reason}); retrying`);
      await Bun.sleep(RETRY_MS * attempt);
    }
  }
  return lookup;
}

/** Every release of `repo`, drafts included, over all pages. Throws when the list cannot be read. */
export async function allReleases(repo: string): Promise<Release[]> {
  const path = `repos/${repo}/releases?per_page=100`;
  const lookup = await ghRead(['--paginate', '--slurp', path]);
  if (lookup.kind !== 'found') {
    const why = lookup.kind === 'failed' ? lookup.reason : 'GitHub answered 404';
    throw new Error(`Could not list the releases of ${repo}: ${why}. Nothing was changed.`);
  }
  return (JSON.parse(lookup.value) as Release[][]).flat();
}

/** The tag of the release GitHub marks latest: absent before the first final release. */
export async function latestRelease(repo: string): Promise<Lookup<string>> {
  const lookup = await ghRead([`repos/${repo}/releases/latest`]);
  if (lookup.kind !== 'found') return lookup;
  const tag = (JSON.parse(lookup.value) as { tag_name?: unknown }).tag_name;
  return typeof tag === 'string' && tag !== ''
    ? { kind: 'found', value: tag }
    : { kind: 'failed', reason: 'the latest release has no tag_name' };
}
