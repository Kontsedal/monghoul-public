/**
 * The failed tests in the output of `bun test`, grouped by file. `bun test` prints each file's
 * path on a line of its own that ends with `:`, then a `(fail)` line for each test that failed in
 * it. `scripts/dev/rerun-failed.ts` reads this to rerun each file alone.
 */

/** A file of the run and the names of its failed tests, in the order printed. */
export interface FailedFile {
  file: string;
  tests: string[];
}

const FILE_LINE = /^(\S.*\.(?:test|spec)\.[cm]?[jt]sx?):$/;
const FAIL_LINE = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/;

/** The files with a failed test, each once, with its failed tests. A path keeps forward slashes. */
export function failedFiles(output: string): FailedFile[] {
  const byFile = new Map<string, string[]>();
  let current: string | undefined;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const file = FILE_LINE.exec(line);
    if (file?.[1]) {
      current = file[1].replaceAll('\\', '/');
      continue;
    }
    const fail = FAIL_LINE.exec(line);
    if (!fail?.[1]) continue;
    const key = current ?? '(no file named)';
    const tests = byFile.get(key) ?? [];
    tests.push(fail[1]);
    byFile.set(key, tests);
  }
  return [...byFile].map(([file, tests]) => ({ file, tests }));
}

/** The counts on the summary lines of a `bun test` run, or `undefined` when it printed none. */
export function summaryOf(output: string): { pass: number; fail: number } | undefined {
  const pass = /^\s*(\d+) pass$/m.exec(output);
  const fail = /^\s*(\d+) fail$/m.exec(output);
  if (!pass && !fail) return undefined;
  return { pass: Number(pass?.[1] ?? 0), fail: Number(fail?.[1] ?? 0) };
}
