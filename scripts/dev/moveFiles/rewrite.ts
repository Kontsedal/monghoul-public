import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import {
  folderOf,
  type Mask,
  type PathRules,
  pathRules,
  rewriteText,
  type TextHit
} from './pathText';
import {
  ALIASES,
  CODE_FILE,
  findSpecifiers,
  resolveSpecifier,
  type World,
  worldOf,
  writeSpecifier
} from './specifiers';

/**
 * The edits a set of moves needs: every specifier whose target or importer moved, and every repo
 * path written as text. The edits are computed on the tree before the move and written after it.
 */

/** Files the tool never edits: history, recorded data, and the files pinned by a hash or a path. */
const NEVER_TOUCH = [
  /^release-logs\//,
  /^tests\/fixtures\//,
  /^CHANGELOG\.md$/,
  /^tests\/helpers\/v1Launch\.ts$/,
  /^scripts\/lib\/(v1StoreChild|v2StoreChild|sqliteSqlDump|v1StoreSeedData)\.ts$/
];

/** The folders whose code files the specifier pass reads; the root's config files too. */
const CODE_SCOPE = /^(src|tests|scripts|\.storybook)\/|^[^/]+$/;

const TEXT_FILE =
  /\.(md|mdx|json|jsonc|ya?ml|toml|xml|html|css|sh|ps1|txt|rs|ts|tsx|mts|cts|js|jsx|mjs|cjs)$|(^|\/)\.git(ignore|attributes)$/;

export const isFrozen = (path: string) => NEVER_TOUCH.some((pattern) => pattern.test(path));

/** Every file of the tree that git does not ignore, added or not, from the repo root. */
export function listFiles(root: string): string[] {
  return execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split('\0')
    .filter((path) => path !== '' && existsSync(join(root, path)));
}

export interface FileEdit {
  /** Where the file is after the move. */
  path: string;
  text: string;
  specifiers: number;
  paths: number;
}

export interface EditPlan {
  /** The new text of each file that changes, by its path before the move. */
  edits: Map<string, FileEdit>;
  /** Text forms and path pieces the tool could not place: `file:line: token (reason)`. */
  unplaced: string[];
  /** Aliases that had to become relative paths. */
  fellBack: string[];
  /** Moved files that build a path from their own place in a way the tool does not rewrite. */
  climbs: string[];
  /** A file the tool must not edit that names a moved file. */
  frozen: string[];
  /** Specifiers of a moved file that resolve to nothing, so the tool left them as they are. */
  unresolved: string[];
  rules: PathRules;
}

const hitLines = (file: string, hits: TextHit[]) =>
  hits.map((hit) => `${file}:${hit.line}: ${hit.token} (${hit.reason})`);

/** The new path of a moved file, or of a file in a folder that moved whole. */
export function mapperOf(
  moves: ReadonlyMap<string, string>,
  folderMoves: ReadonlyMap<string, string>
) {
  return (path: string): string => {
    const moved = moves.get(path);
    if (moved !== undefined) return moved;
    for (const [from, to] of folderMoves) {
      if (path === from) return to;
      if (path.startsWith(`${from}/`)) return to + path.slice(from.length);
    }
    return path;
  };
}

/** The masks of a code file's specifiers, each written for the tree after the move. */
function specifierMasks(
  file: string,
  text: string,
  before: World,
  mapPath: (path: string) => string,
  fellBack: string[] = [],
  unresolved: string[] = []
): { masks: Mask[]; changed: number; climbs: number } {
  const masks: Mask[] = [];
  let changed = 0;
  let climbs = 0;
  const importer = mapPath(file);
  for (const specifier of findSpecifiers(file, text)) {
    if (specifier.kind === 'climb' || specifier.kind === 'url') climbs += 1;
    const target = resolveSpecifier(before, file, specifier.value);
    const local =
      specifier.value.startsWith('.') ||
      Object.keys(ALIASES).some((alias) => specifier.value.startsWith(alias));
    if (!target && local && importer !== file) unresolved.push(`${file}: ${specifier.value}`);
    let replacement = specifier.value;
    if (target) {
      const path = mapPath(target.path);
      if (path !== target.path || importer !== file) {
        const written = writeSpecifier(target, path, importer);
        if (written.fellBack) fellBack.push(`${file}: ${specifier.value} → ${written.value}`);
        replacement = written.value;
      }
    }
    if (replacement !== specifier.value) changed += 1;
    masks.push({ start: specifier.start, end: specifier.end, replacement });
  }
  return { masks, changed, climbs };
}

export function planEdits(
  files: readonly string[],
  moves: ReadonlyMap<string, string>,
  folderMoves: ReadonlyMap<string, string>,
  readText: (path: string) => string
): EditPlan {
  const before = worldOf(files);
  const mapPath = mapperOf(moves, folderMoves);
  const after = worldOf(files.map(mapPath));
  const rules = pathRules(moves, folderMoves, before);
  const plan: EditPlan = {
    edits: new Map(),
    unplaced: [],
    fellBack: [],
    climbs: [],
    frozen: [],
    unresolved: [],
    rules
  };
  for (const file of files) {
    if (!TEXT_FILE.test(file)) continue;
    const text = readText(file);
    const isCode = CODE_FILE.test(file) && CODE_SCOPE.test(file);
    if (isFrozen(file)) {
      if (moves.has(file)) plan.frozen.push(`${file}: the tool must not move it`);
      if (isCode && !file.startsWith('tests/fixtures/')) {
        for (const specifier of findSpecifiers(file, text)) {
          const target = resolveSpecifier(before, file, specifier.value);
          if (target && mapPath(target.path) !== target.path) {
            plan.frozen.push(`${file}: imports ${target.path}, which moves`);
          }
        }
      }
      continue;
    }
    const masked = isCode
      ? specifierMasks(file, text, before, mapPath, plan.fellBack, plan.unresolved)
      : undefined;
    const newPath = mapPath(file);
    const rewritten = rewriteText(text, rules, masked?.masks, { file: newPath, after });
    plan.unplaced.push(...hitLines(file, rewritten.hits));
    if (isCode && newPath !== file) {
      const uses = text.match(/import\.meta\.(dir|dirname|url)\b|__dirname/g)?.length ?? 0;
      if (uses > (masked?.climbs ?? 0)) {
        plan.climbs.push(`${file}: builds a path from its own place; check each one by hand`);
      }
    }
    if (rewritten.text !== text) {
      plan.edits.set(file, {
        path: newPath,
        text: rewritten.text,
        specifiers: masked?.changed ?? 0,
        paths: rewritten.count
      });
    }
  }
  return plan;
}

/** Remove a folder and its parents while they are empty, up to the repo root. */
function removeEmpty(root: string, folder: string) {
  for (let at = folder; at !== ''; at = folderOf(at)) {
    const full = join(root, at);
    if (!existsSync(full) || readdirSync(full).length > 0) return;
    rmdirSync(full);
  }
}

/**
 * Move the files and write the edits. With `git`, a tracked file moves with `git mv` and each
 * edited file is staged; without it, staging is left to the caller (`git add -A`).
 */
export function applyMoves(
  root: string,
  moves: ReadonlyMap<string, string>,
  plan: EditPlan,
  git: boolean
): void {
  const tracked = git
    ? new Set(
        execFileSync('git', ['ls-files', '-z'], {
          cwd: root,
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024
        })
          .split('\0')
          .filter(Boolean)
      )
    : new Set<string>();
  for (const [from, to] of moves) {
    mkdirSync(join(root, folderOf(to)), { recursive: true });
    if (tracked.has(from)) execFileSync('git', ['mv', from, to], { cwd: root });
    else renameSync(join(root, from), join(root, to));
  }
  for (const from of new Set([...moves.keys()].map(folderOf))) removeEmpty(root, from);
  for (const edit of plan.edits.values()) writeFileSync(join(root, edit.path), edit.text);
  const edited = [...plan.edits.values()].map((edit) => edit.path);
  // In batches, so that no command line grows past what Windows allows.
  for (let at = 0; git && at < edited.length; at += 100) {
    execFileSync('git', ['add', '--', ...edited.slice(at, at + 100)], { cwd: root });
  }
}

/** Read a file of the tree as text. */
export const reader = (root: string) => (path: string) => readFileSync(join(root, path), 'utf8');
