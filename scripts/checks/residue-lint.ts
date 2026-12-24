/**
 * Fails on process residue in tracked files: the ids of private plans and reviews, reviewer
 * names, notes about who asked for what, and paths that exist only on the authors' machines. A
 * public reader cannot open any of them, so a comment or a test title that cites one says
 * nothing. State the fact instead, or delete the citation.
 *
 * Run: `bun run lint:residue [-- <path>...] [--count]`. With no path it scans `DEFAULT_TARGETS`.
 * `--count` prints the findings per top-level folder and rule instead of one line each. The exit
 * code is 1 when there is a finding, in both modes.
 *
 * The lint reads whole lines, strings included, because a test title or a harness check name
 * carries residue as easily as a comment does. Markdown is out of scope: the wiki and the release
 * logs keep their own history. One Markdown check is by path, not by text: a tracked branch
 * journal is a finding, because a journal is removed in its branch's last commit.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

export type Rule = {
  id: string;
  /** What the rule catches, and why it is residue. */
  why: string;
  /** A global regular expression. Each match on a line is one finding. */
  pattern: RegExp;
};

/**
 * Prefixes of decision, plan, gap and finding ids, each followed by one to four digits. Real names
 * that look the same (`SHA256`, `RESP3`, `FTS5`, `LZ4`, `PG15`, `INT64`) have other prefixes, so
 * the list names the residue prefixes one by one.
 */
const PLAN_PREFIXES =
  'BL CA CD CM DD DR EX GE IS KC KR LG MC MG MON MT NV OL OT PA PR QK QS RC RD RG SD ST TA TD UD UX WG WQ';

/**
 * The rules. The comments describe the shape of each match instead of giving an example, and a
 * word the lint looks for is written with a character class (`[O]pus`), so the lint passes on its
 * own source.
 */
export const RULES: readonly Rule[] = [
  {
    // A prefix, then digits. A letter between them is allowed after a hyphen.
    id: 'plan-id',
    why: 'A decision, plan, gap or finding id.',
    pattern: new RegExp(
      `\\b(?:${PLAN_PREFIXES.replaceAll(' ', '|')})(?:-[A-Z])?-?\\d{1,4}[a-z]?\\b`,
      'g'
    )
  },
  {
    // A code, a dot, then S and the step number; or P and a two-digit phase. A version such as
    // 2.1.0 has no letter, so it does not match.
    id: 'step-id',
    why: 'A plan step or phase code.',
    pattern: /\b(?:[A-Z]{1,3}\d{0,3}\.S\d{1,3}[a-z]?\d?|P0\d)\b/g
  },
  {
    // One capital letter and one or two digits in brackets, alone or in a list. A function key
    // or a heading tag alone in brackets is real, so F and H alone do not match, and neither does
    // a call such as a spreadsheet formula's cell argument.
    id: 'finding-id',
    why: 'A review finding cited as a bare id in brackets.',
    pattern: /(?<!\w)\((?![FH]\d\))[A-Z]\d{1,2}[a-z]?(?:(?:,\s*|\s+and\s+|-)[A-Z]\d{1,2}[a-z]?)*\)/g
  },
  {
    // A title whose first word is a letter-and-digit id followed by a colon.
    id: 'title-id',
    why: 'A test title that starts with a finding id.',
    pattern:
      /\b(?:it|test|describe)(?:\.\w+)*\(\s*['"`][A-Z]{1,3}\d{1,3}[a-z]?(?:,\s*[A-Z]{1,3}\d{1,3}[a-z]?)*\s*(?:case \d+)?:/g
  },
  {
    // The word review next to an id, a number, a round or its notes; a numbered fault or gap; a
    // numbered item in brackets or after a round; a round in brackets, or a round and its part.
    // Review alone is a product word here (the MCP query review, its cases), and so are the round
    // of a Redis read and a list's item 1, so none of them matches.
    id: 'review',
    why: 'A pointer to a review round, its notes or a numbered finding.',
    pattern:
      /\b(?:[Rr]e-?)?[Rr]eview(?:ed)?\s+(?:[A-Za-z]{1,2}\d{1,3}|\d{1,2}\b|round\s+\d|notes?\b(?!\s+(?:the|a|an|that|it|each|every)\b))|\b[A-Z]\d{2}\s+review\b|\b(?:fault|finding|surviv[o]r|probe|gap|risk)\s+[A-Z]?\d{1,3}\b(?!\s*(?:ms|s|seconds?|minutes?)\b)|\((?:[^)]*,\s*)?item\s+\d|\b[Rr]ound\s+\d+,\s+(?:part\s+[A-Z],\s+)?item\s+\d|\b[Rr]ound\s+\d+,\s+part\s+[A-Z]\b|\([Rr]ound\s+\d+(?:,\s+part\s+[A-Z\d]+)?\)/g
  },
  {
    // A model name used as a reviewer. Codex is also an MCP client the app supports, so it
    // matches only next to the word review.
    id: 'reviewer',
    why: 'A model or an agent named as the reviewer or the author of a decision.',
    pattern:
      /\b(?:[a]stra|[O]pus|[F]able|[S]onnet|[H]aiku)\b|\b[C]odex(?:'s|’s)?\s+review|\breview(?:ed)?\s+by\s+[C]odex|\bsub-?[a]gents?\b/g
  },
  {
    // The user or the owner as the source of a statement or a rule. The app's user, as in the
    // user's height, a plan the user asked for, the user's decision in a confirm or a prompt
    // where the user said no, does not match.
    id: 'user-said',
    why: 'Who asked for something. The code needs the reason, not the request.',
    pattern:
      /\b[Tt]he\s+(?:user|owner)\s+(?:[s]aid(?!\s+(?:no|yes)\b)|reported|called\s+it)\b|\b[Tt]he\s+owner(?:'s|’s)\s+(?:rule|call|decision)\b|\b[Tt]he\s+user(?:'s|’s)\s+(?:rule|call)\b/g
  },
  {
    // What a mutation run applied, what survived, which test went red, a numbered mutation. A
    // ClickHouse mutation is real, and so is a variable that holds the rows that survive a
    // filter, so neither word alone matches.
    id: 'mutation-note',
    why: 'A note from a mutation-testing run.',
    pattern:
      /\bmutations?\s+[a]pplied\b|\bsurviv[o]rs?(?:\s*:|\s+[A-Z]{1,2}\d|\s+none\b)|\bmutation\s+surviv[o]rs?\b|\bmutants?\b|\bred\s+on\s+\d|\bmutation\s+[A-Z]{1,2}\d/gi
  },
  {
    // Scratch folders, the workspace around the repo, private plans and journals.
    id: 'private-path',
    why: 'A path or a file that is not in this repository.',
    pattern: new RegExp(
      [
        '\\bSP[/\\\\]',
        'monghoul-(?:meta|root)\\b',
        '\\bstandards/',
        '\\.wiki/(?:branches(?!/(?:README|_template)\\.md)|backlog|log|archive)\\b',
        'docs[/]verification\\b',
        '\\bPROGRESS-',
        '\\bthe\\s+backlog\\b',
        '\\bbacklog\\s+[A-Z]*\\d',
        // A plan file named bare. `.wiki/modules/redis.md` is a real page, so a path before it
        // does not match.
        '(?<![\\w/.-])(?:multi[-]db|verification|redis|postgresql|clickhouse|sqlite|client|architecture)\\.md\\b',
        '\\bplan\\s+(?:sections?\\s+)?\\d+\\.\\d'
      ].join('|'),
      'g'
    )
  },
  {
    // The plan's name, and its work streams: a lane or a slice named by one capital letter.
    id: 'plan-name',
    why: 'The name of the private plan that built the 2.x engines, or one of its work streams.',
    pattern: /\bmulti[-]db\b|\b(?:[Ll]ane|[Ss]lice)\s+[A-Z]\b(?!-|['’][a-z])/g
  },
  {
    // The harnesses are named by engine now: the PostgreSQL harness, `scripts/harness/redis/`.
    id: 'old-harness',
    why: 'An old harness code.',
    pattern: /\b(?:rg|rch|rrd|rsq)01\b/gi
  },
  {
    // A date that opens a sentence with On, after since, as of or until, or after a verb of
    // change and on. A date as test data, such as a clock change on 2026-11-01, has none of
    // these before it.
    id: 'decision-date',
    why: 'A date that only stamps when a decision was made.',
    pattern:
      /(?:\bOn|\b[Ss]ince|\b[Aa]s of|\b[Uu]ntil|\b(?:[Cc]hanged|[Dd]ecided|[Cc]hosen|[Cc]hose|[Aa]dded|[Rr]emoved|[Ff]ixed|[Mm]oved|[Mm]easured|[Rr]eversed)\s+on)\s+20\d\d-[01]\d-[0-3]\d\b/g
  },
  {
    id: 'co-author',
    why: 'An attribution trailer. Git history carries the author.',
    pattern: /\bco-author(?:ed)?[-\s]by\b/gi
  }
];

export type Allow = {
  rule: string;
  /** The file the exception holds for. */
  path: RegExp;
  /** The line the exception holds for. */
  line: RegExp;
  why: string;
};

/** Matches that are not residue. Each entry is narrow and says why. */
export const ALLOW: readonly Allow[] = [
  {
    rule: 'plan-id',
    path: /^tests\/fixtures\/redis\/reply-recordings\.json$/,
    line: /"commandDocsGzip":/,
    why: 'A base64 blob of a recorded reply. Letters and digits in it can form an id by chance.'
  },
  {
    rule: 'private-path',
    path: /^scripts\/lib\/wiki\/__tests__\/wikiLint\.unit\.test\.ts$/,
    line: /'\.wiki\/branches\/[\w-]+\.md'/,
    why: 'The wiki lint handles branch journals, so its tests write one as input.'
  },
  {
    rule: 'decision-date',
    path: /^packaging\/flathub\/com\.monghoul\.app\.yml$/,
    line: /end-of-life on/,
    why: 'The date a Flatpak runtime reached its end of life, which is why the manifest picks another.'
  }
];

export type Finding = { path: string; line: number; rule: string; text: string };

/** The findings in one file's text. `path` is relative to the repository root, with `/`. */
export function scanText(path: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    for (const rule of RULES) {
      for (const match of line.matchAll(rule.pattern)) {
        const allowed = ALLOW.some(
          (allow) => allow.rule === rule.id && allow.path.test(path) && allow.line.test(line)
        );
        if (!allowed) findings.push({ path, line: i + 1, rule: rule.id, text: match[0] });
      }
    }
  }
  return findings;
}

/**
 * The two files of the journal folder that stay on `main`. Any other tracked file in that folder
 * is a journal: see `.wiki/branches/README.md`.
 */
const KEPT_BRANCH_FILES: readonly string[] = [
  '.wiki/branches/README.md',
  '.wiki/branches/_template.md'
];

/** The journal folder, with its trailing `/`. */
const JOURNAL_FOLDER = (KEPT_BRANCH_FILES[0] ?? '').replace(/[^/]*$/, '');

/** A branch journal among tracked paths. A journal never reaches `main`, so CI fails on one. */
export function journalFindings(paths: readonly string[]): Finding[] {
  return paths
    .filter((path) => path.startsWith(JOURNAL_FOLDER) && !KEPT_BRANCH_FILES.includes(path))
    .map((path) => ({ path, line: 0, rule: 'journal', text: 'a branch journal' }));
}

/** What the lint scans when it is given no path: the code, the tests, the tooling and CI. */
export const DEFAULT_TARGETS = [
  'src',
  'src-tauri',
  'tests',
  'scripts',
  'docker',
  'packaging',
  '.github',
  '.storybook',
  'package.json',
  'knip.jsonc',
  'biome.json',
  'bunfig.toml',
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  'tsconfig.json',
  'tsconfig.node.json',
  'tsconfig.web.json',
  'tsconfig.scripts.json',
  'tsconfig.storybook.json',
  'vite.config.ts',
  'vitest.config.ts',
  'vitest.integration.config.ts'
];

/** The extensions the lint reads. A file with no extension (`Dockerfile`, `.gitignore`) is read. */
const TEXT_EXTENSIONS = new Set([
  ...['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.rs', '.sh', '.ps1', '.py'],
  ...['.yml', '.yaml', '.toml', '.json', '.jsonc', '.sql', '.css', '.html', '.xml', '.plist'],
  ...['.nsi', '.nsh', '.wxs', '.desktop', '.conf', '.acl', '.redis', '']
]);

/** Certificates, keys and lock files: data whose letters can form an id by chance. */
const SKIP =
  /(?:^|\/)(?:bun\.lock|package-lock\.json)$|\.(?:crt|pem|key|csr|srl|p12|pfx|der|provisionprofile)$/;

function gitFiles(targets: string[]): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--', ...targets], {
    encoding: 'utf8',
    maxBuffer: 1 << 28
  });
  return out.split('\0').filter((file) => file !== '');
}

function trackedFiles(targets: string[]): string[] {
  return gitFiles(targets)
    .filter((file) => !SKIP.test(file))
    .filter((file) => TEXT_EXTENSIONS.has(extname(file).toLowerCase()));
}

/** The top-level folder of a path, or the file itself when it is at the root. */
function topLevel(path: string): string {
  const slash = path.indexOf('/');
  return slash === -1 ? path : path.slice(0, slash);
}

/** Per top-level folder: the number of findings, then the number per rule. */
export function countLines(findings: Finding[]): string[] {
  const table = new Map<string, Map<string, number>>();
  for (const finding of findings) {
    const folder = topLevel(finding.path);
    const row = table.get(folder) ?? new Map<string, number>();
    row.set(finding.rule, (row.get(finding.rule) ?? 0) + 1);
    table.set(folder, row);
  }
  return [...table]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, row]) => {
      const total = [...row.values()].reduce((sum, n) => sum + n, 0);
      const parts = [...row].sort(([a], [b]) => a.localeCompare(b)).map(([r, n]) => `${r} ${n}`);
      return `${folder}\t${total}\t${parts.join(', ')}`;
    });
}

function main(argv: string[]): number {
  const count = argv.includes('--count');
  const paths = argv.filter((arg) => !arg.startsWith('--'));
  const files = trackedFiles(paths.length > 0 ? paths : DEFAULT_TARGETS);
  const findings: Finding[] = journalFindings(
    gitFiles(paths.length > 0 ? paths : [JOURNAL_FOLDER])
  );
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(join(process.cwd(), file), 'utf8');
    } catch {
      // Deleted in the working tree but still in the index.
      continue;
    }
    findings.push(...scanText(file, text));
  }
  const lines = count
    ? countLines(findings)
    : findings.map((f) => `${f.path}:${f.line}:${f.rule}\t${f.text}`);
  for (const line of lines) console.log(line);
  const fileCount = new Set(findings.map((finding) => finding.path)).size;
  console.log(`${findings.length} findings in ${fileCount} of ${files.length} files`);
  return findings.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
