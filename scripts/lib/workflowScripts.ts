/**
 * What a workflow's `run:` scripts execute, for the rule that keeps dependency code out of a job
 * that holds a write or OIDC token. A package install runs code from the registry, and a Bun
 * script can reach `node_modules` through a bare import, or fetch the package itself when the
 * checkout has no `node_modules` (Bun's auto-install).
 */
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

/** Commands that install or fetch packages and run their code. */
export const INSTALL_COMMANDS: readonly { name: string; pattern: RegExp }[] = [
  {
    name: 'bun install, add or x',
    pattern: /\bbun\s+(?:-\S+\s+)*(?:install|i|add|x|update|link)\b/
  },
  { name: 'bunx', pattern: /\bbunx\b/ },
  { name: 'npm install, ci or exec', pattern: /\bnpm\s+(?:-\S+\s+)*(?:install|i|ci|add|exec|x)\b/ },
  { name: 'npx', pattern: /\b(?:npx|pnpx)\b/ },
  {
    name: 'pnpm install, add or dlx',
    pattern: /\bpnpm\s+(?:-\S+\s+)*(?:install|i|add|dlx|exec)\b/
  },
  { name: 'yarn', pattern: /\byarn\b/ },
  { name: 'cargo install', pattern: /\bcargo\s+(?:\+\S+\s+)?install\b/ },
  { name: 'pip install', pattern: /\bpip3?\s+install\b|\bpython3?\s+-m\s+pip\s+install\b/ },
  { name: 'go install', pattern: /\bgo\s+install\b/ }
];

/** One `bun` command in a script: its flags and what it runs. */
export type BunCommand = { text: string; flags: string[]; target: string };

const unquote = (word: string) => word.replace(/^['"]|['"]$/g, '');

/** The `bun` commands in a shell script, except the install forms `INSTALL_COMMANDS` catches. */
export function bunCommands(script: string): BunCommand[] {
  const commands: BunCommand[] = [];
  for (const match of script.matchAll(
    /(?:^|[\s;&|(`])bun(?=[\s;&|)`]|$)((?:[ \t]+[^\n;&|)`]*)?)/gm
  )) {
    const words = (match[1] ?? '').trim().split(/\s+/).filter(Boolean).map(unquote);
    const flags: string[] = [];
    let i = 0;
    while (i < words.length && words[i]?.startsWith('-')) flags.push(words[i++] as string);
    if (words[i] === 'run') {
      i++;
      while (i < words.length && words[i]?.startsWith('-')) flags.push(words[i++] as string);
    }
    const target = words[i] ?? '';
    if (/^(?:install|i|add|x|update|link)$/.test(target)) continue;
    commands.push({ text: `bun${match[1] ?? ''}`.trim(), flags, target });
  }
  return commands;
}

const BUILTINS = new Set(builtinModules);

/** A specifier that Bun or Node provides with no package. */
export const isBuiltin = (spec: string) =>
  spec.startsWith('node:') || spec === 'bun' || spec.startsWith('bun:') || BUILTINS.has(spec);

const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '/index.ts', '/index.js'];

function resolveLocal(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const ext of EXTENSIONS) {
    const path = base + ext;
    if (existsSync(path) && !path.endsWith('/') && /\.[cm]?[jt]sx?$/.test(path)) return path;
  }
  return null;
}

/** The specifiers a file loads at run time. An `import type` statement loads nothing. */
export function specifiersOf(source: string): string[] {
  const found: string[] = [];
  const statements =
    /\b(?:import|export)\s+(type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?['"]([^'"\n]+)['"]/g;
  for (const m of source.matchAll(statements)) if (!m[1]) found.push(m[2] as string);
  for (const m of source.matchAll(/\b(?:import|require)\(\s*['"]([^'"\n]+)['"]\s*\)/g)) {
    found.push(m[1] as string);
  }
  if (/\bimport\(\s*(?!['"])/.test(source)) found.push('(an import with a computed name)');
  return found;
}

/**
 * The imports of a file and of every repository file it imports, that are neither repository
 * files nor built-ins. Empty means the file runs with no `node_modules`. Paths are relative to
 * `root`.
 */
export function externalImports(root: string, file: string): string[] {
  const outside = new Set<string>();
  const seen = new Set<string>();
  const queue = [resolve(root, file)];
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (seen.has(path)) continue;
    seen.add(path);
    if (!existsSync(path)) {
      outside.add(`${relative(root, path)} (missing)`);
      continue;
    }
    const here = relative(root, path).split('\\').join('/');
    for (const spec of specifiersOf(readFileSync(path, 'utf8'))) {
      if (isBuiltin(spec)) continue;
      if (spec.startsWith('.')) {
        const local = resolveLocal(path, spec);
        if (local) queue.push(local);
        else outside.add(`${here}: ${spec} (not found)`);
        continue;
      }
      outside.add(`${here}: ${spec}`);
    }
  }
  return [...outside].sort();
}

/** The repository root, for a caller that passes none. */
export const REPO_ROOT = join(import.meta.dir, '..', '..');
