import { describe, expect, it } from 'bun:test';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * `.gitignore` ignores log files and not source files that have `.log` in the name. A pattern
 * such as `*.log*` would hide `serverPush.logs.ts` from git and from Biome (`vcs.useIgnoreFile`).
 * This case asks git itself, with `--no-index`, so it reads the rules and not the index.
 */

const ROOT = REPO_ROOT;

function ignored(path: string): boolean {
  const run = Bun.spawnSync(['git', 'check-ignore', '--no-index', '-q', path], { cwd: ROOT });
  // 0 = ignored, 1 = not ignored, anything else is a git failure.
  if (run.exitCode !== 0 && run.exitCode !== 1) {
    throw new Error(`git check-ignore failed: ${run.stderr.toString()}`);
  }
  return run.exitCode === 0;
}

describe('.gitignore log pattern', () => {
  it('ignores a log file', () => {
    expect(ignored('app.log')).toBe(true);
    expect(ignored('tests/output/sidecar.log')).toBe(true);
  });

  it('does not ignore a source file with .log in its name', () => {
    expect(ignored('src/renderer/data/serverPush/serverPush.logs.ts')).toBe(false);
    expect(ignored('src/sidecar/operations/operation.log.ts')).toBe(false);
    expect(ignored('docs/changes.logbook.md')).toBe(false);
  });
});
