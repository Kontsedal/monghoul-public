#!/usr/bin/env bun

/**
 * Tells a real failure from a failure under load. It runs the integration suite, or reads the
 * output of a run you saved, then reruns each file that had a failed test alone, once. A file that
 * fails again is "failed twice": treat it as real. A file that passes alone is "passed alone":
 * a flake under load, still worth a look when it repeats.
 *
 * Usage:
 *   bun run test:integration:rerun-failed                    # run the suite, then rerun
 *   bun run test:integration:rerun-failed -- --from run.log  # rerun the failures in a saved run
 *
 * Exits 1 when a file failed twice, and 0 otherwise.
 */

import { readFileSync } from 'node:fs';
import { type FailedFile, failedFiles, summaryOf } from '../lib/failedTests';

const SUITE = ['test', '.integration.test', '--timeout', '60000'];
/** One file alone gets this long before it counts as failed. */
const FILE_BOUND_MS = 10 * 60_000;

async function bunTest(args: string[], echo: boolean, boundMs: number): Promise<string> {
  const child = Bun.spawn(['bun', ...args], {
    env: { ...process.env, LOG_LEVEL: 'silent' },
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const timer = setTimeout(() => child.kill(), boundMs);
  const decoder = new TextDecoder();
  let output = '';
  const read = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      output += text;
      if (echo) process.stdout.write(text);
    }
  };
  await Promise.all([read(child.stdout), read(child.stderr), child.exited]);
  clearTimeout(timer);
  return output;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const from = args.indexOf('--from');
  const output =
    from >= 0 && args[from + 1]
      ? readFileSync(args[from + 1] as string, 'utf8')
      : await bunTest(SUITE, true, 120 * 60_000);

  const failed = failedFiles(output);
  if (failed.length === 0) {
    console.log('\nNo failed test to rerun.');
    return 0;
  }
  console.log(`\nRerunning ${failed.length} file(s) alone, once each.`);
  const twice: { first: FailedFile; again: FailedFile[] }[] = [];
  const alone: FailedFile[] = [];
  for (const first of failed) {
    const again = await bunTest(['test', first.file, '--timeout', '60000'], false, FILE_BOUND_MS);
    const summary = summaryOf(again);
    if (summary !== undefined && summary.fail === 0) alone.push(first);
    else twice.push({ first, again: failedFiles(again) });
  }

  console.log(`\nFailed twice (${twice.length}): real until proven otherwise`);
  for (const { first, again } of twice) {
    console.log(`  ${first.file}`);
    const names = again.flatMap((file) => file.tests);
    for (const name of names.length > 0 ? names : ['(the file did not finish)']) {
      console.log(`    ${name}`);
    }
  }
  console.log(`\nPassed alone (${alone.length}): failed under load only`);
  for (const file of alone) {
    console.log(`  ${file.file}`);
    for (const name of file.tests) console.log(`    ${name}`);
  }
  return twice.length > 0 ? 1 : 0;
}

process.exit(await main());
