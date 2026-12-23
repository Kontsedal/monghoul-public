/**
 * Checks the server coverage floors per suite and area, and lists the changed source files that
 * need direct evidence.
 *
 * Usage:
 *
 * ```sh
 * bun run coverage:server                       # run both suites with lcov, check the floors
 * bun run coverage:server -- --base <revision>  # also list the changed files that need evidence
 * bun run coverage:server -- --unit u.info --integration i.info [--base <revision>]
 * ```
 *
 * Without `--unit` and `--integration` the script runs `bun test .unit.test` and
 * `bun test .integration.test` with `--coverage-reporter=lcov`, one after the other and never with
 * `--parallel`, because a parallel run loses the per-file attribution. The integration suite needs
 * the Docker test services (`bun run test:docker:up`) and the engine fixtures. Each report stays in
 * `coverage/server/<suite>/lcov.info`, which git ignores, so a person can read its lines after a run.
 *
 * Every source file under `src/sidecar` and `src/shared` counts (`scripts/lib/serverCoverage.ts`).
 * `--root <dir>` reads the source files of another checkout; the default is this repository.
 *
 * The changed lines are what `git diff <base>` adds or changes under `src/sidecar` and `src/shared` in
 * the working tree, plus every line of a new file that git does not track yet. A watched file lists
 * each uncovered changed line; any other changed file is listed when no test loaded it.
 *
 * Exit code 1 when a suite fails or a floor does not hold, 2 for a wrong argument. The changed-file
 * list is reported, not failed: a reviewer reads it.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  COLUMNS,
  type Column,
  changedLinesSince,
  checkFloors,
  countsOf,
  type LcovReport,
  mergeReports,
  parseLcov,
  percent,
  type Suite,
  sourceFiles,
  uncoveredChangedLines
} from '../lib/serverCoverage';

const REPOSITORY = resolve(import.meta.dir, '..', '..');

class UsageError extends Error {}

const VALUE_OPTIONS = ['--base', '--root', '--unit', '--integration'];

/** Stops on an option the script does not know, so a typo cannot skip a check in silence. */
function checkArguments(): void {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (VALUE_OPTIONS.includes(arg)) i++;
    else throw new UsageError(`unknown argument ${arg}`);
  }
}

/** The value after `name`, or undefined when the flag is absent. A flag with no value is an error. */
function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith('--')) throw new UsageError(`${name} needs a value`);
  return value;
}

function runSuite(suite: Suite): string {
  const coverageDir = join(REPOSITORY, 'coverage', 'server', suite);
  rmSync(coverageDir, { recursive: true, force: true });
  console.log(`\n== bun test .${suite}.test (coverage) ==`);
  const run = Bun.spawnSync(
    [
      'bun',
      'test',
      `.${suite}.test`,
      '--timeout',
      '60000',
      '--coverage',
      '--coverage-reporter=lcov',
      '--coverage-dir',
      coverageDir
    ],
    {
      cwd: REPOSITORY,
      env: { ...process.env, LOG_LEVEL: 'silent' },
      stdout: 'inherit',
      stderr: 'inherit'
    }
  );
  if (run.exitCode !== 0) {
    throw new Error(
      `the ${suite} suite failed (exit ${run.exitCode}); the floors are not checked.`
    );
  }
  return join(coverageDir, 'lcov.info');
}

function readReport(path: string): LcovReport {
  if (!existsSync(path)) throw new Error(`no lcov file at ${path}`);
  return parseLcov(readFileSync(path, 'utf8'));
}

/** The check itself. Returns the exit code. */
function main(): number {
  // Every option is read before a suite runs, so a wrong argument stops the run at once.
  checkArguments();
  const base = option('--base');
  const root = resolve(option('--root') ?? REPOSITORY);
  const unitPath = option('--unit');
  const integrationPath = option('--integration');
  const unit = readReport(unitPath ?? runSuite('unit'));
  const integration = readReport(integrationPath ?? runSuite('integration'));
  const reports: Record<Column, LcovReport> = {
    unit,
    integration,
    both: mergeReports(unit, integration)
  };
  const readSource = (path: string) => readFileSync(join(root, path), 'utf8');
  const counts = countsOf(sourceFiles(root), [unit, integration], readSource);

  let failed = false;
  console.log(`\nFloors over all ${counts.size} server source files; lines / functions:`);
  for (const column of COLUMNS) {
    for (const row of checkFloors(column, reports[column], counts)) {
      const lines = String(percent(row.linesHit, row.linesFound));
      const functions = String(percent(row.functionsHit, row.functionsFound));
      const status = row.failures.length === 0 ? 'ok' : `BELOW: ${row.failures.join('; ')}`;
      console.log(
        `  ${column.padEnd(11)} ${row.prefix.padEnd(33)} ${lines.padStart(6)}% / ${functions.padStart(6)}%` +
          `   floor ${row.lines} / ${row.functions}   ${status}`
      );
      if (row.failures.length > 0) failed = true;
    }
  }
  const neverLoaded = [...counts].filter(([, file]) => file.estimated && file.linesFound > 0);
  if (neverLoaded.length > 0) {
    console.log('\nNot loaded by any test, counted as 0% of an estimated line count:');
    for (const [path, file] of neverLoaded) console.log(`  ${path} (${file.linesFound} lines)`);
  }

  if (base) {
    const files = uncoveredChangedLines(
      changedLinesSince(root, base),
      [unit, integration],
      readSource
    );
    console.log(`\nChanged source files since ${base} that need evidence (both suites merged):`);
    if (files.length === 0) console.log('  none');
    for (const file of files) {
      const state = file.loaded ? `${file.linesPercent}% of the file` : 'NOT LOADED by any test';
      const lines = file.watched ? `${file.uncovered.length} uncovered changed lines, ` : '';
      console.log(`  ${file.path}: ${lines}${state}`);
      for (const line of file.uncovered) console.log(`    ${line.line}: ${line.text}`);
    }
  }

  if (failed) console.error('\nA coverage floor does not hold.');
  return failed ? 1 : 0;
}

let exitCode = 1;
try {
  exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = error instanceof UsageError ? 2 : 1;
}
process.exit(exitCode);
