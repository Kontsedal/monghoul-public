/**
 * `bun run wiki:for` and `bun run wiki:stamp`: the two questions an editor has. Which pages say
 * something about this source file, and how to record that a page was checked against the code.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { blobHashes, knownBlobs } from './wikiGit';
import {
  exists,
  isFile,
  listPages,
  parseCover,
  parsePage,
  readPage,
  type WikiContext,
  wikiRel
} from './wikiPages';

/** Hex digits `wiki:stamp` writes. 12 digits of a blob hash do not collide in one repository. */
export const STAMP_DIGITS = 12;

const repoPath = (arg: string) => arg.split('\\').join('/').replace(/^\.\//, '');

/** `--for <source path>…`: the pages whose covers hold the file, or a file under the directory. */
export function runFor(ctx: WikiContext, args: string[]): number {
  if (args.length === 0) {
    console.log('usage: bun run wiki:for -- <source path>…');
    return 2;
  }
  const covers = listPages(ctx)
    .filter((p) => p.kind === 'content' || p.kind === 'candidate')
    .map((page) => {
      const { fm } = parsePage(readPage(page));
      return {
        rel: page.rel,
        title: fm?.title ?? '',
        paths: (fm?.covers ?? []).map((c) => c.path)
      };
    });
  let found = 0;
  for (const arg of args.map(repoPath)) {
    const dir = `${arg.replace(/\/$/, '')}/`;
    // A page that names the file, or a file under the directory asked for, comes first. A cover
    // may also be a directory, written with its last slash: it covers each file under it, and the
    // longest such directory is the closest page. A page that covers all of `src/sidecar/` says
    // little of one file, so a directory of under three parts is left out.
    const hits = covers.filter((c) => c.paths.some((p) => p === arg || p.startsWith(dir)));
    const named = new Set(hits.map((h) => h.rel));
    const parents = covers
      .map((c) => ({
        ...c,
        parent: c.paths
          .filter((p) => p.endsWith('/') && arg.startsWith(p) && p.split('/').length > 3)
          .sort((x, y) => y.length - x.length)[0]
      }))
      .filter((c) => c.parent !== undefined && !named.has(c.rel))
      .sort((x, y) => y.parent!.length - x.parent!.length);
    console.log(arg);
    if (hits.length + parents.length === 0) console.log('  no page covers it');
    for (const hit of hits) console.log(`  .wiki/${hit.rel}  ${hit.title}`);
    for (const hit of parents) console.log(`  .wiki/${hit.rel}  (covers ${hit.parent})`);
    found += hits.length + parents.length;
  }
  return found > 0 ? 0 : 1;
}

const COVERS_KEY = /^covers:\s*$/;
const ANY_KEY = /^[a-z_]+:/;
const COVER_LINE = /^(\s+-\s+)(.*?)\s*$/;

/**
 * Rewrite each cover line of a front matter block. `rewrite` gets the parsed cover and answers the
 * new item text, or `null` to keep the line.
 */
function mapCoverLines(
  head: string,
  rewrite: (cover: { path: string; hash?: string }) => string | null
): { head: string; errors: string[] } {
  let inCovers = false;
  const errors: string[] = [];
  const lines = head.split('\n').map((raw) => {
    if (COVERS_KEY.test(raw)) {
      inCovers = true;
      return raw;
    }
    if (ANY_KEY.test(raw)) inCovers = false;
    const item = inCovers ? raw.match(COVER_LINE) : null;
    if (!item) return raw;
    const cover = parseCover(item[2]!);
    if (typeof cover === 'string') {
      errors.push(cover);
      return raw;
    }
    const next = rewrite(cover);
    return next === null ? raw : `${item[1]}${next}`;
  });
  return { head: lines.join('\n'), errors };
}

function splitHead(text: string): { head: string; rest: string } | null {
  const end = text.indexOf('\n---', 4);
  if (!text.startsWith('---') || end < 0) return null;
  return { head: text.slice(0, end), rest: text.slice(end) };
}

/**
 * `--stamp <page>…`: write the hash of each covered file as it is on disk, and set
 * `last_verified` to today. A stamp says "someone checked this page against these files", so run
 * it only after that check. A directory cover keeps no hash.
 */
export function runStamp(ctx: WikiContext, args: string[], today = isoDate(new Date())): number {
  if (args.length === 0) {
    console.log('usage: bun run wiki:stamp -- <page>…  (a path under .wiki/, or relative to it)');
    console.log('       bun run wiki:stamp -- --clear-unknown');
    return 2;
  }
  let failed = 0;
  for (const arg of args.map(repoPath)) {
    const page = [join(ctx.root, arg), join(ctx.wiki, arg)].find((p) => isFile(p));
    if (!page) {
      console.log(`${arg}: no such page`);
      failed++;
      continue;
    }
    const text = readFileSync(page, 'utf8');
    const parts = splitHead(text);
    if (!parts) {
      console.log(`${arg}: no front matter`);
      failed++;
      continue;
    }
    const { fm } = parsePage(text);
    const files = (fm?.covers ?? [])
      .map((c) => c.path)
      .filter((p) => !p.endsWith('/') && isFile(join(ctx.root, p)));
    const missing = (fm?.covers ?? []).map((c) => c.path).filter((p) => !exists(join(ctx.root, p)));
    const hashes = blobHashes(ctx.root, files);
    const { head, errors } = mapCoverLines(parts.head, (cover) => {
      const hash = hashes.get(cover.path);
      return hash ? `${cover.path} @${hash.slice(0, STAMP_DIGITS)}` : null;
    });
    if (errors.length > 0 || missing.length > 0) {
      console.log(`${wikiRel(ctx, page)}: not stamped`);
      for (const error of errors) console.log(`  ${error}`);
      for (const path of missing) console.log(`  cover ${path} names nothing`);
      failed++;
      continue;
    }
    const dated = /^last_verified:.*$/m.test(head)
      ? head.replace(/^last_verified:.*$/m, `last_verified: ${today}`)
      : `${head}\nlast_verified: ${today}`;
    writeFileSync(page, dated + parts.rest);
    console.log(`${wikiRel(ctx, page)}: ${hashes.size} cover(s) stamped, last_verified ${today}`);
  }
  return failed > 0 ? 1 : 0;
}

/**
 * `--stamp --clear-unknown`: remove each stamp that names no blob in this repository, and leave
 * the bare path. Run it after a history rewrite or a fresh start of the history, where the old
 * blobs a drifted stamp names are gone. A bare path is an honest state: the page is not checked
 * against the file as it is now. `last_verified` stays as it is.
 */
export function clearUnknownStamps(ctx: WikiContext): number {
  const pages = listPages(ctx).filter((p) => p.kind === 'content' || p.kind === 'candidate');
  const hashes = pages.flatMap((p) =>
    (parsePage(readPage(p)).fm?.covers ?? []).map((c) => c.hash ?? '')
  );
  const known = knownBlobs(
    ctx.root,
    hashes.filter((h) => h !== '')
  );
  let cleared = 0;
  for (const page of pages) {
    const text = readPage(page);
    const parts = splitHead(text);
    if (!parts) continue;
    let count = 0;
    const { head } = mapCoverLines(parts.head, (cover) => {
      if (!cover.hash || known.has(cover.hash)) return null;
      count++;
      return cover.path;
    });
    if (count === 0) continue;
    writeFileSync(page.abs, head + parts.rest);
    console.log(`${page.rel}: ${count} stamp(s) cleared`);
    cleared += count;
  }
  console.log(`${cleared} stamp(s) named no blob and were cleared`);
  return 0;
}

/** The local calendar date, `YYYY-MM-DD`. A UTC date is a day off near midnight. */
export const isoDate = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');
