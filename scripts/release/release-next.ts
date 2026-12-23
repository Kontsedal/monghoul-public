#!/usr/bin/env bun
/**
 * Open the next version after a final release: bump `WORKING_VERSION.txt` and start its log.
 * The number is a guess, decided again by the cycle's first `## New` bullet. One commit, no push.
 *
 * ```sh
 * bun run release:next               # the next patch: 3.0.0 → 3.0.1
 * bun run release:next -- --next 3.1.0
 * ```
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import {
  isPrerelease,
  isVersion,
  nextPatch,
  withWorkingVersion
} from '../lib/release/releaseDraft';

const ROOT = join(import.meta.dir, '..', '..');

function fail(message: string): never {
  console.error(`\n❌ ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const workingFile = join(ROOT, 'WORKING_VERSION.txt');
  const text = readFileSync(workingFile, 'utf8');
  const current = text.split(/\r?\n/)[0]?.trim() ?? '';
  const i = process.argv.indexOf('--next');
  const next = i === -1 ? nextPatch(current) : (process.argv[i + 1] ?? '');
  if (!isVersion(next) || isPrerelease(next)) fail(`${next} is not a final x.y.z version.`);

  writeFileSync(workingFile, withWorkingVersion(text, next));
  const log = `release-logs/${next}.md`;
  if (!existsSync(join(ROOT, log))) writeFileSync(join(ROOT, log), `Monghoul ${next}\n`);
  await $`git add WORKING_VERSION.txt ${log}`.cwd(ROOT).quiet();
  await $`git commit -q -m ${`chore: open ${next}`}`.cwd(ROOT);
  console.log(
    `✅ Opened ${next}: WORKING_VERSION.txt and ${log}, committed. Push it in a pull request.`
  );
}

if (import.meta.main) await main();
