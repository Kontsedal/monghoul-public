import { posix } from 'node:path';
import { ALIASES, CODE_FILE, resolveSpecifier, type World } from './specifiers';

/**
 * Repo paths written as text: in the wiki, the docs, the configs, and the strings and comments of
 * code. A path is rewritten in three forms: the full path from the repo root, the alias form, and
 * the short form from `src/renderer/` or `src/sidecar/`. A short form that could name two files,
 * or that cannot name the new place, is listed and left as it is.
 */

/** The folders a short form starts from. */
const SHORT_ROOTS = ['src/renderer/', 'src/sidecar/'];

/** One form of a moved path, and what it becomes; no `to` when the tool cannot place it. */
interface Rule {
  from: string;
  to: string | undefined;
  kind: 'full' | 'alias' | 'short';
  folder: boolean;
  /** The moved file or folder, from the repo root. */
  path: string;
}

export interface PathRules {
  rules: Map<string, Rule>;
  pattern: RegExp | undefined;
  /** The moves by base name, to tell a short path a reader wrote from an unrelated one. */
  byBaseName: Map<string, Array<[string, string]>>;
  pieces: RegExp | undefined;
}

export interface TextHit {
  /** The 1-based line in the rewritten text. */
  line: number;
  token: string;
  reason: string;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stripCode = (path: string) => path.replace(CODE_FILE, '');
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function aliasOf(path: string, prefer?: string): string | undefined {
  const order = prefer ? [prefer, ...Object.keys(ALIASES)] : Object.keys(ALIASES);
  for (const alias of order) {
    const folder = ALIASES[alias] ?? '';
    if (path.startsWith(folder)) return alias + path.slice(folder.length);
  }
  return undefined;
}

/** The rules for every form of each moved file and of each folder that moved whole. */
export function pathRules(
  moves: ReadonlyMap<string, string>,
  folderMoves: ReadonlyMap<string, string>,
  before: World
): PathRules {
  const rules = new Map<string, Rule>();
  const add = (rule: Rule) => {
    const known = rules.get(rule.from);
    // Two moved paths share a form: neither can be placed from it.
    if (known && known.to !== rule.to) known.to = undefined;
    else rules.set(rule.from, rule);
  };
  const forms = (from: string, to: string, folder: boolean) => {
    const strip = (path: string) => (folder ? path : stripCode(path));
    add({ from, to, kind: 'full', folder, path: from });
    if (!folder && CODE_FILE.test(from))
      add({ from: strip(from), to: strip(to), kind: 'full', folder, path: from });
    const alias = aliasOf(from);
    if (alias !== undefined) {
      const prefer = alias.slice(0, alias.indexOf('/') + 1);
      const aliasTo = aliasOf(to, prefer);
      add({ from: alias, to: aliasTo, kind: 'alias', folder, path: from });
      if (!folder && CODE_FILE.test(from)) {
        add({
          from: strip(alias),
          to: aliasTo === undefined ? undefined : strip(aliasTo),
          kind: 'alias',
          folder,
          path: from
        });
      }
    }
    for (const root of SHORT_ROOTS) {
      if (!from.startsWith(root)) continue;
      const short = from.slice(root.length);
      if (!short.includes('/')) continue;
      const elsewhere = [...SHORT_ROOTS.filter((each) => each !== root), '']
        .map((each) => each + short)
        .some((path) => before.files.has(path) || before.folders.has(path));
      const to2 = to.startsWith(root) && !elsewhere ? to.slice(root.length) : undefined;
      add({ from: short, to: to2, kind: 'short', folder, path: from });
    }
  };
  for (const [from, to] of folderMoves) forms(from, to, true);
  for (const [from, to] of moves) forms(from, to, false);

  const keys = [...rules.keys()].sort((a, b) => b.length - a.length).map(escapeRegex);
  // A path starts the text, follows a character that cannot be part of a path, follows `./`, or
  // follows a GitHub link's `blob/<ref>/`. It ends where a path character cannot follow.
  const pattern =
    keys.length === 0
      ? undefined
      : new RegExp(
          `(?:(?<![\\w@$.\\/-])(\\.\\/)?|(?<=\\/(?:blob|tree)\\/[\\w.-]+\\/))(${keys.join('|')})(?![\\w-]|\\.\\w)`,
          'g'
        );
  const byBaseName = new Map<string, Array<[string, string]>>();
  for (const [from, to] of moves) {
    for (const name of new Set([baseName(from), stripCode(baseName(from))])) {
      byBaseName.set(name, [...(byBaseName.get(name) ?? []), [from, to]]);
    }
  }
  const names = [...byBaseName.keys()].sort((a, b) => b.length - a.length).map(escapeRegex);
  const pieces =
    names.length === 0
      ? undefined
      : new RegExp(
          `(?<![\\w@$.\\/-])((?:\\.{1,2}\\/)*[\\w@$.-]+(?:\\/[\\w@$.-]+)*\\/(?:${names.join('|')}))(?![\\w\\/-]|\\.\\w)`,
          'g'
        );
  return { rules, pattern, byBaseName, pieces };
}

/** A range of the text that a rewrite leaves to the caller, with the text to put there. */
export interface Mask {
  start: number;
  end: number;
  replacement: string;
}

/** Whether a path token written in `file` names a file or folder of `world` in some form. */
function names(world: World, file: string, token: string): boolean {
  const asRelative = token.startsWith('.') ? token : `./${token}`;
  if (resolveSpecifier(world, file, asRelative)) return true;
  if (resolveSpecifier(world, file, token)) return true;
  return ['', ...SHORT_ROOTS].some((root) => {
    const path = root + token;
    return (
      world.files.has(path) ||
      world.folders.has(path) ||
      resolveSpecifier(world, 'x', `./${path}`) !== undefined
    );
  });
}

/**
 * The text with every moved path rewritten. Each mask's range is replaced by its text, and no
 * path inside a mask is touched. With `audit`, it also lists the forms it could not place, and each
 * path piece that ends in a moved file's name and names nothing after the move.
 */
export function rewriteText(
  text: string,
  rules: PathRules,
  masks: readonly Mask[] = [],
  audit?: { file: string; after: World }
): { text: string; count: number; hits: TextHit[] } {
  let out = '';
  let count = 0;
  const hitsAt: Array<{ at: number; token: string; reason: string }> = [];
  const segment = (part: string) => {
    if (!rules.pattern) return part;
    const base = out.length;
    let shift = 0;
    const result = part.replace(
      rules.pattern,
      (match, dot: string | undefined, key: string, offset: number) => {
        const rule = rules.rules.get(key);
        const next = part[offset + match.length];
        if (!rule || (next === '/' && !rule.folder)) return match;
        if (rule.to === undefined) {
          hitsAt.push({
            at: base + offset + shift,
            token: key,
            reason:
              rule.kind === 'short'
                ? 'a short path that could name another file'
                : 'no form fits the new place'
          });
          return match;
        }
        count += 1;
        const replacement = (dot ?? '') + rule.to;
        shift += replacement.length - match.length;
        return replacement;
      }
    );
    if (audit && rules.pieces) {
      for (const piece of result.matchAll(rules.pieces)) {
        const token = piece[1] ?? '';
        if (isUnplaced(rules, audit, token)) {
          hitsAt.push({ at: base + (piece.index ?? 0), token, reason: 'a part of a moved path' });
        }
      }
    }
    return result;
  };
  let at = 0;
  for (const mask of [...masks].sort((a, b) => a.start - b.start)) {
    out += segment(text.slice(at, mask.start));
    out += mask.replacement;
    at = mask.end;
  }
  out += segment(text.slice(at));
  const lineOf = (offset: number) => out.slice(0, offset).split('\n').length;
  const hits = hitsAt.map((hit) => ({
    line: lineOf(hit.at),
    token: hit.token,
    reason: hit.reason
  }));
  return { text: out, count, hits };
}

function isUnplaced(
  rules: PathRules,
  audit: { file: string; after: World },
  token: string
): boolean {
  const bare = token.replace(/^(\.\/)+/, '');
  const moves = rules.byBaseName.get(baseName(bare)) ?? [];
  const ends = (path: string) => path === bare || path.endsWith(`/${bare}`);
  const wasMoved = moves.some(([from, to]) => {
    const old = [from, stripCode(from), aliasOf(from) ?? '', stripCode(aliasOf(from) ?? '')];
    const now = [to, stripCode(to), aliasOf(to) ?? '', stripCode(aliasOf(to) ?? '')];
    return (
      old.some((each) => each !== '' && ends(each)) &&
      !now.some((each) => each !== '' && ends(each))
    );
  });
  return wasMoved && !names(audit.after, audit.file, bare);
}

/** Each full or alias form of a moved path in the text, for the check that none is left. */
export function oldPathsIn(text: string, rules: PathRules, after: World): TextHit[] {
  if (!rules.pattern) return [];
  const hits: TextHit[] = [];
  for (const match of text.matchAll(rules.pattern)) {
    const rule = rules.rules.get(match[2] ?? '');
    if (
      !rule ||
      rule.kind === 'short' ||
      after.files.has(rule.path) ||
      after.folders.has(rule.path)
    )
      continue;
    const next = text[(match.index ?? 0) + match[0].length];
    if (next === '/' && !rule.folder) continue;
    const line = text.slice(0, match.index).split('\n').length;
    hits.push({ line, token: match[2] ?? '', reason: 'names a moved path' });
  }
  return hits;
}

/** The folder of a path, `''` at the root. */
export const folderOf = (path: string) => {
  const folder = posix.dirname(path);
  return folder === '.' ? '' : folder;
};
