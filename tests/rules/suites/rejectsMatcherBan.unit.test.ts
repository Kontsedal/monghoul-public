import { describe, expect, it } from 'bun:test';
import { readSources, type SourceFile, sampleSource, testFiles } from '@tests/helpers/sourceCode';

/**
 * `expect(promise).rejects.<matcher>(…)` is banned in the `bun test` suites, and this guard keeps
 * it banned. Under bun test 1.3.14 the matcher hangs to the test timeout on a raw
 * `MongoServerError` (the teardown then reports "Operation interrupted because client was
 * closed", which reads like a product bug), and a `TRPCError` raised inside `withMongoClient`
 * segfaults the runner once a second test file shares the process. Use `rejection()` from
 * `tests/helpers/rejection.ts` instead.
 *
 * Scoped to the bun suites on purpose: the `.client` and `.client.integration` tests run under
 * Vitest, whose matcher is fine.
 */

/** The lines of each `expect(…).rejects` in the parsed code: a comment does not count. */
function rejectsLines(file: SourceFile): number[] {
  return file
    .callSites()
    .filter((site) => /\.rejects\.\w+$/.test(site.name))
    .filter((site) => {
      // The callee is `<expect(…)>.rejects.<matcher>`: the object of `.rejects` is a call.
      const rejects = site.callee.object as { type?: string; object?: { type?: string } };
      return rejects?.object?.type === 'CallExpression';
    })
    .map((site) => site.line);
}

describe('the bun suites do not use the rejects matcher', () => {
  it('finds no `.rejects.` assertion in a unit or integration test or a server helper', () => {
    const serverHelpers = readSources('tests/helpers').filter(
      (file) => !file.name.startsWith('tests/helpers/client/')
    );
    const offenders = [...testFiles('unit'), ...testFiles('integration'), ...serverHelpers].flatMap(
      (file) => rejectsLines(file).map((line) => `${file.name}:${line}`)
    );
    expect(offenders).toEqual([]);
  });

  it('the control: the Vitest suites, where the matcher is allowed, use it', () => {
    const uses = testFiles('client').flatMap(rejectsLines);
    expect(uses.length).toBeGreaterThan(5);
  });

  it('the check catches a rejects matcher and skips a comment or a plain property', () => {
    const planted = sampleSource(
      'tests/unit/x.test.ts',
      [
        "await expect(run()).rejects.toThrow('boom');",
        '// await expect(run()).rejects.toThrow();',
        'const r = result.rejects.length;',
        "await expect(run()).resolves.toBe('ok');"
      ].join('\n')
    );
    expect(rejectsLines(planted)).toEqual([1]);
  });
});
