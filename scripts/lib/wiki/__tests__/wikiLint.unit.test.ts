import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { audit, type Rule } from '../wikiAudit';
import { clearUnknownStamps, isoDate, runFor, runStamp } from '../wikiCovers';
import { inboundOf, mapEntries, runInbound } from '../wikiMaps';
import { pageKind, parseCover, parsePage, wikiContext } from '../wikiPages';
import { report } from '../wikiReport';

/**
 * The wiki tooling against a small wiki in a temporary git repository. Each case starts from a
 * clean fixture, breaks one thing, and checks that exactly the expected rule reports it.
 */

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const git = (root: string, args: string[]) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=wiki',
      '-c',
      'user.email=wiki@example.com',
      '-c',
      'core.autocrlf=false',
      ...args
    ],
    { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();

function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const hashOf = (root: string, path: string) => git(root, ['hash-object', path]).slice(0, 12);

const page = (title: string, extra = '', body = '') =>
  `---\ntitle: ${title}\ntype: module\n${extra}last_verified: 2026-12-01\nconfidence: high\n---\n# ${title}\n\n${body}\n`;

const ROUTER = '# Router\n\n- [Code](maps/code.md)\n';
const MAP =
  '# Code\n\n- [a](../modules/a.md): what does a.ts hold?\n- [b](../modules/b.md): b.ts\n';

/** A clean wiki: two content pages, one map, the router, and two committed source files. */
function build(): string {
  const root = mkdtempSync(join(tmpdir(), 'wiki-lint-'));
  made.push(root);
  git(root, ['init', '-q']);
  write(root, {
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export const b = 2;\n',
    '.wiki/README.md': '# The wiki\n\nStart at [the router](index.md).\n',
    '.wiki/index.md': ROUTER,
    '.wiki/maps/code.md': MAP,
    '.wiki/branches/README.md': '# Journals\n',
    '.wiki/branches/_template.md': '# {{BRANCH}}\n'
  });
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'source']);
  write(root, {
    '.wiki/modules/a.md': page(
      'A',
      `covers:\n  - src/a.ts @${hashOf(root, 'src/a.ts')}\n  - src/\n`,
      'See [b](b.md) and `src/a.ts:1`.'
    ),
    '.wiki/modules/b.md': page(
      'B',
      `covers:\n  - src/b.ts @${hashOf(root, 'src/b.ts')}\nedges:\n  - {type: uses, target: a.md}\n`
    )
  });
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'wiki']);
  return root;
}

let template: string | undefined;

/** A fresh copy of the clean wiki. Building the repository once keeps the suite fast. */
function fixture(): string {
  template ??= build();
  const root = mkdtempSync(join(tmpdir(), 'wiki-lint-'));
  made.push(root);
  cpSync(template, root, { recursive: true });
  return root;
}

const NOW = new Date('2026-12-19T12:00:00Z');
const run = (root: string) => audit(wikiContext(root), { now: NOW });
const rules = (findings: { rule: Rule }[]) => [...new Set(findings.map((f) => f.rule))].sort();

describe('the clean fixture', () => {
  it('has no blocking and no advisory finding', () => {
    const result = run(fixture());
    expect(result.blocking).toEqual([]);
    expect(result.advisory).toEqual([]);
    expect(result.pages).toBe(2);
    expect(result.maps).toBe(1);
    expect(result.types.get('module')).toBe(2);
  });
});

describe('blocking rules', () => {
  const cases: [string, Record<string, string>, Rule][] = [
    ['a content page with no front matter', { '.wiki/modules/a.md': '# A\n' }, 'front-matter'],
    [
      'an unreadable front matter line',
      { '.wiki/modules/a.md': page('A', 'this is not yaml\n') },
      'front-matter'
    ],
    [
      'a type outside the schema',
      { '.wiki/modules/a.md': page('A').replace('type: module', 'type: essay') },
      'front-matter'
    ],
    [
      'a confidence outside the schema',
      { '.wiki/modules/a.md': page('A').replace('confidence: high', 'confidence: sure') },
      'front-matter'
    ],
    [
      'an edge type outside the schema',
      { '.wiki/modules/a.md': page('A', 'edges:\n  - {type: likes, target: b.md}\n') },
      'front-matter'
    ],
    ['an unknown key', { '.wiki/modules/a.md': page('A', 'owner: me\n') }, 'front-matter'],
    [
      'a missing required key',
      { '.wiki/modules/a.md': page('A').replace('confidence: high\n', '') },
      'front-matter'
    ],
    [
      'a date that is not a date',
      { '.wiki/modules/a.md': page('A').replace('2026-12-01', 'yesterday') },
      'front-matter'
    ],
    [
      'a body link to nothing',
      { '.wiki/modules/a.md': page('A', '', 'See [gone](gone.md).') },
      'broken-link'
    ],
    [
      'an edge to nothing',
      { '.wiki/modules/a.md': page('A', 'edges:\n  - {type: uses, target: gone.md}\n') },
      'broken-link'
    ],
    [
      'a source path that names nothing',
      { '.wiki/modules/a.md': page('A', '', 'It lives in `src/gone.ts`.') },
      'missing-path'
    ],
    [
      'a cover that names nothing',
      { '.wiki/modules/a.md': page('A', 'covers:\n  - src/gone.ts\n') },
      'missing-cover'
    ],
    [
      'a cover with a line range',
      { '.wiki/modules/a.md': page('A', 'covers:\n  - src/a.ts:1-2\n') },
      'front-matter'
    ],
    [
      'a cover in the block form',
      { '.wiki/modules/a.md': page('A', 'covers:\n  - path: src/a.ts\n') },
      'front-matter'
    ],
    [
      'a made-up hash',
      { '.wiki/modules/a.md': page('A', 'covers:\n  - src/a.ts @0123456789ab\n') },
      'unknown-hash'
    ],
    ['a content page in no map', { '.wiki/modules/c.md': page('C') }, 'map-membership'],
    [
      'a content page in two maps',
      { '.wiki/maps/more.md': '# More\n\n- [a](../modules/a.md): again\n' },
      'map-membership'
    ],
    [
      'a map line that links to nothing',
      { '.wiki/maps/code.md': `${MAP}- [c](../modules/c.md): gone\n` },
      'broken-link'
    ],
    [
      'a map line that lists a page that is not content',
      { '.wiki/maps/code.md': `${MAP}- [r](../README.md): no\n` },
      'map-line'
    ],
    [
      'a date in the prose',
      { '.wiki/modules/a.md': page('A', '', '[b](b.md) The list has 2026-01-02 in it.') },
      'history'
    ],
    [
      'struck-through text',
      { '.wiki/modules/a.md': page('A', '', '[b](b.md) ~~old~~') },
      'history'
    ],
    ['a router over 8 KB', { '.wiki/index.md': `${ROUTER}${'x'.repeat(8 * 1024)}\n` }, 'size-cap'],
    ['a map over 12 KB', { '.wiki/maps/code.md': `${MAP}${'x'.repeat(12 * 1024)}\n` }, 'size-cap']
  ];
  for (const [name, files, rule] of cases) {
    it(`reports ${name} as ${rule}`, () => {
      const root = fixture();
      write(root, files);
      const result = run(root);
      expect(rules(result.blocking)).toEqual([rule]);
    });
  }

  it('takes a date in code, in a link target and in a dated field', () => {
    const root = fixture();
    const body = '[b](b.md) `2026-01-02`\n```\n2026-01-02\n```\n- **Asked**: 2026-01-02.';
    write(root, { '.wiki/modules/a.md': page('A', '', body) });
    expect(run(root).blocking).toEqual([]);
  });

  it('says what to write instead of a dropped cover form', () => {
    const root = fixture();
    write(root, {
      '.wiki/modules/a.md': page('A', 'covers:\n  - src/a.ts:1-2\n  - path: src/b.ts\n')
    });
    const messages = run(root).blocking.map((f) => f.message);
    expect(messages).toContain(
      'cover "src/a.ts:1-2" has a line range, which is gone: write `- <path>` and run wiki:stamp'
    );
    expect(messages).toContain(
      'cover "path: src/b.ts" uses the block form, which is gone: write `- <path>` and run wiki:stamp'
    );
  });
});

describe('advisory rules', () => {
  it('reports a drifted cover and does not block on it', () => {
    const root = fixture();
    write(root, { 'src/a.ts': 'export const a = 3;\n' });
    const result = run(root);
    expect(result.blocking).toEqual([]);
    expect(rules(result.advisory)).toEqual(['drift']);
    expect(result.drifted).toEqual([{ page: 'modules/a.md', stamped: 1, changed: ['src/a.ts'] }]);
  });

  it('reports last_verified past 180 days, and not at 180', () => {
    const root = fixture();
    write(root, {
      '.wiki/modules/a.md': page('A').replace('2026-12-01', '2026-06-21'),
      '.wiki/modules/b.md': page('B', 'edges:\n  - {type: uses, target: a.md}\n').replace(
        '2026-12-01',
        '2026-06-22'
      )
    });
    const decayed = run(root).advisory.filter((f) => f.rule === 'decay');
    expect(decayed.map((f) => f.page)).toEqual(['modules/a.md']);
  });

  const cases: [string, Record<string, string>, Rule][] = [
    [
      'an unstamped cover',
      { '.wiki/modules/a.md': page('A', 'covers:\n  - src/a.ts\n', '[b](b.md)') },
      'unstamped'
    ],
    [
      'a page over 40 KB',
      { '.wiki/modules/a.md': page('A', '', `[b](b.md)\n${'y'.repeat(41 * 1024)}`) },
      'large-page'
    ],
    ['a page no other page links to', { '.wiki/modules/b.md': page('B') }, 'no-inbound'],
    [
      'a line range past the end of the file',
      { '.wiki/modules/a.md': page('A', '', '[b](b.md) `src/a.ts:40-50`') },
      'range-past-end'
    ],
    [
      'a map line over 110 characters',
      { '.wiki/maps/code.md': MAP.replace('b.ts', 'b'.repeat(111)) },
      'long-map-line'
    ],
    ['a branch journal', { '.wiki/branches/feat-x.md': '# feat/x\n' }, 'journal']
  ];
  for (const [name, files, rule] of cases) {
    it(`reports ${name} as ${rule}, and nothing blocks`, () => {
      const root = fixture();
      write(root, files);
      const result = run(root);
      expect(result.blocking).toEqual([]);
      expect(rules(result.advisory)).toEqual([rule]);
    });
  }
});

describe('the exit code', () => {
  let log: ReturnType<typeof spyOn>;
  beforeEach(() => {
    log = spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  it('is 0 on advisory findings, and 1 under --strict', () => {
    const root = fixture();
    write(root, { '.wiki/branches/feat-x.md': '# feat/x\n' });
    const result = run(root);
    expect(report(result, [])).toBe(0);
    expect(report(result, ['--strict'])).toBe(1);
  });

  it('is 1 on a blocking finding', () => {
    const root = fixture();
    write(root, { '.wiki/modules/c.md': page('C') });
    expect(report(run(root), [])).toBe(1);
  });

  it('prints the summary last', () => {
    report(run(fixture()), []);
    const lines = log.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines.at(-1)).toBe('  0 blocking, 0 advisory: clean');
    expect(lines.some((l: string) => l.includes('wiki-lint: 2 pages in 1 maps (module 2)'))).toBe(
      true
    );
  });
});

describe('isoDate', () => {
  it('writes the local calendar date, which near midnight is not the UTC date', () => {
    expect(isoDate(new Date(2026, 11, 19, 0, 30))).toBe('2026-12-19');
    expect(isoDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('parseCover', () => {
  it('reads the stamped form and a bare path', () => {
    expect(parseCover('src/a.ts @0123456789ab')).toEqual({
      path: 'src/a.ts',
      hash: '0123456789ab'
    });
    expect(parseCover('src/a.ts')).toEqual({ path: 'src/a.ts' });
    expect(parseCover('src/')).toEqual({ path: 'src/' });
  });

  it('refuses a range, the block form, a hash on a directory and a short hash', () => {
    expect(parseCover('src/a.ts:10-20')).toContain('line range');
    expect(parseCover('src/a.ts:10')).toContain('line range');
    expect(parseCover('path: src/a.ts')).toContain('block form');
    expect(parseCover('src/ @0123456789ab')).toContain('directory');
    expect(parseCover('src/a.ts @0123')).toContain('is not');
  });
});

describe('parsePage', () => {
  it('reads every key of the schema', () => {
    const { fm, errors } = parsePage(
      page('A', 'covers:\n  - src/a.ts @0123456789ab\nedges:\n  - {type: part-of, target: b.md}\n')
    );
    expect(errors).toEqual([]);
    expect(fm).toEqual({
      title: 'A',
      type: 'module',
      lastVerified: '2026-12-01',
      confidence: 'high',
      covers: [{ path: 'src/a.ts', hash: '0123456789ab' }],
      edges: [{ type: 'part-of', target: 'b.md' }]
    });
  });

  it('answers no front matter for a page without the block', () => {
    expect(parsePage('# Title\n').fm).toBeNull();
  });
});

describe('pageKind', () => {
  it('sorts the files of the wiki', () => {
    expect(pageKind('index.md')).toBe('router');
    expect(pageKind('maps/code.md')).toBe('map');
    expect(pageKind('maps/README.md')).toBe('front');
    expect(pageKind('AGENTS.md')).toBe('front');
    expect(pageKind('branches/feat-x.md')).toBe('journal');
    expect(pageKind('branches/_template.md')).toBe('journal');
    expect(pageKind('candidates/modules/x.md')).toBe('candidate');
    expect(pageKind('modules/_draft.md')).toBe('template');
    expect(pageKind('modules/query.md')).toBe('content');
  });
});

describe('mapEntries', () => {
  it('reads a link and the text after it, and skips a fenced block', () => {
    expect(
      mapEntries(
        '# M\n\n- [a](../a.md): what?\n```\n- [b](../b.md): no\n```\n- [c](../c.md#x) — c\n'
      )
    ).toEqual([
      { line: 3, target: '../a.md', text: 'what?' },
      { line: 7, target: '../c.md', text: 'c' }
    ]);
  });
});

describe('the editor commands', () => {
  let log: ReturnType<typeof spyOn>;
  beforeEach(() => {
    log = spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());
  const printed = () => log.mock.calls.map((c: unknown[]) => String(c[0]));

  it('wiki:inbound lists the map, the router and the pages that link to a page', () => {
    const root = fixture();
    const [entry] = inboundOf(wikiContext(root), ['modules/a.md']);
    expect(entry!.from).toEqual([
      { page: 'maps/code.md', kind: 'map', how: 'link' },
      { page: 'modules/b.md', kind: 'content', how: 'edge uses' }
    ]);
    expect(runInbound(wikiContext(root), ['.wiki/maps/code.md'])).toBe(0);
    expect(printed()).toContain('  router    index.md  (link)');
    expect(runInbound(wikiContext(root), ['modules/gone.md'])).toBe(2);
  });

  it('wiki:for finds a page by a file it covers and by a covered folder', () => {
    const root = fixture();
    expect(runFor(wikiContext(root), ['src/b.ts'])).toBe(0);
    expect(printed()).toContain('  .wiki/modules/b.md  B');
    expect(runFor(wikiContext(root), ['src/nothing/here.ts'])).toBe(1);
  });

  it('wiki:stamp writes the hash of the file on disk and the given date', () => {
    const root = fixture();
    write(root, { 'src/a.ts': 'export const a = 4;\n' });
    expect(runStamp(wikiContext(root), ['modules/a.md'], '2026-12-19')).toBe(0);
    const text = readFileSync(join(root, '.wiki/modules/a.md'), 'utf8');
    expect(text).toContain(`  - src/a.ts @${hashOf(root, 'src/a.ts')}\n  - src/\n`);
    expect(text).toContain('last_verified: 2026-12-19');
    // The file on disk is not committed, so its blob is not in the store yet: the stamp is honest
    // about the disk, and the audit says the blob is unknown until the commit.
    git(root, ['add', '-A']);
    expect(run(root).blocking).toEqual([]);
  });

  it('wiki:stamp refuses a page with a dropped cover form and leaves it as it was', () => {
    const root = fixture();
    const before = page('A', 'covers:\n  - src/a.ts:1-2\n');
    write(root, { '.wiki/modules/a.md': before });
    expect(runStamp(wikiContext(root), ['.wiki/modules/a.md'], '2026-12-19')).toBe(1);
    expect(readFileSync(join(root, '.wiki/modules/a.md'), 'utf8')).toBe(before);
  });

  it('wiki:stamp --clear-unknown leaves a bare path where a stamp named no blob', () => {
    const root = fixture();
    write(root, {
      '.wiki/modules/a.md': page('A', 'covers:\n  - src/a.ts @0123456789ab\n', '[b](b.md)')
    });
    expect(clearUnknownStamps(wikiContext(root))).toBe(0);
    expect(readFileSync(join(root, '.wiki/modules/a.md'), 'utf8')).toContain(
      '  - src/a.ts\nlast_verified: 2026-12-01'
    );
    expect(rules(run(root).blocking)).toEqual([]);
  });
});
