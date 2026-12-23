/**
 * Caps a function at 300 lines of code. A blank line and a line that holds only a comment do not
 * count. Every other line does, JSX and template text included.
 *
 * Biome has a rule of this kind, but it counts syntax tokens and so misses most lines of JSX: a
 * component of 390 lines passed it. This check reads each file through the parser Vite ships (oxc)
 * and counts the lines a reader sees.
 *
 * It covers the TypeScript and JavaScript under `src/`, `scripts/` and `.storybook/`. Tests and
 * stories are out of scope, for the reasons in `.wiki/decisions/no-source-file-over-800-lines.md`.
 *
 * An `EXEMPT` entry that no longer matches a function over the limit is itself reported, so the
 * list cannot rot.
 *
 * Run: `bun run lint:functionsize`
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseSync } from 'vite';

export const LIMIT = 300;

const ROOTS = ['src', 'scripts', '.storybook'];

/** Functions whose length is data, as `path#name`, each with its reason. */
export const EXEMPT: Record<string, string> = {
  'src/sidecar/platform/storage/schemaSql.ts#createTables':
    'one SQL text that lists the tables of a new store, with no branch in it'
};

export interface LongFunction {
  /** The path from the repository root, with `/`. */
  file: string;
  /** The function's own name, or the name it is assigned to, or `(anonymous)`. */
  name: string;
  /** The line the function starts on. */
  line: number;
  /** Its lines of code. */
  lines: number;
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

interface Node {
  type: string;
  start: number;
  end: number;
  // The fields that name a function, by their ESTree names.
  id?: unknown;
  key?: unknown;
  /** A string on an identifier, a node on a JSX attribute. */
  name?: unknown;
  [field: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

const identifier = (value: unknown): string | undefined =>
  isNode(value) && typeof value.name === 'string' ? value.name : undefined;

/** The functions of `text` that hold more than `limit` lines of code. */
export function longFunctions(file: string, text: string, limit = LIMIT): LongFunction[] {
  const parsed = parseSync(file, text);
  if (parsed.errors.length > 0) throw new Error(`${file} does not parse`);
  const chars = text.split('');
  for (const comment of parsed.comments) {
    for (let i = comment.start; i < comment.end; i++) if (chars[i] !== '\n') chars[i] = ' ';
  }
  // `codeBefore[n]` is how many of the first n lines hold code.
  const codeBefore = [0];
  const lineStarts: number[] = [];
  let at = 0;
  for (const line of chars.join('').split('\n')) {
    lineStarts.push(at);
    at += line.length + 1;
    codeBefore.push((codeBefore.at(-1) ?? 0) + (line.trim() === '' ? 0 : 1));
  }
  /** The 1-based line of an offset. */
  const lineOf = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if ((lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };

  const found: LongFunction[] = [];
  const visit = (node: Node, outerName: string | undefined): void => {
    if (FUNCTIONS.has(node.type)) {
      const line = lineOf(node.start);
      const lines = (codeBefore[lineOf(node.end - 1)] ?? 0) - (codeBefore[line - 1] ?? 0);
      const name = identifier(node.id) ?? outerName ?? '(anonymous)';
      if (lines > limit) found.push({ file, name, line, lines });
    }
    // A name reaches the function through a call such as `memo(…)`, but not through a body.
    const named = identifier(node.id) ?? identifier(node.key);
    const passed = named ?? (node.type === 'CallExpression' ? outerName : undefined);
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isNode(child)) visit(child, passed);
      }
    }
  };
  visit(parsed.program as unknown as Node, undefined);
  return found;
}

/** What to report: each function over the limit that is not exempt, and each stale exemption. */
export function problemsOf(
  found: readonly LongFunction[],
  exempt: Readonly<Record<string, string>> = EXEMPT
): string[] {
  const keyOf = (each: LongFunction) => `${each.file}#${each.name}`;
  const keys = new Set(found.map(keyOf));
  return [
    ...found
      .filter((each) => !(keyOf(each) in exempt))
      .sort((a, b) => b.lines - a.lines)
      .map((each) => `${each.file}:${each.line}  ${each.name}: ${each.lines} lines`),
    ...Object.keys(exempt)
      .filter((key) => !keys.has(key))
      .map((key) => `${key}: exempt, but no function over ${LIMIT} lines has that name. Drop it.`)
  ];
}

/** The source files under `root`, as paths from it. */
export function sourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== '__tests__' && entry !== 'node_modules') walk(path);
      } else if (/\.(tsx?|m?js)$/.test(entry) && !/\.(d\.ts|stories\.tsx)$/.test(entry)) {
        files.push(relative(root, path).replaceAll('\\', '/'));
      }
    }
  };
  for (const each of ROOTS) walk(join(root, each));
  return files;
}

export function main(): number {
  const root = resolve(import.meta.dir, '..', '..');
  const files = sourceFiles(root);
  const found = files.flatMap((file) =>
    longFunctions(file, readFileSync(join(root, file), 'utf8'))
  );
  const problems = problemsOf(found);
  for (const problem of problems) console.log(problem);
  console.log(
    problems.length === 0
      ? `function-size-lint: clean. ${files.length} files, no function over ${LIMIT} lines.`
      : `function-size-lint: ${problems.length} finding(s). Split on a seam, as ` +
          '.wiki/decisions/no-source-file-over-800-lines.md says.'
  );
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main());
