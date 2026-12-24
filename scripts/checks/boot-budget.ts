/**
 * The renderer's boot budget: how much JavaScript the webview must parse before it can
 * draw anything, asserted against a ceiling.
 *
 * Usage:
 *   bun run build:renderer && bun run scripts/checks/boot-budget.ts
 *   bun run scripts/checks/boot-budget.ts --verbose     # print every chunk in the entry closure
 *
 *
 * Boot cost is a property of the chunk graph, which review cannot see: stray static imports have
 * put megabytes of Monaco and ECharts in the entry before. A breach fails the build.
 *
 * Entry closure: the static imports of the entry chunk. Boot union: that plus the static closure of
 * every chunk the entry imports dynamically, since `main.tsx` awaits them all before render. It
 * counts both window branches, so it is an upper bound.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIST = resolve('out/renderer');
const INDEX_HTML = join(DIST, 'index.html');

/**
 * The entry closure ceiling; raising it is a decision (`.wiki/decisions/boot-critical-path.md`).
 */
const ENTRY_BUDGET_BYTES = 400 * 1024;

/**
 * Everything before a drawn shell, a little above the last measure. Code waiting for a user action
 * loads on first use (`.wiki/decisions/boot-critical-path.md`).
 */
const BOOT_UNION_BUDGET_BYTES = 2_660 * 1024;

/** Chunks that must never be on the boot path: features behind a user action. */
const FORBIDDEN_AT_BOOT = [
  /monaco/i,
  /echarts/i,
  /^editor-/,
  /^mongodbQuery-/,
  /prettier/i,
  // The SQL formatter loads when a draft is formatted.
  /sql-formatter/i
];

/**
 * The query tab's own static closure beyond boot, about 213 KB, sized at 600 KB so only a
 * megabyte-class dependency fails it. The fix is usually `@renderer/editor/lazy`.
 */
const TAB_OPEN_BUDGET_BYTES = 600 * 1024;

/*
 * No per-chunk ceiling: Monaco's core is over 4 MB and off the boot path. It cannot be split
 * without cycles (`.wiki/pitfalls/vite-monaco-optimize-chunk.md`), which the check below catches.
 */

const verbose = process.argv.includes('--verbose');

function kb(bytes: number): string {
  return `${(bytes / 1024).toFixed(0)} KB`;
}

/**
 * Static import specifiers: `from "./x"` and bare `import "./x"`. A dynamic `import("./x")` matches
 * neither, and `__vite__mapDeps` strings are ignored.
 */
function staticImportsOf(code: string): string[] {
  const found = new Set<string>();
  for (const m of code.matchAll(/\bfrom\s*["'](\.\/[^"']+)["']/g)) found.add(m[1]!);
  for (const m of code.matchAll(/\bimport\s*["'](\.\/[^"']+)["']/g)) found.add(m[1]!);
  return [...found];
}

function dynamicImportsOf(code: string): string[] {
  const found = new Set<string>();
  for (const m of code.matchAll(/\bimport\s*\(\s*["'](\.\/[^"']+)["']/g)) found.add(m[1]!);
  return [...found];
}

/**
 * Chunk groups in static-import cycles (Tarjan). A split Monaco core makes such cycles, and the
 * first editor mount then fails with `dt is not a constructor`.
 */
function circularChunkGroups(assetsDir: string): string[][] {
  const files = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  const known = new Set(files);
  const graph = new Map<string, string[]>();
  for (const f of files) {
    const deps = staticImportsOf(readFileSync(join(assetsDir, f), 'utf8'))
      .map((s) => s.replace(/^\.\//, ''))
      .filter((d) => known.has(d));
    graph.set(f, deps);
  }

  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];

  // Iterative, not recursive: monaco alone can emit ~100 chunks and a deep graph would blow the
  // stack on the very build this is meant to protect.
  const strongConnect = (root: string) => {
    const work: { node: string; i: number }[] = [{ node: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);

    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const deps = graph.get(frame.node) ?? [];
      if (frame.i < deps.length) {
        const next = deps[frame.i++]!;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter++);
          stack.push(next);
          onStack.add(next);
          work.push({ node: next, i: 0 });
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(next)!));
        }
      } else {
        work.pop();
        const parent = work[work.length - 1];
        if (parent) {
          low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
        }
        if (low.get(frame.node) === index.get(frame.node)) {
          const component: string[] = [];
          let popped: string;
          do {
            popped = stack.pop()!;
            onStack.delete(popped);
            component.push(popped);
          } while (popped !== frame.node);
          if (component.length > 1) cycles.push(component);
        }
      }
    }
  };

  for (const f of files) if (!index.has(f)) strongConnect(f);
  return cycles;
}

/** Transitive static closure of `entry`, as filename → size. */
function staticClosure(assetsDir: string, entry: string): Map<string, number> {
  const sizes = new Map<string, number>();
  const queue = [entry];
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (sizes.has(name)) continue;
    const file = join(assetsDir, name);
    if (!existsSync(file)) continue;
    sizes.set(name, statSync(file).size);
    if (!name.endsWith('.js')) continue;
    for (const spec of staticImportsOf(readFileSync(file, 'utf8'))) {
      queue.push(spec.replace(/^\.\//, ''));
    }
  }
  return sizes;
}

/** The shortest static-import chain from `from` to a matching chunk, so a failure says how. */
function whyReachable(assetsDir: string, from: string, pattern: RegExp): string[] | null {
  const seen = new Set([from]);
  const queue: string[][] = [[from]];
  while (queue.length > 0) {
    const path = queue.shift()!;
    const name = path[path.length - 1]!;
    if (path.length > 1 && pattern.test(name)) return path;
    const file = join(assetsDir, name);
    if (!existsSync(file) || !name.endsWith('.js')) continue;
    for (const spec of staticImportsOf(readFileSync(file, 'utf8'))) {
      const next = spec.replace(/^\.\//, '');
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([...path, next]);
    }
  }
  return null;
}

function main() {
  if (!existsSync(INDEX_HTML)) {
    console.error(`No build found at ${DIST}. Run \`bun run build:renderer\` first.`);
    process.exit(1);
  }

  const html = readFileSync(INDEX_HTML, 'utf8');
  const entryMatch = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/);
  if (!entryMatch) {
    console.error('Could not find the entry <script type="module"> in index.html.');
    process.exit(1);
  }
  const entryHref = entryMatch[1]!.replace(/^\.?\//, '');
  const assetsDir = join(DIST, entryHref.includes('/') ? entryHref.replace(/\/[^/]+$/, '') : '');
  const entryName = entryHref.split('/').pop()!;

  const closure = staticClosure(assetsDir, entryName);
  const entryTotal = [...closure.values()].reduce((a, b) => a + b, 0);

  // Stylesheets in <head> block the first paint just as hard as the entry chunk does.
  const blockingCss = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)]
    .map((m) => m[1]!.split('/').pop()!)
    .map((name) => {
      const f = join(assetsDir, name);
      return { name, size: existsSync(f) ? statSync(f).size : 0 };
    });
  const cssTotal = blockingCss.reduce((a, b) => a + b.size, 0);

  console.log('\nEntry static closure');
  console.log('─'.repeat(72));
  const sorted = [...closure.entries()].sort((a, b) => b[1] - a[1]);
  for (const [name, size] of verbose ? sorted : sorted.slice(0, 12)) {
    console.log(`  ${kb(size).padStart(9)}  ${name}`);
  }
  if (!verbose && sorted.length > 12) {
    console.log(`  ${`+${sorted.length - 12} more`.padStart(9)}  (--verbose to list)`);
  }
  console.log('─'.repeat(72));
  console.log(`  ${kb(entryTotal).padStart(9)}  TOTAL across ${closure.size} files`);
  console.log(
    `  ${kb(cssTotal).padStart(9)}  render-blocking CSS in <head> (${blockingCss.length})`
  );

  // The boot union: the entry plus every chunk it dynamically imports (each with its own static
  // closure). See the header — this is the model of time-to-shell.
  const entryCode = readFileSync(join(assetsDir, entryName), 'utf8');
  const union = new Map(closure);
  const perImport: { name: string; own: number }[] = [];
  for (const spec of dynamicImportsOf(entryCode)) {
    const name = spec.replace(/^\.\//, '');
    const sub = staticClosure(assetsDir, name);
    let own = 0;
    for (const [f, size] of sub) {
      if (!union.has(f)) own += size;
      union.set(f, size);
    }
    perImport.push({ name, own });
  }
  const unionTotal = [...union.values()].reduce((a, b) => a + b, 0);

  console.log('\nBoot union — entry + everything it dynamically imports at boot');
  console.log('─'.repeat(72));
  for (const d of perImport.sort((a, b) => b.own - a.own)) {
    console.log(`  ${kb(d.own).padStart(9)}  ${d.name}  (bytes it adds, first one to need them)`);
  }
  console.log('─'.repeat(72));
  console.log(`  ${kb(unionTotal).padStart(9)}  TOTAL across ${union.size} files`);
  if (verbose) {
    console.log('\n  every file on the boot path, largest first:');
    for (const [name, size] of [...union.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${kb(size).padStart(9)}  ${name}`);
    }
  }

  // The tab-open path: what a query tab must still fetch, after boot, before it can paint.
  // `mongodbQuery-*` is the chunk `tabContent`'s `lazy()` resolves to; if the grouping ever stops
  // naming it, say so rather than silently reporting 0 KB.
  const tabEntry = readdirSync(assetsDir).find((f) => /^mongodbQuery-.*\.js$/.test(f));
  const tabExtra = new Map<string, number>();
  if (tabEntry) {
    for (const [name, size] of staticClosure(assetsDir, tabEntry)) {
      if (!union.has(name)) tabExtra.set(name, size);
    }
  }
  const tabTotal = [...tabExtra.values()].reduce((a, b) => a + b, 0);

  console.log('\nTab-open path — the query tab beyond what boot already loaded');
  console.log('─'.repeat(72));
  for (const [name, size] of [...tabExtra.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${kb(size).padStart(9)}  ${name}`);
  }
  console.log('─'.repeat(72));
  console.log(`  ${kb(tabTotal).padStart(9)}  TOTAL across ${tabExtra.size} files`);

  const failures: string[] = [];

  if (!tabEntry) {
    failures.push(
      'No mongodbQuery-*.js chunk was emitted, so the tab-open budget measured nothing. The chunk ' +
        'grouping stopped naming it — a budget over chunk names is only as good as the names.'
    );
  } else if (tabTotal > TAB_OPEN_BUDGET_BYTES) {
    const chain =
      whyReachable(assetsDir, tabEntry, /monaco|echarts|prettier|sql-formatter|injected-types/) ??
      whyReachable(assetsDir, tabEntry, /./);
    failures.push(
      `Tab-open path is ${kb(tabTotal)}, over the ${kb(TAB_OPEN_BUDGET_BYTES)} budget. ` +
        'A result table is waiting on something it does not render — import from ' +
        '`@renderer/editor/lazy`, not the `@renderer/editor` barrel.' +
        (chain ? `\n      reached by: ${chain.join('\n               → ')}` : '')
    );
  }

  if (entryTotal > ENTRY_BUDGET_BYTES) {
    failures.push(
      `Entry static closure is ${kb(entryTotal)}, over the ${kb(ENTRY_BUDGET_BYTES)} budget. ` +
        'Something the shell does not need is reachable without an await.'
    );
  }

  if (unionTotal > BOOT_UNION_BUDGET_BYTES) {
    failures.push(
      `Boot union is ${kb(unionTotal)}, over the ${kb(BOOT_UNION_BUDGET_BYTES)} budget. ` +
        'Something on the path to a drawn shell should be waiting for a user action instead.'
    );
  }

  // Report one failure per forbidden PATTERN rather than per chunk: a single stray import can
  // pull 80 monaco-lang chunks in, and 80 identical failures bury the one fact that matters.
  for (const pattern of FORBIDDEN_AT_BOOT) {
    const hits = [...union.keys()].filter((name) => pattern.test(name));
    if (hits.length === 0) continue;
    const bytes = hits.reduce((a, n) => a + (union.get(n) ?? 0), 0);
    // Find the shortest chain from the entry, or from whichever boot import reaches it.
    let chain = whyReachable(assetsDir, entryName, pattern);
    if (!chain) {
      for (const spec of dynamicImportsOf(entryCode)) {
        const start = spec.replace(/^\.\//, '');
        chain = whyReachable(assetsDir, start, pattern);
        if (chain) break;
      }
    }
    failures.push(
      `${pattern} is on the boot path: ${hits.length} chunk(s), ${kb(bytes)}. ` +
        'It must sit behind a user action, not a boot-time import.' +
        (chain ? `\n      reached by: ${chain.join('\n               → ')}` : '')
    );
  }

  // Circular chunks are a correctness failure, not a size one — see `circularChunkGroups`.
  for (const cycle of circularChunkGroups(assetsDir)) {
    const shown = cycle.slice(0, 6).join(' → ');
    const more = cycle.length > 6 ? ` → … (+${cycle.length - 6} more)` : '';
    failures.push(
      `${cycle.length} chunks import each other in a cycle: ${shown}${more}\n` +
        '      An ESM cycle can read a binding before its initializer runs, which shows up at\n' +
        '      runtime as "X is not a constructor" the first time the code is used. Usually caused\n' +
        '      by splitting a mutually-dependent module graph — check for a `maxSize` on a group\n' +
        '      whose modules depend on each other.'
    );
  }

  if (failures.length > 0) {
    console.log(`\n${'━'.repeat(72)}`);
    for (const f of failures) console.error(`FAIL  ${f}`);
    console.log('━'.repeat(72));
    process.exit(1);
  }

  console.log(
    '\nOK — entry closure, tab-open path, forbidden chunks and cycles all within budget.\n'
  );
}

main();
