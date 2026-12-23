/**
 * `bun run wiki:lint`: the audit of the whole wiki.
 *
 * A finding is BLOCKING when a contributor can fix it in the pull request that caused it: the
 * front matter does not read, a link or a cover names nothing, a page is in no map, a size cap is
 * crossed, a stamp names no blob, or the prose holds a date. A finding is ADVISORY when it asks for a judgement or for
 * work that is not the contributor's: an old date, a drifted cover, a long page, a page that no
 * other page links to. `--strict` makes advisory findings fail too.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blobHashes, isShallow, knownBlobs } from './wikiGit';
import { mapEntries } from './wikiMaps';
import {
  type Cover,
  exists,
  isFile,
  KEPT_BRANCH_FILES,
  linkTargets,
  listPages,
  type Page,
  type ParsedPage,
  parsePage,
  readPage,
  resolveTarget,
  type WikiContext,
  wikiRel
} from './wikiPages';

/** `last_verified` older than this many days is reported. See `.wiki/AGENTS.md`, "Why 180 days". */
export const DECAY_DAYS = 180;
/** The router must stay a page a reader takes in at one glance. */
export const ROUTER_MAX_BYTES = 8 * 1024;
export const MAP_MAX_BYTES = 12 * 1024;
/** A page over this size is on the split list. */
export const PAGE_SPLIT_BYTES = 40 * 1024;
/** The most characters a map line may spend after its link. */
export const MAP_LINE_CHARS = 110;

export type Rule =
  | 'front-matter'
  | 'broken-link'
  | 'missing-path'
  | 'missing-cover'
  | 'unknown-hash'
  | 'map-membership'
  | 'map-line'
  | 'size-cap'
  | 'decay'
  | 'drift'
  | 'unstamped'
  | 'large-page'
  | 'no-inbound'
  | 'range-past-end'
  | 'history'
  | 'long-map-line'
  | 'journal';

export interface Finding {
  rule: Rule;
  page: string;
  message: string;
}

export interface Drift {
  page: string;
  stamped: number;
  changed: string[];
}

export interface AuditResult {
  blocking: Finding[];
  advisory: Finding[];
  drifted: Drift[];
  /** Content pages by `type`. */
  types: Map<string, number>;
  pages: number;
  maps: number;
  largest: { page: string; bytes: number }[];
  shallow: boolean;
}

export interface AuditOptions {
  /** "Today", for the decay check. */
  now?: Date;
}

/**
 * Paths a page may name that are not in this repository. `src/query/`, `src/timing/` and
 * `src/unix/` belong to olas and node-kerberos, cited because `node_modules/` is not citable.
 * `src-tauri/binaries/` and `src-tauri/target/` exist only after a build. The rest are
 * placeholders in templates and examples.
 */
const FOREIGN_PREFIXES = [
  'src/query/types.ts',
  'src/query/client.ts',
  'src/query/use.ts',
  'src/query/entry.ts',
  'src/query/mutation.ts',
  'src/timing/',
  'src/unix/',
  'src/auth/',
  'src/path/',
  'src/renderer/Users/',
  'src/sidecar/telemetry/providers/',
  'src-tauri/binaries/',
  'src-tauri/target/'
];

const PATH_RE = /((?:src|tests|scripts|src-tauri)\/[\w./-]*[\w/])(?::(\d+)(?:-(\d+))?)?/g;

/** A citation into another repository, written `` `monghoul.com › src/lib/shots.ts` ``. */
const FOREIGN_REPO_RE = /[\w.-]+\s*›\s*$/;

const isForeign = (path: string) => FOREIGN_PREFIXES.some((p) => path.startsWith(p));

/** The kinds whose links are checked and counted. A journal and a template are not. */
const LINKING_KINDS = new Set(['content', 'candidate', 'router', 'map', 'front']);
/** The kinds that carry front matter and claims about the code. */
const CLAIM_KINDS = new Set(['content', 'candidate']);

export function audit(ctx: WikiContext, options: AuditOptions = {}): AuditResult {
  const now = (options.now ?? new Date()).getTime();
  const blocking: Finding[] = [];
  const advisory: Finding[] = [];
  const block = (rule: Rule, page: string, message: string) =>
    blocking.push({ rule, page, message });
  const advise = (rule: Rule, page: string, message: string) =>
    advisory.push({ rule, page, message });

  const pages = listPages(ctx);
  const byRel = new Map(pages.map((p) => [p.rel, p]));
  const parsed = new Map<string, ParsedPage>();
  const texts = new Map<string, string>();
  for (const page of pages) {
    const text = readPage(page);
    texts.set(page.rel, text);
    if (CLAIM_KINDS.has(page.kind)) parsed.set(page.rel, parsePage(text));
  }

  /** For each page, the content pages that link to it or name it in an edge. */
  const inbound = new Map<string, Set<string>>();
  for (const page of pages) {
    if (!LINKING_KINDS.has(page.kind)) continue;
    const body = parsed.get(page.rel)?.body ?? texts.get(page.rel)!;
    const targets = linkTargets(body).map((t) => ({ target: t, what: 'link' }));
    for (const edge of parsed.get(page.rel)?.fm?.edges ?? []) {
      targets.push({ target: edge.target, what: `edge ${edge.type}` });
    }
    for (const { target, what } of targets) {
      const abs = resolveTarget(page, target);
      if (!exists(abs)) {
        block('broken-link', page.rel, `${what} ${target} names nothing`);
        continue;
      }
      if (page.kind !== 'content') continue;
      const rel = wikiRel(ctx, abs);
      if (rel !== page.rel && byRel.has(rel)) {
        const set = inbound.get(rel) ?? new Set();
        set.add(page.rel);
        inbound.set(rel, set);
      }
    }
  }

  // Front matter, covers and source paths.
  const stamped: { page: string; cover: Cover }[] = [];
  for (const page of pages) {
    if (!CLAIM_KINDS.has(page.kind)) continue;
    const { fm, errors, body } = parsed.get(page.rel)!;
    if (!fm) {
      block('front-matter', page.rel, 'a content page needs front matter (see .wiki/AGENTS.md)');
      continue;
    }
    for (const error of errors) block('front-matter', page.rel, error);

    for (const cover of fm.covers) {
      if (!exists(join(ctx.root, cover.path))) {
        block('missing-cover', page.rel, `cover ${cover.path} names nothing`);
      } else if (cover.hash) stamped.push({ page: page.rel, cover });
      else if (!cover.path.endsWith('/')) {
        advise('unstamped', page.rel, `cover ${cover.path} has no stamp`);
      }
    }

    if (fm.lastVerified && page.kind === 'content') {
      const days = Math.floor((now - Date.parse(fm.lastVerified)) / 86_400_000);
      if (days > DECAY_DAYS) {
        advise('decay', page.rel, `last_verified ${fm.lastVerified} is ${days} days old`);
      }
    }

    checkSourcePaths(ctx, page, body, block, advise);
    for (const { line, what } of historyIn(body)) {
      block('history', page.rel, `body line ${line} holds ${what}: say what is true now`);
    }
  }

  // Stamps: made-up hashes and drift.
  const shallow = isShallow(ctx.root);
  const files = stamped.filter((s) => isFile(join(ctx.root, s.cover.path)));
  const current = blobHashes(
    ctx.root,
    files.map((s) => s.cover.path)
  );
  const known = knownBlobs(
    ctx.root,
    files.map((s) => s.cover.hash!)
  );
  const drift = new Map<string, Drift>();
  for (const { page, cover } of files) {
    const entry = drift.get(page) ?? { page, stamped: 0, changed: [] };
    drift.set(page, entry);
    entry.stamped++;
    if (current.get(cover.path)!.startsWith(cover.hash!)) continue;
    if (!known.has(cover.hash!)) {
      const message = `cover ${cover.path} @${cover.hash} names no blob in this repository`;
      // A shallow clone lacks the old blobs, so there the finding proves nothing.
      if (shallow) advise('unknown-hash', page, `${message} (shallow clone)`);
      else block('unknown-hash', page, message);
      continue;
    }
    entry.changed.push(cover.path);
  }
  const drifted = [...drift.values()]
    .filter((d) => d.changed.length > 0)
    .sort((a, b) => b.changed.length - a.changed.length || a.page.localeCompare(b.page));
  for (const d of drifted) {
    advise('drift', d.page, `${d.changed.length} of ${d.stamped} covers changed after the stamp`);
  }

  const listedIn = new Map<string, string[]>();
  const maps = pages.filter((p) => p.kind === 'map');
  for (const map of maps) {
    for (const entry of mapEntries(texts.get(map.rel)!)) {
      const abs = resolveTarget(map, entry.target);
      const rel = wikiRel(ctx, abs);
      const target = byRel.get(rel);
      if (!exists(abs)) continue; // reported as a broken link
      if (target?.kind !== 'content') {
        block('map-line', map.rel, `line ${entry.line} lists ${entry.target}, not a content page`);
        continue;
      }
      listedIn.set(rel, [...(listedIn.get(rel) ?? []), map.rel]);
      if (entry.text.length > MAP_LINE_CHARS) {
        advise(
          'long-map-line',
          map.rel,
          `line ${entry.line}: ${entry.text.length} characters after the link`
        );
      }
    }
  }
  const types = new Map<string, number>();
  const sizes: { page: string; bytes: number }[] = [];
  for (const page of pages) {
    const bytes = Buffer.byteLength(texts.get(page.rel)!);
    if (page.kind === 'router' && bytes > ROUTER_MAX_BYTES) {
      block('size-cap', page.rel, `${bytes} bytes, over the router cap of ${ROUTER_MAX_BYTES}`);
    }
    if (page.kind === 'map' && bytes > MAP_MAX_BYTES) {
      block('size-cap', page.rel, `${bytes} bytes, over the map cap of ${MAP_MAX_BYTES}`);
    }
    if (page.kind === 'journal' && !KEPT_BRANCH_FILES.has(page.rel)) {
      advise('journal', page.rel, 'a branch journal is removed in the last commit before merge');
    }
    if (page.kind !== 'content') continue;
    const type = parsed.get(page.rel)?.fm?.type ?? '?';
    types.set(type, (types.get(type) ?? 0) + 1);
    sizes.push({ page: page.rel, bytes });
    if (bytes > PAGE_SPLIT_BYTES) {
      advise('large-page', page.rel, `${Math.round(bytes / 1024)} KB: split it by subject`);
    }
    const lists = listedIn.get(page.rel) ?? [];
    if (lists.length === 0) block('map-membership', page.rel, 'in no map: add one line to a map');
    if (lists.length > 1) {
      block('map-membership', page.rel, `in ${lists.length} maps (${lists.join(', ')}): keep one`);
    }
    if (!inbound.has(page.rel)) {
      advise('no-inbound', page.rel, 'no other content page links to it');
    }
  }
  if (!byRel.has('index.md')) block('size-cap', 'index.md', 'the router index.md is missing');

  return {
    blocking,
    advisory,
    drifted,
    types,
    pages: sizes.length,
    maps: maps.length,
    largest: sizes.sort((a, b) => b.bytes - a.bytes).slice(0, 3),
    shallow
  };
}

/** The fields of a form that asks for a date: an open question and an accepted gap. */
const DATED_FIELD = /^\s*- \*\*(Asked|Date)\*\*/;
const DATE = /\b20\d\d-(0[1-9]|1[0-2])(-\d\d)?\b/;

/**
 * A date or struck-through text in the prose, which records how a page came to be. Git holds that.
 * Code is not prose, so a date in a code span or a fence is data.
 */
export function historyIn(body: string): { line: number; what: string }[] {
  const found: { line: number; what: string }[] = [];
  let inFence = false;
  for (const [i, raw] of body.split('\n').entries()) {
    if (/^\s*```/.test(raw)) inFence = !inFence;
    if (inFence || DATED_FIELD.test(raw)) continue;
    const line = raw.replace(/`[^`]*`/g, '').replace(/\]\([^)]*\)/g, ']');
    const date = DATE.exec(line)?.[0];
    if (date) found.push({ line: i + 1, what: `the date ${date}` });
    if (/~~\S/.test(line)) found.push({ line: i + 1, what: 'struck-through text' });
  }
  return found;
}

const lineCounts = new Map<string, number | null>();

function countLines(abs: string): number | null {
  if (!lineCounts.has(abs)) {
    lineCounts.set(abs, isFile(abs) ? readFileSync(abs, 'utf8').split('\n').length : null);
  }
  return lineCounts.get(abs)!;
}

/**
 * A source path named in the body must exist. A page that names a path that is meant to be gone
 * ("there is no `models/` folder any more") writes it without the `src/` prefix.
 */
function checkSourcePaths(
  ctx: WikiContext,
  page: Page,
  body: string,
  block: (rule: Rule, page: string, message: string) => void,
  advise: (rule: Rule, page: string, message: string) => void
) {
  const seen = new Set<string>();
  for (const match of body.matchAll(PATH_RE)) {
    const path = match[1]!.replace(/\.$/, '');
    if (isForeign(path) || FOREIGN_REPO_RE.test(body.slice(0, match.index))) continue;
    const cite = match[0]!;
    if (seen.has(cite)) continue;
    seen.add(cite);
    const abs = join(ctx.root, path);
    if (!exists(abs)) {
      block('missing-path', page.rel, `${cite} names nothing`);
      continue;
    }
    const high = Number(match[3] ?? match[2] ?? 0);
    const lines = high > 0 ? countLines(abs) : null;
    if (lines !== null && high > lines) {
      advise('range-past-end', page.rel, `${cite} is past the end of the file (${lines} lines)`);
    }
  }
}
