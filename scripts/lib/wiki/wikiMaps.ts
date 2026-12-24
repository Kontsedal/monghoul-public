/**
 * The maps under `.wiki/maps/`, and `bun run wiki:inbound`: which pages and maps link to a page.
 *
 * A map line is a list item that starts with a link: `- [query](../modules/query.md): the text`.
 * The link names one content page, and the text after it says what the page answers.
 */
import {
  exists,
  linkTargets,
  listPages,
  parsePage,
  readPage,
  resolveTarget,
  type WikiContext,
  wikiRel
} from './wikiPages';

export interface MapEntry {
  /** 1-based line number in the map. */
  line: number;
  target: string;
  /** The text after the link, without the `:` or dash that joins it. */
  text: string;
}

const ENTRY_RE = /^\s*[-*]\s+\[[^\]]*\]\(([^)\s#]+)(?:#[^)]*)?\)\s*(?:[:—–-]\s*)?(.*)$/;

export function mapEntries(text: string): MapEntry[] {
  const out: MapEntry[] = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    if (raw.trimStart().startsWith('```')) fenced = !fenced;
    if (fenced) return;
    const match = raw.match(ENTRY_RE);
    if (match) out.push({ line: i + 1, target: match[1]!, text: match[2]!.trim() });
  });
  return out;
}

export interface Inbound {
  page: string;
  /** Each page that links to it or names it in an edge, with the kind of that page. */
  from: { page: string; kind: string; how: string }[];
}

/** The pages, maps and the router that link to each of the given pages. */
export function inboundOf(ctx: WikiContext, wanted: string[]): Inbound[] {
  const pages = listPages(ctx);
  const result = wanted.map((page) => ({ page, from: [] as Inbound['from'] }));
  for (const page of pages) {
    if (page.kind === 'journal' || page.kind === 'template') continue;
    const text = readPage(page);
    const { fm, body } = parsePage(text);
    const refs = linkTargets(body).map((t) => ({ target: t, how: 'link' }));
    for (const edge of fm?.edges ?? [])
      refs.push({ target: edge.target, how: `edge ${edge.type}` });
    for (const { target, how } of refs) {
      const abs = resolveTarget(page, target);
      if (!exists(abs)) continue;
      const rel = wikiRel(ctx, abs);
      for (const entry of result) {
        if (entry.page === rel && rel !== page.rel) {
          entry.from.push({ page: page.rel, kind: page.kind, how });
        }
      }
    }
  }
  return result;
}

const toWikiRel = (arg: string) =>
  arg
    .split('\\')
    .join('/')
    .replace(/^\.\//, '')
    .replace(/^\.wiki\//, '');

/** `--inbound <page>…`: print who links to each page. */
export function runInbound(ctx: WikiContext, args: string[]): number {
  if (args.length === 0) {
    console.log('usage: bun run wiki:inbound -- <page>…  (a path under .wiki/, or relative to it)');
    return 2;
  }
  const known = new Set(listPages(ctx).map((p) => p.rel));
  const wanted = args.map(toWikiRel);
  const missing = wanted.filter((w) => !known.has(w));
  for (const page of missing) console.log(`${page}: no such page`);
  const order = { router: 0, map: 1, front: 2, content: 3, candidate: 4 } as Record<string, number>;
  for (const entry of inboundOf(
    ctx,
    wanted.filter((w) => known.has(w))
  )) {
    console.log(entry.page);
    if (entry.from.length === 0) console.log('  nothing links to it');
    const sorted = entry.from.sort(
      (a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.page.localeCompare(b.page)
    );
    for (const from of sorted) console.log(`  ${from.kind.padEnd(9)} ${from.page}  (${from.how})`);
  }
  return missing.length > 0 ? 2 : 0;
}
