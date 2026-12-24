import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { countLines, journalFindings, RULES, scanText } from '../residue-lint';

/**
 * The inputs are joined from parts, so that this file holds no residue of its own and the lint
 * passes on it too.
 */
const j = (...parts: string[]) => parts.join('');

const rulesOf = (line: string, path = 'src/a.ts') => scanText(path, line).map((f) => f.rule);

describe('residue lint: what it catches', () => {
  it.each([
    ['plan-id', j('// The row stays (U', 'D12).')],
    ['plan-id', j('// See R', 'D-D84 for the rest.')],
    ['step-id', j('/** The tab (M06', '.S04). */')],
    ['step-id', j('// Since P', '01 the store holds it.')],
    ['finding-id', j('// The second click (B', '1, B', '2).')],
    ['title-id', j("it('N", "1: a later page', () => {});")],
    ['review', j('// Kept on purpose (rev', 'iew S2).')],
    ['review', j('// Rev', 'iew S2: the rows stay.')],
    ['review', j('// The fixture (it', 'em 7).')],
    ['review', j('// Round 11, it', 'em 2: a lookup is never green.')],
    ['review', j(' * The rev', 'iew of round 10, pa', 'rt B: the group rows.')],
    ['review', j(' * The colour roles (rou', 'nd 9): heat by share.')],
    ['review', j('// The merge sentence (rou', 'nd 6, part 2).')],
    ['plan-id', j('// No line of them in the binary (R', 'G02).')],
    ['plan-name', j("describe('the write facts of sl", "ice I', () => {});")],
    ['reviewer', j('// As the as', 'tra pass found.')],
    ['reviewer', j('// The Co', 'dex review asked for it.')],
    ['user-said', j('// The us', 'er said to keep it.')],
    ['mutation-note', j('/** Mutations app', 'lied: 6. */')],
    ['mutation-note', j('// Surviv', 'ors: none.')],
    ['private-path', j('// Notes in S', 'P/oss/plan.md.')],
    ['private-path', j('// The rule of post', 'gresql.md "Result validation".')],
    ['private-path', j('// Filed in the back', 'log.')],
    ['plan-name', j('// The multi', '-db plan.')],
    ['plan-name', j("describe('the Explain menu (la", "ne O)', () => {});")],
    ['old-harness', j('# Runs the R', 'G01 binary.')],
    ['decision-date', j('// Changed o', 'n 2026-08-27.')],
    ['decision-date', j('// O', 'n 2026-08-27 the rule went.')],
    ['co-author', j('Co-Auth', 'ored-By: someone')]
  ])('%s: %s', (rule, line) => {
    expect(rulesOf(line)).toContain(rule);
  });

  it('gives the file, the line and the matched text', () => {
    const findings = scanText('tests/x.test.ts', j('const a = 1;\n// Kept (U', 'D7).\n'));
    expect(findings).toEqual([
      { path: 'tests/x.test.ts', line: 2, rule: 'plan-id', text: j('U', 'D7') }
    ]);
  });
});

describe('residue lint: what it leaves alone', () => {
  it.each([
    '// The digest is SHA256 and the reply is RESP3, on PG15 with FTS5 and LZ4.',
    '// Press (F5) to run, and the heading is (H2).',
    "expect(csvCell('=SUM(A1)')).toBe(\"'=SUM(A1)\");",
    "// The user's height, and the plan the user asked for.",
    '// A ClickHouse mutation runs in the background.',
    'const survivors = rows.filter((row) => row.kept);',
    '// Codex and Claude Desktop read the same config.',
    '// The second round of a Redis read.',
    '// Treated as "the user said no", never as "go ahead".',
    '// The table is large, so the review notes the rewrite of parts.',
    '// Sizes and the statements probe 60 s, table statistics 30 s.',
    '// See `.wiki/modules/redis.md`.',
    '// The 2.1.0 store holds it, as 1.14.1 did.',
    '// The review card shows the statement, and the write needs the review.',
    '// The journal template is `.wiki/branches/_template.md`.',
    "// A slice of the rows, and the lane's width.",
    "// In the lane I'm reading, round 1 alone decides gone and denied.",
    '// LPUSH moved every item one place: item 1 is another item now.',
    "// The user's decision already happened, so the write runs.",
    '// New York goes back from 02:00 EDT to 01:00 EST on 2026-11-01.',
    '/** The clock of the review cases: a token has 60 seconds left. */'
  ])('%s', (line) => {
    expect(rulesOf(line)).toEqual([]);
  });

  it('keeps an allowed match in its own file only', () => {
    const line = j("    write(root, { '.wiki/bra", "nches/feat-x.md': '# feat/x' });");
    expect(rulesOf(line, 'scripts/lib/wiki/__tests__/wikiLint.unit.test.ts')).toEqual([]);
    expect(rulesOf(line, 'tests/unit/other.test.ts')).toEqual(['private-path']);
  });

  it('passes on its own source', () => {
    const path = 'scripts/checks/residue-lint.ts';
    const text = readFileSync(join(REPO_ROOT, path), 'utf8');
    expect(scanText(path, text)).toEqual([]);
  });

  it('gives every rule a reason', () => {
    for (const rule of RULES) expect(rule.why.length).toBeGreaterThan(10);
  });
});

describe('residue lint: branch journals', () => {
  const folder = j('.wiki/bra', 'nches/');

  it('finds a tracked journal, in the folder or below it', () => {
    const journals = [`${folder}feat-x.md`, j(folder, 'multi', '-db/notes.md')];
    expect(journalFindings(journals)).toEqual(
      journals.map((path) => ({ path, line: 0, rule: 'journal', text: 'a branch journal' }))
    );
  });

  it('keeps the folder guide and the template, and ignores other paths', () => {
    const kept = [`${folder}README.md`, `${folder}_template.md`, '.wiki/index.md', 'src/a.ts'];
    expect(journalFindings(kept)).toEqual([]);
  });
});

describe('residue lint: --count', () => {
  it('counts per top-level folder and rule, with a file at the root as its own row', () => {
    const findings = [
      ...scanText('src/a.ts', j('// (U', 'D1) and (S', 'D2)')),
      ...scanText('src/b/c.ts', j('// multi', '-db')),
      ...scanText('knip.jsonc', j('// (U', 'D3)'))
    ];
    expect(countLines(findings)).toEqual([
      'knip.jsonc\t1\tplan-id 1',
      'src\t3\tplan-id 2, plan-name 1'
    ]);
  });
});
