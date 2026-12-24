import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  changedLinesSince,
  checkFloors,
  countsOf,
  estimateCounts,
  type FileCounts,
  FLOORS,
  isSourcePath,
  isTrivialLine,
  isWatched,
  meets,
  mergeReports,
  parseChangedLines,
  parseLcov,
  sourceFiles,
  uncoveredChangedLines
} from '../serverCoverage';

/**
 * The server coverage check (`bun run coverage:server`). The floors decide whether a change
 * passes, and the changed-file list is what a reviewer reads for the storage, auth and recovery
 * code. Both are checked here: the library against hand-built lcov and diff text, the file walk and
 * the git call against real temporary folders, and the script through its exit codes.
 */

const ROOT = REPO_ROOT;

/** One lcov record in the shape Bun writes it, with Windows separators as on this machine. */
function record(
  path: string,
  lines: Record<number, number>,
  functions: [found: number, hit: number] = [1, 1]
): string {
  const entries = Object.entries(lines);
  return [
    'TN:',
    `SF:${path}`,
    `FNF:${functions[0]}`,
    `FNH:${functions[1]}`,
    ...entries.map(([n, count]) => `DA:${n},${count}`),
    `LF:${entries.length}`,
    `LH:${entries.filter(([, count]) => count > 0).length}`,
    'end_of_record'
  ].join('\n');
}

/** `found` executable lines, the first `hit` of them run. */
const lines = (found: number, hit: number) =>
  Object.fromEntries(Array.from({ length: found }, (_, i) => [i + 1, i < hit ? 1 : 0]));

/** The counts of loaded files, as `countsOf` reads them from a report. */
const counted = (entries: Record<string, [lines: number, functions: number]>) =>
  new Map<string, FileCounts>(
    Object.entries(entries).map(([path, [linesFound, functionsFound]]) => [
      path,
      { linesFound, functionsFound, estimated: false }
    ])
  );

function inTempDir(use: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'server-coverage-'));
  try {
    use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

describe('parseLcov', () => {
  it('reads every record, with repository paths in forward slashes', () => {
    const report = parseLcov(
      [
        record('src\\sidecar\\platform\\storage\\database.ts', { 1: 3, 2: 0 }, [4, 3]),
        record('src/shared/types.ts', { 5: 1 })
      ].join('\n')
    );

    expect([...report.keys()]).toEqual([
      'src/sidecar/platform/storage/database.ts',
      'src/shared/types.ts'
    ]);
    const database = report.get('src/sidecar/platform/storage/database.ts');
    expect(database?.lines).toEqual(
      new Map([
        [1, 3],
        [2, 0]
      ])
    );
    expect([
      database?.linesFound,
      database?.linesHit,
      database?.functionsFound,
      database?.functionsHit
    ]).toEqual([2, 1, 4, 3]);
  });

  it('reads CRLF line ends', () => {
    const report = parseLcov(record('src/sidecar/a.ts', { 1: 1 }).replace(/\n/g, '\r\n'));
    expect(report.get('src/sidecar/a.ts')?.linesHit).toBe(1);
  });
});

describe('the floors', () => {
  const floor = (lines: number, functions = 0) => [{ prefix: 'src/sidecar/a/', lines, functions }];

  it('sum the line and function counts of the area, not the per-file percentages', () => {
    // A 1-line file at 100% and a 99-line file at 0%: the mean of percentages is 50%, the
    // weighted number is 1%. Bun's own summary row would print the 50%.
    const report = parseLcov(
      [
        record('src/sidecar/a/small.ts', { 1: 1 }),
        record('src/sidecar/a/large.ts', lines(99, 0), [1, 1])
      ].join('\n')
    );
    const counts = counted({ 'src/sidecar/a/small.ts': [1, 1], 'src/sidecar/a/large.ts': [99, 1] });

    const [row] = checkFloors('unit', report, counts, floor(2, 50));
    expect([row?.linesHit, row?.linesFound, row?.functionsHit, row?.functionsFound]).toEqual([
      1, 100, 2, 2
    ]);
    expect(row?.failures).toEqual(['lines 1% < 2%']);
  });

  it('hold at the floor and fail one line below it, compared in integers', () => {
    const counts = counted({ 'src/sidecar/a/x.ts': [100, 1] });
    const at = parseLcov(record('src/sidecar/a/x.ts', lines(100, 69)));
    const below = parseLcov(record('src/sidecar/a/x.ts', lines(100, 68)));

    // 69 of 100 is 69% exactly; a floating-point floor of the percentage read it as 68.99.
    expect(meets(69, 100, 69)).toBe(true);
    expect(checkFloors('unit', at, counts, floor(69))[0]?.failures).toEqual([]);
    expect(checkFloors('unit', below, counts, floor(69))[0]?.failures).toEqual(['lines 68% < 69%']);
  });

  it('count a file the column did not load as 0% of its lines and functions', () => {
    const counts = counted({ 'src/sidecar/a/kept.ts': [10, 1], 'src/sidecar/a/other.ts': [10, 2] });
    const report = parseLcov(record('src/sidecar/a/kept.ts', lines(10, 10)));

    const [row] = checkFloors('unit', report, counts, floor(60, 60));
    expect(row?.unloaded).toEqual(['src/sidecar/a/other.ts']);
    expect([row?.linesHit, row?.linesFound, row?.functionsHit, row?.functionsFound]).toEqual([
      10, 20, 1, 3
    ]);
    expect(row?.failures).toEqual(['lines 50% < 60%', 'functions 33.33% < 60%']);
  });

  it('do not fall when a test loads a file that another suite owns', () => {
    // The file counts in the sum whether this suite loads it or not, so a load can only add hits.
    const counts = counted({
      'src/sidecar/a/owned.ts': [10, 1],
      'src/sidecar/a/other.ts': [90, 1]
    });
    const before = parseLcov(record('src/sidecar/a/owned.ts', lines(10, 9)));
    const after = parseLcov(
      [
        record('src/sidecar/a/owned.ts', lines(10, 9)),
        record('src/sidecar/a/other.ts', lines(90, 5), [1, 0])
      ].join('\n')
    );

    const [was] = checkFloors('unit', before, counts, floor(0));
    const [now] = checkFloors('unit', after, counts, floor(0));
    expect([was?.linesHit, was?.linesFound]).toEqual([9, 100]);
    expect([now?.linesHit, now?.linesFound]).toEqual([14, 100]);
  });

  it('never count more line hits than the file has lines', () => {
    const counts = counted({ 'src/sidecar/a/x.ts': [5, 1] });
    const report = parseLcov(record('src/sidecar/a/x.ts', lines(6, 6), [2, 2]));

    const [row] = checkFloors('unit', report, counts, floor(0));
    expect([row?.linesHit, row?.linesFound]).toEqual([5, 5]);
  });

  it("take a loaded file's functions from the column's own report", () => {
    // Bun counts a function once the code around it has run: the unit run found 32 functions,
    // the integration run that ran less of the file found 15. Each column keeps its own.
    const counts = counted({ 'src/sidecar/a/host.ts': [10, 32] });
    const integration = parseLcov(record('src/sidecar/a/host.ts', lines(10, 2), [15, 3]));

    const [row] = checkFloors('integration', integration, counts, floor(0));
    expect([row?.functionsHit, row?.functionsFound]).toEqual([3, 15]);
  });

  it('fail an area that has no source file, rather than reading it as 100%', () => {
    const [row] = checkFloors('unit', parseLcov(''), new Map(), floor(1, 1));
    expect(row?.failures[0]).toBe('no source file in this area');
  });

  it('have a row for each domain folder and each engine, in all three columns', () => {
    const prefixes = (column: 'unit' | 'integration' | 'both') =>
      FLOORS[column].map((f) => f.prefix);

    for (const prefix of [
      'src/sidecar/',
      'src/shared/',
      'src/sidecar/connections/',
      'src/sidecar/databaseMap/',
      'src/sidecar/monitoring/',
      'src/sidecar/providers/',
      'src/sidecar/providers/sqlite',
      'src/sidecar/providers/postgresql'
    ]) {
      expect({ prefix, listed: prefixes('both').includes(prefix) }).toEqual({
        prefix,
        listed: true
      });
    }
    expect(prefixes('unit')).toEqual(prefixes('both'));
    expect(prefixes('integration')).toEqual(prefixes('both'));
  });

  it("give an engine's row the engine's files at the providers root", () => {
    const counts = counted({
      'src/sidecar/providers/postgresql/run/postgresqlReads.ts': [10, 1],
      'src/sidecar/providers/postgresql/contract/postgresqlScope.ts': [10, 1],
      'src/sidecar/providers/sqlite/run/sqliteReads.ts': [10, 1]
    });
    const [row] = checkFloors('unit', parseLcov(''), counts, [
      { prefix: 'src/sidecar/providers/postgresql', lines: 0, functions: 0 }
    ]);
    expect(row?.unloaded).toEqual([
      'src/sidecar/providers/postgresql/run/postgresqlReads.ts',
      'src/sidecar/providers/postgresql/contract/postgresqlScope.ts'
    ]);
  });
});

describe('mergeReports', () => {
  it('counts a line as run when either suite ran it, and takes the larger function count', () => {
    const unit = parseLcov(record('src/sidecar/a.ts', { 1: 1, 2: 0, 3: 0 }, [4, 1]));
    const integration = parseLcov(
      [
        record('src/sidecar/a.ts', { 1: 0, 2: 5, 3: 0 }, [4, 3]),
        record('src/sidecar/b.ts', { 1: 1 }, [1, 1])
      ].join('\n')
    );

    const merged = mergeReports(unit, integration);
    expect(merged.get('src/sidecar/a.ts')).toEqual({
      lines: new Map([
        [1, 1],
        [2, 5],
        [3, 0]
      ]),
      linesFound: 3,
      linesHit: 2,
      functionsFound: 4,
      functionsHit: 3
    });
    expect(merged.get('src/sidecar/b.ts')?.linesHit).toBe(1);
  });
});

describe('the source files', () => {
  it('are every .ts file under src/sidecar and src/shared, without tests or declarations', () => {
    inTempDir((dir) => {
      writeFiles(dir, {
        'src/sidecar/app.ts': 'export const a = 1;\n',
        'src/sidecar/query/deep/run.ts': 'export const b = 2;\n',
        'src/sidecar/query/__tests__/run.unit.test.ts': 'test;\n',
        'src/sidecar/declarations.d.ts': 'declare const x: number;\n',
        'src/shared/types.ts': 'export type T = string;\n',
        'src/renderer/root.ts': 'export const c = 3;\n',
        'src/sidecar/notes.md': 'notes\n'
      });

      expect(sourceFiles(dir)).toEqual([
        'src/shared/types.ts',
        'src/sidecar/app.ts',
        'src/sidecar/query/deep/run.ts'
      ]);
    });
  });

  it('take their counts from a report that loaded them, and estimate the others', () => {
    const report = parseLcov(record('src/sidecar/loaded.ts', lines(7, 1), [3, 1]));
    const source = (path: string) =>
      path === 'src/sidecar/never.ts'
        ? 'export function f(a: number): number {\n  return a + 1;\n}\n'
        : 'unused';

    const counts = countsOf(
      ['src/sidecar/loaded.ts', 'src/sidecar/never.ts'],
      [parseLcov(''), report],
      source
    );
    expect(counts.get('src/sidecar/loaded.ts')).toEqual({
      linesFound: 7,
      functionsFound: 3,
      estimated: false
    });
    expect(counts.get('src/sidecar/never.ts')).toEqual({
      linesFound: 2,
      functionsFound: 1,
      estimated: true
    });
  });

  it('lower an area when a new file has no test', () => {
    const report = parseLcov(record('src/sidecar/a/tested.ts', lines(10, 10)));
    const source = () =>
      'export const one = () => 1;\nexport const two = () => 2;\nexport const three = 3;\n';

    const counts = countsOf(['src/sidecar/a/tested.ts', 'src/sidecar/a/new.ts'], [report], source);
    const [row] = checkFloors('unit', report, counts, [
      { prefix: 'src/sidecar/a/', lines: 90, functions: 0 }
    ]);
    expect([row?.linesHit, row?.linesFound]).toEqual([10, 13]);
    expect(row?.failures).toEqual(['lines 76.92% < 90%']);
  });

  it('estimate a file of types only as no lines', () => {
    expect(
      estimateCounts(
        '/** A row. */\nexport interface Row {\n  id: string;\n}\nexport type Id = string;\n'
      )
    ).toEqual({ linesFound: 0, functionsFound: 0 });
  });
});

describe('isSourcePath', () => {
  it('counts the server source and leaves out a test helper in a __tests__ folder', () => {
    expect(isSourcePath('src/sidecar/platform/logger.ts')).toBe(true);
    expect(isSourcePath('src/shared/sha256.ts')).toBe(true);
    expect(isSourcePath('src/sidecar/platform/__tests__/loggerHarness.ts')).toBe(false);
    expect(isSourcePath('src/sidecar/declarations.d.ts')).toBe(false);
    expect(isSourcePath('src/renderer/root.ts')).toBe(false);
    expect(isSourcePath('tests/helpers/database.ts')).toBe(false);
  });
});

describe('parseChangedLines', () => {
  it('reads the added and changed lines of each hunk', () => {
    const diff = [
      'diff --git a/src/sidecar/platform/storage/database.ts b/src/sidecar/platform/storage/database.ts',
      '--- a/src/sidecar/platform/storage/database.ts',
      '+++ b/src/sidecar/platform/storage/database.ts',
      '@@ -10,2 +10,3 @@ export class AppDatabase {',
      '@@ -40 +41 @@',
      '@@ -50,3 +52,0 @@',
      'diff --git a/src/sidecar/gone.ts b/src/sidecar/gone.ts',
      '--- a/src/sidecar/gone.ts',
      '+++ /dev/null',
      '@@ -1,4 +0,0 @@'
    ].join('\n');

    expect(parseChangedLines(diff)).toEqual(
      new Map([['src/sidecar/platform/storage/database.ts', new Set([10, 11, 12, 41])]])
    );
  });
});

describe('changedLinesSince, against a real git repository', () => {
  function git(dir: string, ...args: string[]): void {
    const run = Bun.spawnSync(['git', ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  }

  it('finds changed, moved and untracked files under a mnemonic or custom diff prefix', () => {
    inTempDir((dir) => {
      git(dir, 'init', '-q');
      git(dir, 'config', 'user.email', 'test@example.invalid');
      git(dir, 'config', 'user.name', 'test');
      // The user's global settings must not reach this repository's commit.
      git(dir, 'config', 'commit.gpgsign', 'false');
      git(dir, 'config', 'core.hooksPath', join(dir, 'no-hooks'));
      git(dir, 'config', 'diff.interHunkContext', '5');
      // The settings that put another prefix on the `+++` line of a plain `git diff`.
      git(dir, 'config', 'diff.mnemonicPrefix', 'true');
      git(dir, 'config', 'diff.dstPrefix', 'z/');
      writeFiles(dir, {
        'src/sidecar/connections/a.ts': 'one\ntwo\nthree\n',
        'src/sidecar/query/moved.ts': 'a\nb\n'
      });
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'base');

      writeFileSync(join(dir, 'src/sidecar/connections/a.ts'), 'one\nTWO\nthree\nfour\n');
      git(dir, 'mv', 'src/sidecar/query/moved.ts', 'src/sidecar/connections/moved.ts');
      writeFileSync(join(dir, 'src/sidecar/connections/new.ts'), 'x\ny\n');

      expect(changedLinesSince(dir, 'HEAD')).toEqual(
        new Map([
          ['src/sidecar/connections/a.ts', new Set([2, 4])],
          ['src/sidecar/connections/moved.ts', new Set([1, 2])],
          ['src/sidecar/connections/new.ts', new Set([1, 2, 3])]
        ])
      );
    });
  });
});

describe('the changed-file list', () => {
  const source = (lines: string[]) => () => lines.join('\n');

  it('watches storage, connections, the approval files, the guard, the proxy and the file routes', () => {
    expect(isWatched('src/sidecar/platform/storage/migrationLedger.ts')).toBe(true);
    expect(isWatched('src/sidecar/connections/connectionsRepository.ts')).toBe(true);
    expect(isWatched('src/sidecar/providers/mongodb/auth/oidc/oidcSignIns.ts')).toBe(true);
    expect(isWatched('src/sidecar/providers/mongodb/catalog/mongoCatalogRepository.ts')).toBe(true);
    expect(isWatched('src/sidecar/providers/mongodb/schema/schemaStore.ts')).toBe(true);
    expect(isWatched('src/sidecar/providers/mongodb/client/connectionPool.ts')).toBe(false);
    expect(isWatched('src/sidecar/providers/profile/sessionPasswords.ts')).toBe(true);
    expect(isWatched('src/sidecar/providers/profile/providerProfilesService.ts')).toBe(false);
    expect(isWatched('src/sidecar/mcp/approval/approvalBroker.ts')).toBe(true);
    expect(isWatched('src/sidecar/providers/mongodb/script/dbProxy/writeGuard.ts')).toBe(true);
    expect(isWatched('src/sidecar/system/system.ts')).toBe(true);
    expect(isWatched('src/sidecar/dataTransfer/import/imports.ts')).toBe(true);
    expect(isWatched('src/sidecar/mcp/tools/query/queryTools.ts')).toBe(false);
    expect(isWatched('src/sidecar/providers/mongodb/script/dbProxy/dbProxyObservations.ts')).toBe(
      false
    );
  });

  it('reports a changed line that neither suite ran, and merges the two suites per line', () => {
    const path = 'src/sidecar/platform/storage/ledger.ts';
    const unit = parseLcov(record(path, { 1: 1, 2: 0, 3: 0 }));
    const integration = parseLcov(record(path, { 1: 0, 2: 4, 3: 0 }));

    const [file] = uncoveredChangedLines(
      new Map([[path, new Set([1, 2, 3, 4])]]),
      [unit, integration],
      source(['a();', 'b();', 'c();', '// a comment'])
    );

    expect(file).toEqual({
      path,
      watched: true,
      loaded: true,
      linesPercent: 66.66,
      uncovered: [{ line: 3, text: 'c();' }]
    });
  });

  it('counts a watched file that no test loaded as 0%, and reports each line of code in it', () => {
    const path = 'src/sidecar/connections/newThing.ts';
    const [file] = uncoveredChangedLines(
      new Map([[path, new Set([1, 2, 3, 4])]]),
      [parseLcov(''), parseLcov('')],
      source(['export function f() {', '  return 1;', '}', ''])
    );

    expect(file).toEqual({
      path,
      watched: true,
      loaded: false,
      linesPercent: 0,
      uncovered: [
        { line: 1, text: 'export function f() {' },
        { line: 2, text: 'return 1;' }
      ]
    });
  });

  it('lists any other changed source file that no test loaded, and leaves out a loaded one', () => {
    const loaded = parseLcov(record('src/sidecar/query/ran.ts', { 1: 1 }));

    const files = uncoveredChangedLines(
      new Map([
        ['src/sidecar/query/ran.ts', new Set([1])],
        ['src/sidecar/query/neverLoaded.ts', new Set([1])],
        ['src/shared/alsoNever.ts', new Set([1])],
        ['scripts/notSource.ts', new Set([1])]
      ]),
      [loaded],
      source(['code();'])
    );

    expect(files.map((f) => [f.path, f.watched, f.loaded])).toEqual([
      ['src/shared/alsoNever.ts', false, false],
      ['src/sidecar/query/neverLoaded.ts', false, false]
    ]);
  });

  it('ignores closing-bracket lines and lines with no code in a watched file', () => {
    const watched = 'src/sidecar/platform/storage/ledger.ts';
    const report = parseLcov(record(watched, { 1: 0, 2: 0 }));

    const files = uncoveredChangedLines(
      new Map([[watched, new Set([1, 2, 3])]]),
      [report],
      source(['  });', '  ]', 'type T = string;'])
    );

    expect(files).toEqual([
      { path: watched, watched: true, loaded: true, linesPercent: 0, uncovered: [] }
    ]);
  });

  it('knows what a trivial line is', () => {
    for (const text of ['', '  ', '}', '});', '  ],', '}))', '// x', ' * x', '/** x */', '*/']) {
      expect({ text, trivial: isTrivialLine(text) }).toEqual({ text, trivial: true });
    }
    for (const text of [
      '} catch (error) {',
      'return x;',
      '} else {',
      'x)',
      '*[Symbol.iterator]() {'
    ]) {
      expect({ text, trivial: isTrivialLine(text) }).toEqual({ text, trivial: false });
    }
  });
});

describe('the script', () => {
  const PREFIXES = FLOORS.both.map((f) => f.prefix);

  function run(...args: string[]) {
    const result = Bun.spawnSync(
      ['bun', join(ROOT, 'scripts/checks/server-coverage.ts'), ...args],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' }
    );
    return {
      code: result.exitCode,
      out: result.stdout.toString() + result.stderr.toString()
    };
  }

  /**
   * A checkout with one file per area, which both suites load at 100% but the unit suite runs
   * `sidebarUnit`% of the sidebar file. `extra` adds source files that no test loads.
   */
  function withCheckout(
    sidebarUnit: number,
    check: (dir: string, args: string[]) => void,
    extra: Record<string, string> = {}
  ) {
    inTempDir((dir) => {
      const fixture = (prefix: string) =>
        prefix.endsWith('/') ? `${prefix}fixture.ts` : `${prefix}Fixture.ts`;
      const source = Array.from({ length: 100 }, (_, i) => `run(${i});`).join('\n');
      writeFiles(dir, {
        ...Object.fromEntries(PREFIXES.map((prefix) => [fixture(prefix), source])),
        ...extra
      });
      const report = (percentFor: (prefix: string) => number) =>
        PREFIXES.map((prefix) =>
          record(fixture(prefix), lines(100, percentFor(prefix)), [100, 100])
        ).join('\n');
      writeFileSync(
        join(dir, 'unit.info'),
        report((prefix) => (prefix === 'src/sidecar/sidebar/' ? sidebarUnit : 100))
      );
      writeFileSync(
        join(dir, 'integration.info'),
        report(() => 100)
      );
      check(dir, [
        '--unit',
        join(dir, 'unit.info'),
        '--integration',
        join(dir, 'integration.info'),
        '--root',
        dir
      ]);
    });
  }

  it('exits 0 when every floor holds', () => {
    withCheckout(100, (_dir, args) => {
      const { code, out } = run(...args);
      expect(out).not.toContain('BELOW');
      expect(code).toBe(0);
    });
  });

  it('exits 1 and names the column and the area when a floor does not hold', () => {
    const floor = FLOORS.unit.find((f) => f.prefix === 'src/sidecar/sidebar/')?.lines ?? 0;
    withCheckout(Math.max(0, floor - 1), (_dir, args) => {
      const { code, out } = run(...args);
      expect(out).toContain('unit        src/sidecar/sidebar/');
      expect(out).toContain(`BELOW: lines ${floor - 1}% < ${floor}%`);
      expect(code).toBe(1);
    });
  });

  it('lists a source file that no test loads, with its estimated line count', () => {
    withCheckout(
      100,
      (_dir, args) => {
        const { out } = run(...args);
        expect(out).toContain('Not loaded by any test');
        expect(out).toContain('src/sidecar/system/neverLoaded.ts (2 lines)');
      },
      { 'src/sidecar/system/neverLoaded.ts': 'export const a = 1;\nexport const b = () => a;\n' }
    );
  });

  it('exits 2 on an argument it does not know', () => {
    withCheckout(100, (_dir, args) => {
      const { code, out } = run(...args, '--bsae', 'HEAD');
      expect(out).toContain('unknown argument --bsae');
      expect(code).toBe(2);
    });
  });

  it('exits 2 when an option has no value, before any suite runs', () => {
    withCheckout(100, (_dir, args) => {
      const { code, out } = run(...args, '--base');
      expect(out).toContain('--base needs a value');
      expect(code).toBe(2);
    });
  });
});
