/**
 * What the modes of `scripts/checks/wiki-lint.ts` share: where the wiki is, what kind of file each page
 * is, and how the front matter of a page reads.
 *
 * Every function takes a `WikiContext`, so a test can point the tooling at a small wiki in a
 * temporary folder instead of the real one.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export interface WikiContext {
  /** The repository root. Cover paths and source paths are relative to it. */
  root: string;
  /** The `.wiki/` folder inside the root. */
  wiki: string;
}

export function wikiContext(root: string = process.cwd()): WikiContext {
  const abs = resolve(root);
  return { root: abs, wiki: join(abs, '.wiki') };
}

/**
 * What a file in the wiki is. The kind decides which checks apply.
 *
 * - `content`: a page with front matter that says something about the code. It is in one map.
 * - `candidate`: a content page under `candidates/` that nobody has confirmed. It is in no map.
 * - `router`: `index.md`, the first page a reader opens.
 * - `map`: a page under `maps/` that lists the content pages of one area.
 * - `front`: a page about the wiki itself (`README.md`, `AGENTS.md`, `misses.md`,
 *   `maps/README.md`). It has no front matter.
 * - `journal`: a file under `branches/`. A journal lives on its branch and is not wiki content.
 * - `template`: a file whose name starts with `_`. It is a file to copy.
 */
export type PageKind =
  'content' | 'candidate' | 'router' | 'map' | 'front' | 'journal' | 'template';

const FRONT_PAGES = new Set(['README.md', 'AGENTS.md', 'misses.md', 'maps/README.md']);

/** The two files of `branches/` that stay on `main`. Any other file there is a journal. */
export const KEPT_BRANCH_FILES = new Set(['branches/README.md', 'branches/_template.md']);

export function pageKind(rel: string): PageKind {
  const base = rel.split('/').pop() ?? rel;
  if (rel.startsWith('branches/')) return 'journal';
  if (base.startsWith('_')) return 'template';
  if (rel === 'index.md') return 'router';
  if (FRONT_PAGES.has(rel)) return 'front';
  if (rel.startsWith('maps/')) return 'map';
  if (rel.startsWith('candidates/')) return 'candidate';
  return 'content';
}

export interface Page {
  /** Wiki-relative, with forward slashes: `modules/query.md`. */
  rel: string;
  abs: string;
  kind: PageKind;
}

/** Every `.md` file under the wiki, sorted by path. */
export function listPages(ctx: WikiContext): Page[] {
  const out: Page[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) visit(abs);
      else if (entry.name.endsWith('.md')) {
        const rel = wikiRel(ctx, abs);
        out.push({ rel, abs, kind: pageKind(rel) });
      }
    }
  };
  visit(ctx.wiki);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** Wiki-relative, forward-slashed: the form maps and `edges` are written in. */
export const wikiRel = (ctx: WikiContext, abs: string) =>
  relative(ctx.wiki, abs).split('\\').join('/');

export function exists(abs: string): boolean {
  try {
    statSync(abs.replace(/[/\\]$/, ''));
    return true;
  } catch {
    return false;
  }
}

export function isFile(abs: string): boolean {
  try {
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

export const readPage = (page: Page) => readFileSync(page.abs, 'utf8');

export const PAGE_TYPES = new Set([
  'overview',
  'glossary',
  'module',
  'entity',
  'flow',
  'decision',
  'pitfall',
  'guide'
]);

export const CONFIDENCE = new Set(['high', 'medium', 'candidate']);

export const EDGE_TYPES = new Set([
  'uses',
  'part-of',
  'tested-by',
  'supersedes',
  'contradicts',
  'documented-in',
  'related'
]);

const KEYS = new Set(['title', 'type', 'covers', 'edges', 'last_verified', 'confidence']);
const REQUIRED = ['title', 'type', 'last_verified', 'confidence'] as const;

export interface Cover {
  /** The repository-relative path. A directory ends with `/`. */
  path: string;
  /** The stamped blob hash prefix, when the cover has one. */
  hash?: string;
}

export interface Edge {
  type: string;
  target: string;
}

export interface FrontMatter {
  title?: string;
  type?: string;
  lastVerified?: string;
  confidence?: string;
  covers: Cover[];
  edges: Edge[];
}

export interface ParsedPage {
  /** `null` when the page has no front matter block. */
  fm: FrontMatter | null;
  /** Each reason the block cannot be read, or holds a value outside the schema. */
  errors: string[];
  /** The text after the front matter. */
  body: string;
}

/** `src/sidecar/api.ts @7c7e24863b01`: the one cover form. A directory carries no hash. */
const COVER_RE = /^(\S+?)(?:\s+@([0-9a-f]{8,40}))?$/;
const EDGE_RE = /^\{\s*type:\s*([\w-]+)\s*,\s*target:\s*([^}\s]+)\s*\}$/;

/**
 * Read one cover line, the text after `- `. A line range and the old `path:` block are refused
 * with a message that says what to write instead.
 */
export function parseCover(item: string): Cover | string {
  const text = item.trim();
  if (/^path:\s/.test(text)) {
    return `cover "${text}" uses the block form, which is gone: write \`- <path>\` and run wiki:stamp`;
  }
  if (/:\d+(?:-\d+)?(?:\s|$)/.test(text)) {
    return `cover "${text}" has a line range, which is gone: write \`- <path>\` and run wiki:stamp`;
  }
  const match = text.match(COVER_RE);
  if (!match) return `cover "${text}" is not \`<path>\` or \`<path> @<hash>\``;
  const [, path, hash] = match;
  if (hash && path!.endsWith('/')) return `cover "${text}" is a directory, which takes no hash`;
  return hash ? { path: path!, hash } : { path: path! };
}

const unquote = (value: string) => value.replace(/^(["'])(.*)\1$/, '$2');

/** Split a page into its front matter and body, and check the block against the schema. */
export function parsePage(text: string): ParsedPage {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { fm: null, errors: [], body: text };
  const body = text.slice(match[0].length);
  const fm: FrontMatter = { covers: [], edges: [] };
  const errors: string[] = [];
  const seen = new Set<string>();
  let list: 'covers' | 'edges' | null = null;

  match[1]!.split(/\r?\n/).forEach((raw, i) => {
    const where = `front matter line ${i + 2}`;
    if (!raw.trim() || /^\s*#/.test(raw)) return;
    const item = raw.match(/^\s+-\s+(.*)$/);
    if (item) {
      if (list === 'covers') {
        const cover = parseCover(item[1]!);
        if (typeof cover === 'string') errors.push(cover);
        else fm.covers.push(cover);
      } else if (list === 'edges') {
        const edge = item[1]!.trim().match(EDGE_RE);
        if (!edge) errors.push(`${where}: an edge is \`{type: <type>, target: <page>}\``);
        else if (!EDGE_TYPES.has(edge[1]!))
          errors.push(`edge type \`${edge[1]}\` is not in the schema`);
        else fm.edges.push({ type: edge[1]!, target: edge[2]! });
      } else errors.push(`${where}: a list item outside \`covers\` or \`edges\``);
      return;
    }
    const pair = raw.match(/^([a-z_]+):\s*(.*)$/);
    if (!pair) {
      errors.push(`${where}: cannot read "${raw.trim()}"`);
      return;
    }
    const [, key, value] = pair as unknown as [string, string, string];
    list = null;
    if (!KEYS.has(key)) {
      errors.push(`${where}: \`${key}\` is not a front matter key`);
      return;
    }
    if (seen.has(key)) errors.push(`${where}: \`${key}\` appears twice`);
    seen.add(key);
    if (key === 'covers' || key === 'edges') {
      if (value === '') list = key;
      else if (value !== '[]') errors.push(`${where}: \`${key}\` is a list, one item a line`);
      return;
    }
    const v = unquote(value.trim());
    if (key === 'title') fm.title = v;
    else if (key === 'type') fm.type = v;
    else if (key === 'confidence') fm.confidence = v;
    else if (key === 'last_verified') fm.lastVerified = v;
  });

  for (const key of REQUIRED) {
    if (!seen.has(key)) errors.push(`front matter has no \`${key}\``);
  }
  if (fm.type !== undefined && !PAGE_TYPES.has(fm.type)) {
    errors.push(`type \`${fm.type}\` is not in the schema`);
  }
  if (fm.confidence !== undefined && !CONFIDENCE.has(fm.confidence)) {
    errors.push(`confidence \`${fm.confidence}\` is not high, medium or candidate`);
  }
  if (fm.lastVerified !== undefined && !isDate(fm.lastVerified)) {
    errors.push(`last_verified \`${fm.lastVerified}\` is not a YYYY-MM-DD date`);
  }
  return { fm, errors, body };
}

function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}

const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;

/**
 * Markdown inside a code span is not markdown. A page that quotes a regex such as `[a](b)` in
 * backticks does not link anywhere, and a fenced block that holds an example link does not
 * either.
 */
export function stripCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

/** The local link targets of a text, without the `#anchor`. Web and mail links are left out. */
export function linkTargets(text: string): string[] {
  const out: string[] = [];
  for (const match of stripCode(text).matchAll(LINK_RE)) {
    const target = match[1]!;
    if (/^[a-z][a-z+.-]*:/i.test(target) || target.startsWith('#')) continue;
    const clean = target.split('#')[0]!;
    if (clean) out.push(clean);
  }
  return out;
}

/** The absolute path a link or edge target of a page names. */
export const resolveTarget = (page: Page, target: string) => resolve(page.abs, '..', target);
