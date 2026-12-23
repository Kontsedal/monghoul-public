/**
 * `bun run wiki:style`: prose health. It enforces the writing rules in `AGENTS.md`, "How to write".
 * Opt-in only. No hook runs it, so it never blocks a commit.
 */
import { readFileSync } from 'node:fs';
import { listPages, parsePage, type WikiContext } from './wikiPages';

/** Clause-joining em dashes allowed per 1000 words of prose. */
const EM_DASH_PER_1000 = 3;
const MAX_SENTENCE_WORDS = 30;
const MAX_BRACKETS_PER_SENTENCE = 1;

/** Words that add force but no fact. */
const HEDGES =
  /\b(just|simply|actually|really|essentially|basically|genuinely|honestly|literally|truly|fundamentally|inherently|inevitably|arguably|notably|crucially|importantly|interestingly|effectively)\b/gi;

/** Sweeping claims. Allowed when the page says where it checked. */
const EXTREMES = /\b(always|never|every single|nobody|everyone|everybody)\b/gi;

/**
 * The claims a page with covers may make. Its covers name where it checked, and a stamp records
 * that someone re-read the page against them, so "always" and "never" there are not reported.
 */
const COVERED_CLAIMS = new Set(['always', 'never']);

/**
 * A sentence that starts with "Never" or "Always" is an instruction, not a claim, so there is no
 * place to name where it was checked.
 */
const INSTRUCTION = /^(?:\*\*)?(?:never|always)\b/i;

/**
 * A bracket that holds only code names, file names or a date cites where a fact lives. It is not an
 * aside, so it does not count toward the one bracket pair a sentence may have.
 */
const CITATION = /^\((?:CODE|FILE|\d{4}-\d{2}-\d{2})(?:(?:,\s*|\s+(?:and|or)\s+)(?:CODE|FILE))*\)$/;

/** Marks the start of a list item, which is always the start of a sentence. */
const ITEM = '\u0001';

const BANNED: [RegExp, string][] = [
  [/\b(it is|it's) worth (noting|mentioning)\b/gi, 'state the fact directly'],
  [/\bnote that\b/gi, 'state the fact directly'],
  [/\bhere('s| is) (the thing|what|why|how|the problem)\b/gi, 'throat-clearing; cut it'],
  [/\bthe (truth|reality) is\b/gi, 'throat-clearing; cut it'],
  [/\bthis matters because\b/gi, 'say what breaks instead'],
  [/\bin this (section|page) (we|you)\b/gi, 'the heading already says it'],
  [/\bnot (just|only|merely|simply)\b[^.\n]{0,60}?\bbut\b/gi, 'write "X and Y"'],
  [
    /\b(is|are|was|were)n't\b[^.\n]{0,60}?(,|\.)\s*(it'?s|it is|they'?re|that'?s)\b/gi,
    'say what it is; do not say what it is not first'
  ],
  [
    /\b(the (data|code|system|design|schema|architecture|decision)) (tells|says|wants|knows|decides|believes|cares)\b/gi,
    'name the function that does it'
  ],
  [
    /\b(leverage|robust|seamless|streamline|unpack|deep dive|landscape|holistic|paradigm|game.chang\w+)\b/gi,
    'use a plain word'
  ],
  // Marketing copy, from monghoul.com's own banned list. `unlock` and `harness` are on that list
  // and are deliberately absent here: a mutex unlocks and a test harness runs.
  [/\b(powerful|effortless|world.class|cutting.edge)\b/gi, 'delete it, or give the number'],
  [/\b(unleash|empower|elevate|revolutioni[sz]\w+)\b/gi, 'say what the reader can now do'],
  [/\b(delve|dive into|embark)\b/gi, 'use a plain word'],
  [/\bin today'?s [\w-]+ (world|landscape|era)\b/gi, 'delete the phrase']
];

/**
 * Reduce a page to the prose a reader reads, keeping every line number aligned.
 *
 * Each stripped construct is replaced by an empty line rather than removed, so a finding's line
 * number still points at the right line. A file name is not prose: a page that links to
 * `decisions/unreachable-else-arms-in-catch.md` must not be charged for words in that path.
 */
function toProse(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let inFrontmatter = lines[0]?.trim() === '---';
  let inFence = false;
  let inComment = false;

  for (const [i, raw] of lines.entries()) {
    if (inFrontmatter) {
      out.push('');
      if (i > 0 && raw.trim() === '---') inFrontmatter = false;
      continue;
    }
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      out.push('');
      continue;
    }
    if (inFence) {
      out.push('');
      continue;
    }
    if (inComment) {
      out.push('');
      if (raw.includes('-->')) inComment = false;
      continue;
    }
    if (raw.includes('<!--')) {
      inComment = !raw.includes('-->');
      out.push('');
      continue;
    }
    // A table row and a heading are labels, not sentences. Their dashes are not clause joins.
    if (/^\s*\|/.test(raw) || /^\s*#{1,6}\s/.test(raw)) {
      out.push('');
      continue;
    }
    let line = raw
      .replace(/`[^`\n]*`/g, 'CODE')
      // A link that starts a list item is its label, as a bold term is.
      .replace(/^(\s*(?:[-*+]|\d+\.)\s+)\[([^\]]*)\]\([^)\s]*\)\s+—\s+/, '$1LINK: ')
      .replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1')
      .replace(/\b[\w./-]+\.(md|tsx?|m?js|cjs|json|ya?ml|sh|html|css|rs|toml)\b/g, 'FILE');
    // A list label ("**Pricing** — …") uses its dash as a separator, not to join two clauses.
    // A list item ends the sentence before it, even when the item before has no full stop.
    const item = /^\s*(?:[-*+]|\d+\.)\s+/.test(line);
    line = line.replace(/^(\s*(?:[-*+]|\d+\.)\s+)/, '');
    line = line.replace(/^((?:\*\*[^*]+\*\*|CODE))\s+—\s+/, '$1: ');
    // A long quoted span is someone else's words. A short scare quote is the page's own voice.
    line = line.replace(/"[^"\n]{25,}"/g, 'QUOTE');
    out.push(item ? `${ITEM}${line}` : line);
  }
  return out.join('\n');
}

const ABBREV = /\b(e\.g|i\.e|etc|vs|cf|approx|Dr|Mr|Ms|no|No)\.$/;

/** Split prose into sentences, carrying each one's line number. */
function sentences(prose: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  let buffer = '';
  let startLine = 1;
  const lines = prose.split('\n');
  for (const [i, raw] of lines.entries()) {
    const item = raw.startsWith(ITEM);
    const line = item ? raw.slice(ITEM.length) : raw;
    if (item && buffer.trim()) {
      out.push({ text: buffer.trim(), line: startLine });
      buffer = '';
    }
    if (!line.trim()) {
      if (buffer.trim()) out.push({ text: buffer.trim(), line: startLine });
      buffer = '';
      continue;
    }
    if (!buffer.trim()) startLine = i + 1;
    for (const part of line.split(/(?<=[.!?](?:\*\*|\*|"|\))?)\s+/)) {
      buffer += (buffer && !buffer.endsWith(' ') ? ' ' : '') + part;
      // A full stop may sit inside bold or a quote, and a ratio such as 4.5:1 may end a sentence.
      // Only a bare number such as `1.` is a list marker, not an end.
      const end = part.trim().replace(/(?:\*\*|\*|"|\))$/, '');
      if (/[.!?]$/.test(end) && !ABBREV.test(end) && !/^\d+\.$/.test(end)) {
        out.push({ text: buffer.trim(), line: startLine });
        buffer = '';
        startLine = i + 1;
      }
    }
  }
  if (buffer.trim()) out.push({ text: buffer.trim(), line: startLine });
  return out;
}

interface Finding {
  line: number;
  kind: string;
  message: string;
}

/** Files that quote slop on purpose, so they light up the whole ruleset. */
const STYLE_SKIP = new Set(['code-smells.md']);

/** The findings of one page's text, its prose word count and its em-dash budget. */
export function styleText(text: string): { findings: Finding[]; words: number; budget: number } {
  const prose = toProse(text);
  const covered = (parsePage(text).fm?.covers.length ?? 0) > 0;
  const findings: Finding[] = [];
  const words = prose.replaceAll(ITEM, '').split(/\s+/).filter(Boolean).length;
  const budget = Math.floor((words / 1000) * EM_DASH_PER_1000);

  for (const { text, line } of sentences(prose)) {
    // An em dash that joins clauses has a word on each side.
    for (const _ of text.matchAll(/\S\s*—\s*\S/g)) {
      findings.push({ line, kind: 'em-dash', message: 'joins two clauses; use a full stop' });
    }
    const count = text.split(/\s+/).filter(Boolean).length;
    if (count > MAX_SENTENCE_WORDS) {
      findings.push({ line, kind: 'long-sentence', message: `${count} words; split it` });
    }
    const brackets = (text.match(/\([^)]*\)/g) ?? []).filter((b) => !CITATION.test(b));
    if (brackets.length > MAX_BRACKETS_PER_SENTENCE) {
      findings.push({ line, kind: 'stacked-brackets', message: 'one bracket pair per sentence' });
    }
    for (const m of text.matchAll(HEDGES)) {
      findings.push({ line, kind: 'hedge', message: `"${m[1]}"` });
    }
    const instruction = INSTRUCTION.exec(text);
    for (const m of text.matchAll(EXTREMES)) {
      if (instruction && m.index === instruction[0].length - m[0].length) continue;
      if (covered && COVERED_CLAIMS.has(m[1]!.toLowerCase())) continue;
      findings.push({ line, kind: 'lazy-extreme', message: `"${m[1]}" — say where you checked` });
    }
    // Code names joined by a slash name a family (`.wal` / `.shm`), not a choice in prose.
    for (const m of text.matchAll(/(\w+)\s+\/\s+(?=(\w+))/g)) {
      if (m[1] === 'CODE' && m[2] === 'CODE') continue;
      findings.push({ line, kind: 'slash-or', message: `"${m[0]}${m[2]}" — write "or"` });
    }
    for (const [re, fix] of BANNED) {
      for (const m of text.matchAll(re)) {
        findings.push({ line, kind: 'banned', message: `"${m[0]}" → ${fix}` });
      }
    }
  }
  return { findings, words, budget };
}

function styleFile(path: string): { findings: Finding[]; words: number; budget: number } {
  return styleText(readFileSync(path, 'utf8'));
}

export function runStyle(ctx: WikiContext, argv: string[]): number {
  const verbose = argv.includes('--verbose');
  // Filters are matched against the wiki-relative path, so accept both `decisions/` and the
  // `.wiki/decisions/` a shell tab-completes to.
  const only = argv
    .filter((a) => !a.startsWith('--'))
    .map((a) =>
      a
        .split('\\')
        .join('/')
        .replace(/^\.?\/?\.wiki\//, '')
    );
  const files = listPages(ctx).filter((p) => {
    const rel = p.rel;
    const base = rel.split('/').pop()!;
    if (p.kind === 'journal' || p.kind === 'template') return false;
    // A skipped catalogue is checked only when it is named on the command line.
    if (STYLE_SKIP.has(base) && !only.some((o) => rel.includes(o) || o === base)) return false;
    if (only.length && !only.some((o) => rel.includes(o))) return false;
    return true;
  });

  const kinds = new Map<string, number>();
  let total = 0;
  let failing = 0;
  let overBudget = 0;

  for (const file of files) {
    const rel = file.rel;
    const { findings, words, budget } = styleFile(file.abs);
    const dashes = findings.filter((f) => f.kind === 'em-dash');
    const over = dashes.length > budget;
    if (over) overBudget++;
    // An em dash inside the budget is allowed, so it is not reported as a finding.
    const reported = over ? findings : findings.filter((f) => f.kind !== 'em-dash');
    for (const f of reported) kinds.set(f.kind, (kinds.get(f.kind) ?? 0) + 1);
    total += reported.length;
    if (reported.length === 0) {
      if (verbose) console.log(`${rel}  clean`);
      continue;
    }
    failing++;
    const flag = over ? ' OVER' : '';
    console.log(`\n${rel}  (${words} words, em-dash ${dashes.length}/${budget}${flag})`);
    const shown = verbose ? reported : reported.slice(0, 12);
    for (const f of shown) {
      console.log(`  ${String(f.line).padStart(4)}  ${f.kind.padEnd(17)} ${f.message}`);
    }
    if (shown.length < reported.length) {
      console.log(`  … ${reported.length - shown.length} more (--verbose to see them)`);
    }
  }

  if (kinds.size > 0) {
    console.log('\nBy kind:');
    for (const [kind, n] of [...kinds].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${String(n).padStart(6)}  ${kind}`);
    }
  }
  console.log(
    `\nwiki-lint --style: ${files.length} pages — ${failing} with findings ` +
      `(${overBudget} over the em-dash budget), ${total} finding(s). ` +
      'See AGENTS.md, "How to write".'
  );
  return total > 0 ? 1 : 0;
}
