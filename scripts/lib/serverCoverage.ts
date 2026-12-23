/**
 * The server coverage floors and the changed-line check over lcov and git diff output.
 * `scripts/checks/server-coverage.ts` runs the suites and calls these.
 *
 * Bun writes lines and functions to lcov, and no branch data. Its text summary row is an
 * unweighted mean of the per-file percentages, so the floors are checked on summed `LF`/`LH` and
 * `FNF`/`FNH` per area instead (`.wiki/guides/testing-coverage.md`). Bun's own `coverageThreshold` is one
 * value for every file of one run, and the floors differ per suite and per area.
 *
 * Every server source file on the disk counts, in every column:
 * - a file a suite loaded counts with that suite's hits;
 * - a file the suite did not load counts as 0% of its line and function counts, read from the
 *   other suite's report;
 * - a file that no test loads counts as 0% of an estimate of its counts (`estimateCounts`), because
 *   Bun leaves a file that no test imports out of lcov.
 * So the line count of an area is the same in every column. A new file with no test lowers the
 * area, and a test that loads a file another suite owns can only raise its line number.
 *
 * Functions are less firm. Bun counts a function only once the code around it has run, so one file
 * has more functions in a run that ran more of it. A column takes the function count of a file it
 * loaded from its own report, so a test in the other suite cannot lower it. A test that runs more
 * of a file can still lower the function number of its own suite: it can add more functions than
 * it runs.
 *
 * The `both` column merges the two reports: a line counts as run when either suite ran it. Bun's
 * lcov holds no per-function records, so a file's functions in `both` are the larger of the two
 * suites' counts, which is a lower bound.
 *
 * Each floor is a measured value cut to a whole percent. Never lower a floor; raise one when the
 * coverage earns it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Coverage of one source file in one lcov report. */
export interface FileCoverage {
  /** Executable line number to hit count. */
  lines: Map<number, number>;
  linesFound: number;
  linesHit: number;
  functionsFound: number;
  functionsHit: number;
}

/** One lcov report: repository-relative path with `/` separators, to its coverage. */
export type LcovReport = Map<string, FileCoverage>;

export type Suite = 'unit' | 'integration';

/** A suite, or both suites merged per line. */
export type Column = Suite | 'both';

export const COLUMNS: Column[] = ['unit', 'integration', 'both'];

export interface Floor {
  /** A path prefix, for example `src/sidecar/connections/`. */
  prefix: string;
  lines: number;
  functions: number;
}

/**
 * The floors of the two whole folders, then of each area: each folder of `src/sidecar/` that
 * holds a domain, and the providers. The providers have a row for the whole folder and one for
 * each engine, because the engines are tested in different ways: MongoDB by most suites, SQLite
 * with no Docker, the other three by their Docker fixtures. One number would hide a fall in one
 * engine behind another. An engine's row has no trailing `/`, so it also takes a file at the
 * providers root whose name starts with the engine's name. No such file is there today.
 *
 * Each row holds lines then functions: the unit suite, the integration suite, then both merged.
 */
const AREA_FLOORS: Record<string, number[]> = {
  'src/sidecar/': [78, 78, 86, 85, 95, 92],
  'src/shared/': [75, 73, 65, 61, 78, 76],
  'connections/': [64, 68, 98, 98, 98, 98],
  'query/': [84, 65, 92, 89, 96, 92],
  'mcp/': [71, 74, 90, 90, 95, 94],
  'platform/': [93, 86, 80, 71, 95, 87],
  'workspace/': [71, 61, 92, 94, 98, 96],
  'sidebar/': [62, 57, 98, 99, 99, 99],
  'dataTransfer/': [76, 81, 76, 75, 90, 88],
  'operations/': [95, 90, 89, 90, 98, 98],
  'databaseMap/': [72, 77, 89, 90, 97, 94],
  'monitoring/': [55, 73, 86, 94, 87, 94],
  'providers/': [80, 81, 87, 86, 96, 93],
  'providers/mongodb': [81, 81, 76, 72, 93, 87],
  'providers/postgresql': [71, 77, 91, 91, 96, 93],
  'providers/sqlite': [49, 54, 81, 83, 91, 87],
  'providers/clickhouse': [89, 87, 88, 89, 96, 93],
  'providers/redis': [97, 95, 88, 88, 98, 97]
};

const floorsOf = (column: Column): Floor[] => {
  const at = COLUMNS.indexOf(column) * 2;
  return Object.entries(AREA_FLOORS).map(([area, values]) => ({
    prefix: area.startsWith('src/') ? area : `src/sidecar/${area}`,
    lines: values[at] as number,
    functions: values[at + 1] as number
  }));
};

export const FLOORS: Record<Column, Floor[]> = {
  unit: floorsOf('unit'),
  integration: floorsOf('integration'),
  both: floorsOf('both')
};

/** The source folders the floors and the changed-line check read. */
export const SOURCE_PREFIXES = ['src/sidecar/', 'src/shared/'];

/** A server source file: a `.ts` file under a source prefix, not a declaration or a test file. */
export const isSourcePath = (path: string) =>
  SOURCE_PREFIXES.some((prefix) => path.startsWith(prefix)) &&
  !path.includes('/__tests__/') &&
  path.endsWith('.ts') &&
  !path.endsWith('.d.ts');

/**
 * The server files whose changed lines the check reports one by one (coverage rule 3): storage,
 * connections, the MongoDB auth, catalog and schema, the profile secrets, the MCP approval files,
 * the write guard, the database proxy and the file routes. A prefix that ends in `/` is a folder,
 * and any other prefix is one file.
 */
export const WATCHED_PATHS = [
  'src/sidecar/platform/storage/',
  'src/sidecar/connections/',
  'src/sidecar/providers/mongodb/auth/',
  'src/sidecar/providers/mongodb/catalog/',
  'src/sidecar/providers/mongodb/schema/',
  'src/sidecar/providers/profile/secretRules.ts',
  'src/sidecar/providers/profile/secretsFallback.ts',
  'src/sidecar/providers/profile/sessionPasswords.ts',
  'src/sidecar/mcp/approval/',
  'src/sidecar/providers/mongodb/script/dbProxy/writeGuard.ts',
  'src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts',
  'src/sidecar/providers/mongodb/script/dbProxy/dbProxyAdmin.ts',
  'src/sidecar/providers/mongodb/script/dbProxy/dbProxyCollection.ts',
  'src/sidecar/providers/mongodb/script/dbProxy/dbProxyNotes.ts',
  'src/sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts',
  'src/sidecar/system/system.ts',
  'src/sidecar/dataTransfer/export/exports.ts',
  'src/sidecar/dataTransfer/import/imports.ts'
];

const toPosix = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//, '');

export function parseLcov(text: string): LcovReport {
  const report: LcovReport = new Map();
  let current: FileCoverage | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      current = {
        lines: new Map(),
        linesFound: 0,
        linesHit: 0,
        functionsFound: 0,
        functionsHit: 0
      };
      report.set(toPosix(line.slice(3)), current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('DA:')) {
      const [lineNumber, count] = line.slice(3).split(',').map(Number);
      if (lineNumber !== undefined && count !== undefined) current.lines.set(lineNumber, count);
    } else if (line.startsWith('LF:')) current.linesFound = Number(line.slice(3));
    else if (line.startsWith('LH:')) current.linesHit = Number(line.slice(3));
    else if (line.startsWith('FNF:')) current.functionsFound = Number(line.slice(4));
    else if (line.startsWith('FNH:')) current.functionsHit = Number(line.slice(4));
    else if (line === 'end_of_record') current = null;
  }
  return report;
}

/**
 * The two reports merged: a line's count is the larger of the two, and a file's functions hit are
 * the larger of the two counts, since lcov from Bun names no function.
 */
export function mergeReports(a: LcovReport, b: LcovReport): LcovReport {
  const merged: LcovReport = new Map();
  for (const path of new Set([...a.keys(), ...b.keys()])) {
    const files = [a.get(path), b.get(path)].filter((f): f is FileCoverage => f !== undefined);
    const lines = new Map<number, number>();
    for (const file of files) {
      for (const [n, count] of file.lines) lines.set(n, Math.max(lines.get(n) ?? 0, count));
    }
    merged.set(path, {
      lines,
      linesFound: lines.size,
      linesHit: [...lines.values()].filter((count) => count > 0).length,
      functionsFound: Math.max(...files.map((f) => f.functionsFound)),
      functionsHit: Math.max(...files.map((f) => f.functionsHit))
    });
  }
  return merged;
}

/** Every server source file on the disk under `root`, sorted, with `/` separators. */
export function sourceFiles(root: string): string[] {
  const files: string[] = [];
  for (const prefix of SOURCE_PREFIXES) {
    let entries: string[];
    try {
      entries = readdirSync(join(root, prefix), { recursive: true, encoding: 'utf8' });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = prefix + toPosix(entry);
      if (isSourcePath(path)) files.push(path);
    }
  }
  return files.sort();
}

/** A line with no code to run: blank, a comment, or closing brackets only. */
export function isTrivialLine(text: string): boolean {
  const code = text.trim();
  if (code === '') return true;
  if (/^(\/\/|\/\*|\*(\s|\/|$))/.test(code)) return true;
  return /^[\]})]+[;,)]*$/.test(code);
}

const transpiler = new Bun.Transpiler({ loader: 'ts', trimUnusedImports: true });

/**
 * Bun's line and function counts of a file no test loads, estimated: Bun's transpiler drops the
 * types and the comments, each line left with code is a line, and each `function` or `=>` is a
 * function. A file of types only counts 0. Over the 955 server files of one unit run, the estimate
 * was 13% under Bun's line count and 10% under its function count.
 */
export function estimateCounts(source: string): { linesFound: number; functionsFound: number } {
  const code = transpiler.transformSync(source);
  return {
    linesFound: code.split(/\r?\n/).filter((line) => !isTrivialLine(line)).length,
    functionsFound: (code.match(/\bfunction\b|=>/g) ?? []).length
  };
}

/** A source file's counts, for a column that did not load it. */
export interface FileCounts {
  linesFound: number;
  functionsFound: number;
  /** True when no test loaded the file, so the counts are `estimateCounts`. */
  estimated: boolean;
}

/**
 * The counts of every source file: from the reports that loaded it, the larger of each, else
 * estimated.
 */
export function countsOf(
  files: string[],
  reports: LcovReport[],
  readSource: (path: string) => string
): Map<string, FileCounts> {
  const counts = new Map<string, FileCounts>();
  for (const path of files) {
    const loaded = reports
      .map((report) => report.get(path))
      .filter((f): f is FileCoverage => f !== undefined);
    counts.set(
      path,
      loaded.length > 0
        ? {
            linesFound: Math.max(...loaded.map((f) => f.linesFound)),
            functionsFound: Math.max(...loaded.map((f) => f.functionsFound)),
            estimated: false
          }
        : { ...estimateCounts(readSource(path)), estimated: true }
    );
  }
  return counts;
}

/** A percentage with two decimals, rounded down; 100 when nothing was found. For display only. */
export const percent = (hit: number, found: number) =>
  found === 0 ? 100 : Math.floor((hit * 10000) / found) / 100;

/** True when `hit` of `found` is at or above `floor` percent, compared in integers. */
export const meets = (hit: number, found: number, floor: number) => hit * 100 >= floor * found;

export interface FloorResult extends Floor {
  column: Column;
  /** Source files in the area. */
  files: number;
  linesHit: number;
  linesFound: number;
  functionsHit: number;
  functionsFound: number;
  /** Files of the area this column's report did not load: each counts as 0% of `FileCounts`. */
  unloaded: string[];
  /** Empty when the area holds both floors. */
  failures: string[];
}

/** Each floor of one column, summed over every source file in `counts`. */
export function checkFloors(
  column: Column,
  report: LcovReport,
  counts: Map<string, FileCounts>,
  floors = FLOORS[column]
): FloorResult[] {
  return floors.map((floor) => {
    const result: FloorResult = {
      ...floor,
      column,
      files: 0,
      linesHit: 0,
      linesFound: 0,
      functionsHit: 0,
      functionsFound: 0,
      unloaded: [],
      failures: []
    };
    for (const [path, file] of counts) {
      if (!path.startsWith(floor.prefix)) continue;
      result.files++;
      result.linesFound += file.linesFound;
      const loaded = report.get(path);
      if (!loaded) {
        result.unloaded.push(path);
        result.functionsFound += file.functionsFound;
        continue;
      }
      // Two runs can count a file's lines a little apart; a hit never counts past the file.
      result.linesHit += Math.min(loaded.linesHit, file.linesFound);
      result.functionsFound += loaded.functionsFound;
      result.functionsHit += loaded.functionsHit;
    }
    if (result.files === 0) result.failures.push('no source file in this area');
    if (!meets(result.linesHit, result.linesFound, floor.lines)) {
      result.failures.push(
        `lines ${percent(result.linesHit, result.linesFound)}% < ${floor.lines}%`
      );
    }
    if (!meets(result.functionsHit, result.functionsFound, floor.functions)) {
      result.failures.push(
        `functions ${percent(result.functionsHit, result.functionsFound)}% < ${floor.functions}%`
      );
    }
    return result;
  });
}

/**
 * The added and changed lines per file, read from `git diff --unified=0` output made with
 * `--src-prefix=a/ --dst-prefix=b/`. A file the diff deletes has no lines to check and is left out.
 */
export function parseChangedLines(diff: string): Map<string, Set<number>> {
  const changed = new Map<string, Set<number>>();
  let current: Set<number> | null = null;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      if (target === '/dev/null') {
        current = null;
      } else {
        current = new Set();
        changed.set(toPosix(target.replace(/^b\//, '')), current);
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let n = start; n < start + count; n++) current.add(n);
    }
  }
  return changed;
}

/**
 * Runs git in `root`. The changed-file list needs `git diff`, so a checkout without git stops with
 * this message rather than with a bare spawn error.
 */
export function git(root: string, args: string[]): string {
  const run = spawnGit(root, args);
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString();
}

function spawnGit(root: string, args: string[]) {
  try {
    return Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`git is required to list the changed files: ${reason}`);
  }
}

/**
 * The lines under the source folders that the working tree adds or changes since `base`, plus
 * every line of a new file that git does not track yet. The prefixes are fixed, so a user's
 * `diff.mnemonicPrefix` or `diff.dstPrefix` setting cannot hide a file, and renames are off, so a
 * file moved into a watched path counts as new there.
 */
export function changedLinesSince(root: string, base: string): Map<string, Set<number>> {
  const folders = SOURCE_PREFIXES.map((prefix) => prefix.slice(0, -1));
  const changed = parseChangedLines(
    git(root, [
      'diff',
      '--unified=0',
      '--inter-hunk-context=0',
      '--no-color',
      '--no-ext-diff',
      '--no-renames',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      base,
      '--',
      ...folders
    ])
  );
  for (const path of git(root, ['ls-files', '--others', '--exclude-standard', '--', ...folders])
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean)) {
    const lineCount = readFileSync(join(root, path), 'utf8').split(/\r?\n/).length;
    changed.set(path, new Set(Array.from({ length: lineCount }, (_, i) => i + 1)));
  }
  return changed;
}

export function isWatched(path: string): boolean {
  return WATCHED_PATHS.some((watched) => path.startsWith(watched));
}

export interface ChangedFileReport {
  path: string;
  watched: boolean;
  /** False when no test of either suite loaded the file. Bun leaves such a file out of lcov. */
  loaded: boolean;
  /** Merged line coverage of the whole file, in percent; 0 when no test loaded it. */
  linesPercent: number;
  /** The uncovered changed lines with code; listed for a watched file only. */
  uncovered: { line: number; text: string }[];
}

/**
 * The changed source files that need evidence (coverage rule 3). The two reports are merged per
 * line: a line counts as run when either suite ran it.
 * - A watched file is always listed, with each changed line of code that neither suite ran.
 *   Closing-bracket lines are left out, because Bun gives some of them a zero count.
 * - Any other changed file is listed only when no test loaded it; it counts as 0%.
 */
export function uncoveredChangedLines(
  changed: Map<string, Set<number>>,
  reports: LcovReport[],
  readSource: (path: string) => string
): ChangedFileReport[] {
  const out: ChangedFileReport[] = [];
  for (const [path, lineNumbers] of changed) {
    if (!isSourcePath(path)) continue;
    const watched = isWatched(path);
    const merged = new Map<number, number>();
    let loaded = false;
    for (const report of reports) {
      const file = report.get(path);
      if (!file) continue;
      loaded = true;
      for (const [n, count] of file.lines) merged.set(n, Math.max(merged.get(n) ?? 0, count));
    }
    if (!watched && loaded) continue;
    const uncovered: { line: number; text: string }[] = [];
    if (watched) {
      const source = readSource(path).split(/\r?\n/);
      for (const n of [...lineNumbers].sort((a, b) => a - b)) {
        const text = source[n - 1] ?? '';
        if (isTrivialLine(text)) continue;
        // A loaded file lists its executable lines; a line it does not list holds no code.
        if (loaded ? merged.get(n) === 0 : true) uncovered.push({ line: n, text: text.trim() });
      }
    }
    const hit = [...merged.values()].filter((count) => count > 0).length;
    out.push({
      path,
      watched,
      loaded,
      linesPercent: loaded ? percent(hit, merged.size) : 0,
      uncovered
    });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
