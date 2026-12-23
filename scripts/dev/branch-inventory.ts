/**
 * The branch inventory: what the integration suite reaches, measured.
 *
 * Usage:
 *   bun run test:client:integration:coverage      # produce the coverage json first
 *   bun run scripts/dev/branch-inventory.ts       # refresh the table in BRANCHES.md
 *   bun run scripts/dev/branch-inventory.ts --feature sidebar    # the uncovered list, per branch
 *   bun run scripts/dev/branch-inventory.ts --feature sidebar --decisions-only
 *
 * Why a generator and not a hand-written list: the logic files hold about 6000 branches, and a
 * checklist typed out by hand is wrong the day after it is written. "Every controller branch"
 * is only a target if it is a number. So the measured half of
 * `tests/clientIntegration/BRANCHES.md` is regenerated from
 * `coverage/clientIntegration/coverage-final.json`, and the hand-written half (the drive mechanism
 * per feature, the structural exclusions) is what a person maintains.
 *
 * The per-branch detail is deliberately NOT written to the doc: it is thousands of lines, it
 * changes on every commit, and its only reader is whoever is writing tests for one feature right
 * now. Ask for it by feature.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const COVERAGE_JSON = resolve('coverage/clientIntegration/coverage-final.json');
const DOC = resolve('tests/clientIntegration/BRANCHES.md');
/** The coverage scope is the renderer's logic files (`vitest.integration.config.ts`). */
const RENDERER_ROOT = resolve('src/renderer');
const BEGIN = '<!-- BEGIN GENERATED: bun run test:client:integration:inventory -->';
const END = '<!-- END GENERATED -->';

/** istanbul-shaped, which is what `v8-to-istanbul` hands the json reporter. */
interface BranchMeta {
  type: 'if' | 'binary-expr' | 'cond-expr' | 'switch' | 'default-arg';
  line: number;
  loc: { start: { line: number; column: number | null } };
  locations: { start: { line: number; column: number | null } }[];
}
interface FileCoverage {
  path: string;
  branchMap: Record<string, BranchMeta>;
  b: Record<string, number[]>;
}

/** Short-circuit and defaulting operators are branches to v8, and noise to a reader. */
const DECISION_TYPES = new Set(['if', 'cond-expr', 'switch']);

interface Tally {
  covered: number;
  total: number;
}
const tally = (): Tally => ({ covered: 0, total: 0 });
const pct = (t: Tally): string =>
  t.total === 0 ? '—' : `${((100 * t.covered) / t.total).toFixed(1)}%`;

function loadCoverage(): FileCoverage[] {
  if (!existsSync(COVERAGE_JSON)) {
    throw new Error(
      `No coverage at ${relative(process.cwd(), COVERAGE_JSON)}.\n` +
        'Run `bun run test:client:integration:coverage` first (it needs Docker Mongo up: ' +
        '`docker compose -f docker/docker-compose.test.yml up -d --wait mongodb-plain`).'
    );
  }
  const raw = JSON.parse(readFileSync(COVERAGE_JSON, 'utf-8')) as Record<string, FileCoverage>;
  return Object.values(raw).sort((a, b) => a.path.localeCompare(b.path));
}

/** `src/renderer/features/sidebar/sidebar.writes.ts` → `features/sidebar/sidebar.writes.ts` */
const relLogic = (absPath: string): string =>
  relative(RENDERER_ROOT, absPath).replaceAll('\\', '/');

/**
 * A feature is the nearest ancestor directory that holds a `*.controller.ts` —
 * which is how this codebase already draws the line (`.wiki/guides/client-architecture.md`:
 * a controller plus its sibling concern modules). Files with no such ancestor
 * are cross-cutting wiring and group by their top directory: `platform/*`, `data/*`.
 */
function featureOf(rel: string, controllerDirs: Set<string>): string {
  const segments = rel.split('/');
  for (let i = segments.length - 1; i >= 1; i--) {
    const dir = segments.slice(0, i).join('/');
    if (controllerDirs.has(dir)) return dir;
  }
  return segments.length === 1 ? '(root)' : `${segments[0]}/*`;
}

function controllerDirsOf(files: FileCoverage[]): Set<string> {
  const dirs = new Set<string>();
  for (const file of files) {
    const rel = relLogic(file.path);
    const segments = rel.split('/');
    const name = segments.at(-1) ?? '';
    if (!name.includes('.controller.')) continue;
    if (segments.length > 1) dirs.add(segments.slice(0, -1).join('/'));
  }
  return dirs;
}

interface FeatureRow {
  feature: string;
  files: number;
  all: Tally;
  decisions: Tally;
}

function summarize(files: FileCoverage[]): { rows: FeatureRow[]; totals: FeatureRow } {
  const controllerDirs = controllerDirsOf(files);
  const byFeature = new Map<string, FeatureRow>();
  const totals: FeatureRow = { feature: 'TOTAL', files: 0, all: tally(), decisions: tally() };

  for (const file of files) {
    const feature = featureOf(relLogic(file.path), controllerDirs);
    let row = byFeature.get(feature);
    if (!row) {
      row = { feature, files: 0, all: tally(), decisions: tally() };
      byFeature.set(feature, row);
    }
    row.files++;
    totals.files++;
    for (const [id, meta] of Object.entries(file.branchMap)) {
      const isDecision = DECISION_TYPES.has(meta.type);
      for (const count of file.b[id] ?? []) {
        for (const target of [row, totals]) {
          target.all.total++;
          if (count > 0) target.all.covered++;
          if (isDecision) {
            target.decisions.total++;
            if (count > 0) target.decisions.covered++;
          }
        }
      }
    }
  }

  const rows = [...byFeature.values()].sort((a, b) => {
    const gap = b.decisions.total - b.decisions.covered - (a.decisions.total - a.decisions.covered);
    return gap !== 0 ? gap : a.feature.localeCompare(b.feature);
  });
  return { rows, totals };
}

function renderTable(rows: FeatureRow[], totals: FeatureRow): string {
  const line = (r: FeatureRow) =>
    `| \`${r.feature}\` | ${r.files} | ${r.decisions.covered}/${r.decisions.total} | ${pct(r.decisions)} | ${r.all.covered}/${r.all.total} | ${pct(r.all)} |`;
  return [
    `_Measured ${new Date().toISOString().slice(0, 10)} from \`coverage/clientIntegration/coverage-final.json\`._`,
    '',
    `**${totals.decisions.covered}/${totals.decisions.total} decision branches (${pct(totals.decisions)})**, ` +
      `${totals.all.covered}/${totals.all.total} counting short-circuits (${pct(totals.all)}), ` +
      `over ${totals.files} logic files in \`src/renderer/\`.`,
    '',
    '| Feature (dir under `src/renderer/`) | Files | Decisions | % | All branches | % |',
    '|---|---|---|---|---|---|',
    ...rows.map(line),
    line(totals)
  ].join('\n');
}

function writeDoc(table: string): void {
  const current = readFileSync(DOC, 'utf-8');
  const start = current.indexOf(BEGIN);
  const end = current.indexOf(END);
  if (start === -1 || end === -1) {
    throw new Error(`${relative(process.cwd(), DOC)} has no generated region — expected ${BEGIN}`);
  }
  const next = `${current.slice(0, start + BEGIN.length)}\n\n${table}\n\n${current.slice(end)}`;
  writeFileSync(DOC, next);
}

/** `if (a) {` → the two paths, so the report can say WHICH one never ran. */
function pathLabels(meta: BranchMeta): string[] {
  if (meta.type === 'if') return ['then', 'else'];
  if (meta.type === 'cond-expr') return ['?', ':'];
  return meta.locations.map((_, i) => `#${i}`);
}

function detail(files: FileCoverage[], needle: string, decisionsOnly: boolean): void {
  const matching = files.filter((f) =>
    relLogic(f.path).toLowerCase().includes(needle.toLowerCase())
  );
  if (matching.length === 0) {
    console.log(`No logic file under src/renderer/ matches "${needle}".`);
    return;
  }
  let shown = 0;
  for (const file of matching) {
    const source = readFileSync(file.path, 'utf-8').split(/\r?\n/);
    const lines: string[] = [];
    for (const [id, meta] of Object.entries(file.branchMap)) {
      if (decisionsOnly && !DECISION_TYPES.has(meta.type)) continue;
      const counts = file.b[id] ?? [];
      const missing = pathLabels(meta).filter((_, i) => (counts[i] ?? 0) === 0);
      if (missing.length === 0) continue;
      const text = (source[meta.line - 1] ?? '').trim().slice(0, 96);
      lines.push(
        `  ${String(meta.line).padStart(5)}  ${meta.type.padEnd(12)} missing:${missing.join(',').padEnd(10)} ${text}`
      );
    }
    if (lines.length === 0) continue;
    shown += lines.length;
    console.log(`\n${relLogic(file.path)}  (${lines.length} uncovered)`);
    console.log(lines.join('\n'));
  }
  console.log(
    `\n${shown} uncovered ${decisionsOnly ? 'decision ' : ''}branch paths across ${matching.length} file(s) matching "${needle}".`
  );
}

const args = process.argv.slice(2);
const featureIndex = args.indexOf('--feature');
const files = loadCoverage();

if (featureIndex !== -1) {
  const needle = args[featureIndex + 1];
  if (!needle) throw new Error('--feature needs a path substring, e.g. --feature sidebar');
  detail(files, needle, args.includes('--decisions-only'));
} else {
  const { rows, totals } = summarize(files);
  writeDoc(renderTable(rows, totals));
  console.log(renderTable(rows, totals));
  console.log(`\nWrote the generated region of ${relative(process.cwd(), DOC)}.`);
}
