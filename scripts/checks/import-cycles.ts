/**
 * Counts circular imports in `src/`, and fails when a new one appears.
 *
 * Usage:
 *   bun run scripts/checks/import-cycles.ts
 *   bun run scripts/checks/import-cycles.ts --verbose    # print every member of every cycle
 *   bun run scripts/checks/import-cycles.ts --update     # rewrite the baseline below to what is there now
 *
 *
 * Runtime cycles (any value edge) fail the build: initialization order would become part of
 * correctness. Type-only cycles are held at a baseline. `import()` is not an edge. Chunk cycles
 * are `boot-budget.ts`'s, a different question.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve('.');
const SRC = resolve('src');

/**
 * Modules inside type-only cycles, a ratchet: lower it when a cut earns it (`--update`). Counting
 * modules, not cycles, since fusing two rings lowers the cycle count. `AppRouter` lives in
 * `shared/appRouter.ts`, so the types barrel does not pull `sidecar/` into a ring.
 */
const TYPE_CYCLE_MODULE_BASELINE = 9;

const ALIASES: Array<[string, string]> = [
  ['@renderer/', 'src/renderer/'],
  ['@shared/', 'src/shared/'],
  ['@sidecar/', 'src/sidecar/']
];

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];

type Edge = { to: string; typeOnly: boolean };

/**
 * Every `.ts`/`.tsx` under `src/`, excluding declaration files (they are type-only by nature) and
 * the tests in `__tests__` folders: nothing imports a test, so no cycle runs through one.
 */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== '__tests__') sourceFiles(full, out);
      continue;
    }
    if (entry.endsWith('.d.ts')) continue;
    if (EXTENSIONS.some((ext) => entry.endsWith(ext))) out.push(full);
  }
  return out;
}

/**
 * A static import or export from, anchored at a line start so comments and strings cannot match.
 */
const FROM_IMPORT = /^[ \t]*(import|export)\b([^'";]*?)\bfrom\s*['"]([^'"]+)['"]/gm;
/** A side-effect import — `import './styles.css'`. Always a runtime edge. */
const BARE_IMPORT = /^[ \t]*import\s+['"]([^'"]+)['"]/gm;

/** No value imported: `import type`, `export type`, or every specifier marked `type`. */
function isTypeOnly(clause: string): boolean {
  const trimmed = clause.trim();
  if (/^type\b/.test(trimmed)) return true;

  const braces = trimmed.match(/^\{([\s\S]*)\}$/);
  if (!braces?.[1]) return false;

  const specifiers = braces[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return specifiers.length > 0 && specifiers.every((s) => /^type\b/.test(s));
}

/** Resolves a specifier to a file under `src/`, or null when it is external or unresolvable. */
function resolveSpecifier(specifier: string, fromFile: string): string | null {
  let base: string;
  if (specifier.startsWith('.')) {
    base = resolve(dirname(fromFile), specifier);
  } else {
    const alias = ALIASES.find(([prefix]) => specifier.startsWith(prefix));
    if (!alias) return null;
    base = resolve(ROOT, alias[1] + specifier.slice(alias[0].length));
  }

  // A specifier may already carry its extension, name a file, or name a directory with an index.
  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => join(base, `index${ext}`))
  ];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not a path — try the next shape.
    }
  }
  return null;
}

function edgesOf(file: string): Edge[] {
  const source = readFileSync(file, 'utf8');
  const byTarget = new Map<string, boolean>();

  const record = (specifier: string, typeOnly: boolean) => {
    const target = resolveSpecifier(specifier, file);
    if (!target || target === file) return;
    // Two statements can name the same module; the edge is runtime if EITHER one is.
    byTarget.set(target, (byTarget.get(target) ?? true) && typeOnly);
  };

  for (const match of source.matchAll(FROM_IMPORT)) {
    record(match[3] as string, isTypeOnly(match[2] as string));
  }
  for (const match of source.matchAll(BARE_IMPORT)) {
    record(match[1] as string, false);
  }

  return [...byTarget].map(([to, typeOnly]) => ({ to, typeOnly }));
}

/** Tarjan's strongly connected components. Every component of size > 1 is a cycle. */
function stronglyConnected(nodes: string[], edges: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;

  // Iterative, not recursive: the renderer's deepest import chain is well past a comfortable
  // stack depth and a RangeError here would read as a broken script rather than a deep graph.
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work: Array<{ node: string; next: number }> = [{ node: root, next: 0 }];

    while (work.length > 0) {
      const frame = work[work.length - 1] as { node: string; next: number };
      const { node } = frame;

      if (frame.next === 0) {
        index.set(node, counter);
        low.set(node, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node);
      }

      const neighbours = edges.get(node) ?? [];
      if (frame.next < neighbours.length) {
        const neighbour = neighbours[frame.next] as string;
        frame.next += 1;
        if (!index.has(neighbour)) {
          work.push({ node: neighbour, next: 0 });
        } else if (onStack.has(neighbour)) {
          low.set(node, Math.min(low.get(node) as number, index.get(neighbour) as number));
        }
        continue;
      }

      work.pop();
      const parent = work[work.length - 1];
      if (parent) {
        low.set(parent.node, Math.min(low.get(parent.node) as number, low.get(node) as number));
      }

      if (low.get(node) === index.get(node)) {
        const component: string[] = [];
        let member: string;
        do {
          member = stack.pop() as string;
          onStack.delete(member);
          component.push(member);
        } while (member !== node);
        if (component.length > 1) components.push(component);
      }
    }
  }

  return components;
}

function show(file: string): string {
  return relative(ROOT, file).split(sep).join('/');
}

const verbose = process.argv.includes('--verbose');
const update = process.argv.includes('--update');

const files = sourceFiles(SRC);
const allEdges = new Map<string, Edge[]>();
for (const file of files) allEdges.set(file, edgesOf(file));

const runtimeGraph = new Map<string, string[]>();
const fullGraph = new Map<string, string[]>();
for (const [file, edges] of allEdges) {
  runtimeGraph.set(
    file,
    edges.filter((e) => !e.typeOnly).map((e) => e.to)
  );
  fullGraph.set(
    file,
    edges.map((e) => e.to)
  );
}

const runtimeCycles = stronglyConnected(files, runtimeGraph);
const allCycles = stronglyConnected(files, fullGraph);
// A module on a ring in the full graph but not on one in the runtime graph is there because of a
// type edge — that is the whole definition of the type-only population.
const runtimeCycleMembers = new Set(runtimeCycles.flat());
const typeCycleModules = allCycles.flat().filter((file) => !runtimeCycleMembers.has(file)).length;
const typeCycleCount = allCycles.length - runtimeCycles.length;

function report(title: string, cycles: string[][]): void {
  if (cycles.length === 0) return;
  console.log(`\n  ${title}`);
  for (const cycle of cycles) {
    const members = verbose ? cycle : cycle.slice(0, 5);
    const more =
      cycle.length > members.length ? `\n      … +${cycle.length - members.length} more` : '';
    console.log(`    ${cycle.length} modules:\n      ${members.map(show).join('\n      ')}${more}`);
  }
}

console.log(`\nImport cycles in src/ — ${files.length} modules scanned`);
console.log(`  runtime cycles: ${runtimeCycles.length} (budget 0)`);
console.log(
  `  type-only cycles: ${typeCycleCount}, covering ${typeCycleModules} modules ` +
    `(baseline ${TYPE_CYCLE_MODULE_BASELINE})`
);

report(
  'Runtime cycles — a value import on the ring, so evaluation order decides correctness:',
  runtimeCycles
);
if (verbose) report('All cycles including type-only edges:', allCycles);

if (update) {
  const self = resolve('scripts/checks/import-cycles.ts');
  const source = readFileSync(self, 'utf8');
  const next = source.replace(
    /const TYPE_CYCLE_MODULE_BASELINE = \d+;/,
    `const TYPE_CYCLE_MODULE_BASELINE = ${typeCycleModules};`
  );
  if (next !== source) {
    writeFileSync(self, next);
    console.log(`\n  baseline updated to ${typeCycleModules}\n`);
  } else {
    console.log('\n  baseline already current\n');
  }
  process.exit(0);
}

const failures: string[] = [];
if (runtimeCycles.length > 0) {
  failures.push(
    `${runtimeCycles.length} runtime import cycle(s). Break the ring: move the shared value into a\n` +
      '    module both sides import, or make one edge `import type` / a dynamic `import()`.'
  );
}
if (typeCycleModules > TYPE_CYCLE_MODULE_BASELINE) {
  failures.push(
    `${typeCycleModules} modules sit in a type-only cycle, against a baseline of ` +
      `${TYPE_CYCLE_MODULE_BASELINE}.\n` +
      '    Run with --verbose to see them. A type cycle cannot break initialization, so this is a\n' +
      '    coupling gate: break the ring, or raise the baseline and say why in the commit.'
  );
}

if (failures.length > 0) {
  console.error('\nFAIL');
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error('');
  process.exit(1);
}

console.log('\nOK — no runtime cycles, and type-only cycles are at or below baseline.\n');
