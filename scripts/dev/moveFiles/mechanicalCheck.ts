import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Mask, oldPathsIn, type PathRules, pathRules, rewriteText } from './pathText';
import { isFrozen, listFiles, mapperOf } from './rewrite';
import {
  CODE_FILE,
  findSpecifiers,
  type Node,
  parseCode,
  resolveSpecifier,
  type World,
  worldOf
} from './specifiers';

/**
 * The proof that a change only moved files. It compares a base revision with the working tree:
 * - A code file, at both ends, is transpiled with `Bun.Transpiler`, which drops comments and types.
 *   Before that, each specifier is replaced by the repo path it resolves to, the old side's mapped
 *   through the renames, and the old side's path strings are rewritten as the tool rewrites them.
 *   The import statements are sorted, so a new import order does not count. The hashes must match.
 * - Any other text file must equal the old text with its moved paths rewritten.
 * - No text file may still name a moved path.
 */

export interface CheckResult {
  renamed: number;
  checked: number;
  exceptions: string[];
  dangling: string[];
}

const git = (root: string, args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The renames and edits between `base` and the working tree, from `git diff -M`. */
function changesSince(root: string, base: string) {
  const parts = git(root, ['diff', '-M', '--name-status', '-z', base]).split('\0');
  const renames = new Map<string, string>();
  const edited: string[] = [];
  const added: string[] = [];
  const deleted: string[] = [];
  for (let at = 0; at < parts.length - 1; ) {
    const status = parts[at] ?? '';
    if (status.startsWith('R') || status.startsWith('C')) {
      renames.set(parts[at + 1] ?? '', parts[at + 2] ?? '');
      at += 3;
      continue;
    }
    const path = parts[at + 1] ?? '';
    if (status === 'A') added.push(path);
    else if (status === 'D') deleted.push(path);
    else edited.push(path);
    at += 2;
  }
  // Git pairs a small file whose imports changed a lot as a deletion and an addition; no file is
  // renamed in a move, so a unique base name pairs them.
  const byName = (paths: string[]) => {
    const found = new Map<string, string[]>();
    for (const path of paths)
      found.set(baseName(path), [...(found.get(baseName(path)) ?? []), path]);
    return found;
  };
  const addedByName = byName(added);
  for (const [name, gone] of byName(deleted)) {
    const came = addedByName.get(name);
    if (gone.length === 1 && came?.length === 1) {
      renames.set(gone[0] ?? '', came[0] ?? '');
      added.splice(added.indexOf(came[0] ?? ''), 1);
      deleted.splice(deleted.indexOf(gone[0] ?? ''), 1);
    }
  }
  return { renames, edited, added, deleted };
}

const loaderOf = (path: string) =>
  path.endsWith('.tsx')
    ? 'tsx'
    : path.endsWith('.jsx')
      ? 'jsx'
      : /\.[mc]?js$/.test(path)
        ? 'js'
        : 'ts';

/** The code with each run of import and re-export statements sorted, one statement a line. */
function sortedImports(code: string): string {
  const { program } = parseCode('x.js', code);
  const lines: string[] = [];
  let run: string[] = [];
  const flush = () => {
    lines.push(...run.sort());
    run = [];
  };
  for (const statement of program.body as Node[]) {
    const text = code.slice(statement.start, statement.end);
    const sortable =
      (statement.type === 'ImportDeclaration' && statement.specifiers!.length > 0) ||
      statement.type === 'ExportAllDeclaration' ||
      (statement.type === 'ExportNamedDeclaration' && statement.source);
    if (sortable) run.push(text);
    else {
      flush();
      lines.push(text);
    }
  }
  flush();
  return lines.join('\n');
}

/** The hash of a code file's meaning: specifiers as repo paths, no comments, no types. */
function codeHash(
  file: string,
  text: string,
  world: World,
  mapPath: (path: string) => string,
  rules: PathRules
): string {
  const masks: Mask[] = findSpecifiers(file, text).map((specifier) => {
    const target = resolveSpecifier(world, file, specifier.value);
    const replacement = target ? `\u0001${mapPath(target.path)}${target.query}` : specifier.value;
    return { start: specifier.start, end: specifier.end, replacement };
  });
  const canonical = rewriteText(text, rules, masks).text;
  const code = new Bun.Transpiler({ loader: loaderOf(file), minifyWhitespace: true }).transformSync(
    canonical
  );
  return createHash('sha256').update(sortedImports(code)).digest('hex');
}

const TEXT =
  /\.(md|mdx|json|jsonc|ya?ml|toml|xml|html|css|sh|ps1|txt|rs)$|(^|\/)\.git(ignore|attributes)$/;

export function checkMechanical(root: string, base: string): CheckResult {
  const result: CheckResult = { renamed: 0, checked: 0, exceptions: [], dangling: [] };
  for (const path of git(root, ['ls-files', '-o', '--exclude-standard', '-z']).split('\0')) {
    if (path !== '') result.exceptions.push(`${path}: not added to git; run git add -A first`);
  }
  const { renames, edited, added, deleted } = changesSince(root, base);
  result.renamed = renames.size;
  for (const path of added) result.exceptions.push(`${path}: added`);
  for (const path of deleted) result.exceptions.push(`${path}: deleted`);
  const before = worldOf(
    git(root, ['ls-tree', '-r', '-z', '--name-only', base]).split('\0').filter(Boolean)
  );
  const files = listFiles(root);
  const after = worldOf(files);
  const mapPath = mapperOf(renames, new Map());
  const rules = pathRules(renames, new Map(), before);
  const none = pathRules(new Map(), new Map(), after);
  const pairs: Array<[string, string]> = [
    ...renames,
    ...edited.map((path): [string, string] => [path, path])
  ];
  for (const [from, to] of pairs) {
    result.checked += 1;
    const oldBytes = execFileSync('git', ['show', `${base}:${from}`], {
      cwd: root,
      maxBuffer: 256 * 1024 * 1024
    });
    const newBytes = readFileSync(join(root, to));
    if (oldBytes.equals(newBytes)) continue;
    const label = from === to ? to : `${from} → ${to}`;
    if (isFrozen(from) || isFrozen(to)) {
      result.exceptions.push(`${label}: a file the tool never edits changed`);
      continue;
    }
    const oldText = oldBytes.toString('utf8');
    const newText = newBytes.toString('utf8');
    try {
      if (CODE_FILE.test(to)) {
        const was = codeHash(from, oldText, before, mapPath, rules);
        const now = codeHash(to, newText, after, (path) => path, none);
        if (was !== now) result.exceptions.push(`${label}: the code changed beyond its paths`);
      } else if (TEXT.test(to)) {
        if (rewriteText(oldText, rules).text !== newText) {
          result.exceptions.push(`${label}: the text changed beyond its paths`);
        }
      } else {
        result.exceptions.push(`${label}: a file that is not text changed`);
      }
    } catch (error) {
      result.exceptions.push(`${label}: ${(error as Error).message}`);
    }
  }
  for (const file of files) {
    if (isFrozen(file) || !(CODE_FILE.test(file) || TEXT.test(file))) continue;
    for (const hit of oldPathsIn(readFileSync(join(root, file), 'utf8'), rules, after)) {
      result.dangling.push(`${file}:${hit.line}: ${hit.token}`);
    }
  }
  return result;
}
