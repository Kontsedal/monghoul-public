/**
 * Checks `release-logs/<version>.md` against `.wiki/guides/release-log-style.md`. The version in
 * development is exempt from summary and highlights; `--release` checks it as finished.
 *
 * Run: `bun run lint:release-log`, or pass a version: `... 1.10.0`.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions } from '../../src/shared/releaseVersions';

const DIR = 'release-logs';

/** The version in development; missing means none, so every log is checked in full. */
function versionInDevelopment(): string | null {
  try {
    const [first] = readFileSync('WORKING_VERSION.txt', 'utf8').split(/\r?\n/);
    return first?.trim() || null;
  } catch {
    return null;
  }
}

/** Versions with a `v<version>` tag. No git or no tags means none shipped, so nothing is exempt. */
function shippedVersions(): Set<string> {
  try {
    const out = spawnSync('git', ['tag', '--list', 'v*'], { encoding: 'utf8' });
    if (out.status !== 0 || !out.stdout) return new Set();
    return new Set(
      out.stdout
        .split(/\r?\n/)
        .map((t) => t.trim())
        .filter((t) => /^v\d/.test(t))
        .map((t) => t.slice(1))
    );
  } catch {
    return new Set();
  }
}

/**
 * Whether `version` comes before `working` in release order. A log below the working version
 * shipped. A value that is not a version is never before.
 */
function isBefore(version: string, working: string | null): boolean {
  if (!working) return false;
  const order = compareVersions(version, working);
  return order !== null && order < 0;
}

/** Hard cap on a bullet's description. The label is measured on its own, below. */
const MAX_DESCRIPTION = 200;
/** Cap when a second sentence carries a boundary — what the change does NOT cover. */
const MAX_DESCRIPTION_WITH_BOUNDARY = 280;
/** A label states what now works, so it is a short sentence rather than a noun phrase. */
const MAX_LABEL_CHARS = 55;
const MAX_LABEL_WORDS = 9;
const MAX_FILE_BYTES = 20 * 1024;
const SUMMARY_MIN_WORDS = 60;
const SUMMARY_MAX_WORDS = 120;
const HIGHLIGHTS_MIN = 5;
const HIGHLIGHTS_MAX = 7;
/** Below this many bullets there is nothing to choose from — see the check for the reason. */
const MIN_BULLETS_FOR_HIGHLIGHTS = 10;
/** A ceiling, not a target. */
const MAX_BULLETS = 50;
/** The runaway threshold for a log still being written — see the header. */
const MAX_BULLETS_IN_DEVELOPMENT = 100;

/** `##` sections, in the order they must appear. `Interface` is deliberately not one. */
const SECTIONS = [
  'Highlights',
  'Before you update',
  'New',
  'Improved',
  'Performance',
  'Accessibility',
  'Fixed',
  'For MCP client authors'
];

/** Logs written before the 2026-08-29 rules. Checked for nothing but their own existence. */
const GRANDFATHERED = new Set([
  '1.5.8',
  '1.5.9',
  '1.5.10',
  '1.5.11',
  '1.6.0',
  '1.6.1',
  '1.6.2',
  '1.7.0',
  '1.8.0',
  '1.8.1',
  '1.8.2',
  '1.9.0',
  '1.9.1',
  '1.9.2'
]);

type Finding = { line: number; message: string };

// An alternation, since Biome's `noMisleadingCharacterClass` rejects the selector in a class.
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]|\u{FE0F}/u;
/** "24 pixels tall", "a pixel and a half", "6-pixel corner", "280px panel". */
const PIXELS = /\b\d+\s*(?:px|pixels?)\b|\b\d+-pixel\b|\ba pixel and a half\b/i;

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Only a stated limit earns a second sentence. */
function hasBoundaryClause(text: string): boolean {
  return /\b(unaffected|untouched|unchanged|not touched|not covered|never offered)\b/i.test(text);
}

function lintLog(version: string, body: string, inDevelopment = false, shipped = false): Finding[] {
  const found: Finding[] = [];
  const lines = body.split(/\r?\n/);
  const add = (line: number, message: string) => found.push({ line, message });

  if (Buffer.byteLength(body, 'utf8') > MAX_FILE_BYTES) {
    add(1, `file is ${(Buffer.byteLength(body, 'utf8') / 1024).toFixed(1)} KB, over the 20 KB cap`);
  }

  if (lines[0] !== `Monghoul ${version}`) {
    add(1, `line 1 must be "Monghoul ${version}" as plain text, found "${lines[0] ?? ''}"`);
  }

  // The summary is everything between the title and the first `##`.
  const firstSection = lines.findIndex((l) => l.startsWith('## '));
  if (firstSection === -1) {
    // A freshly opened version is its title only.
    const titleOnly = lines.slice(1).every((l) => l.trim() === '');
    if (!(inDevelopment && titleOnly)) add(1, 'no `##` sections at all');
    return found;
  }
  const summary = lines.slice(1, firstSection).join(' ').trim();
  const summaryWords = wordCount(summary);
  // Release-day checks; summary prose is checked either way.
  if (!inDevelopment) {
    if (summaryWords === 0) {
      add(2, 'no summary under the title — the release note must open with one');
    } else if (summaryWords < SUMMARY_MIN_WORDS || summaryWords > SUMMARY_MAX_WORDS) {
      add(2, `summary is ${summaryWords} words, wanted ${SUMMARY_MIN_WORDS}-${SUMMARY_MAX_WORDS}`);
    }
  }
  if (/(^|\s)- |\*\*/.test(summary)) {
    add(2, 'summary must be plain prose — no bullets, no bold');
  }

  // Sections: known names, documented order.
  const seen: { name: string; line: number }[] = [];
  lines.forEach((raw, i) => {
    if (!raw.startsWith('## ')) return;
    const name = raw.slice(3).trim();
    seen.push({ name, line: i + 1 });
    if (name === 'Interface') {
      add(i + 1, '`Interface` is retired — visible polish goes in `Improved`, the rest nowhere');
    } else if (!SECTIONS.includes(name)) {
      add(i + 1, `unknown section "${name}" — expected one of: ${SECTIONS.join(', ')}`);
    }
  });
  const ordered = seen.filter((s) => SECTIONS.includes(s.name));
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const cur = ordered[i];
    if (prev && cur && SECTIONS.indexOf(cur.name) < SECTIONS.indexOf(prev.name)) {
      add(cur.line, `"${cur.name}" comes before "${prev.name}" — see the guide for the order`);
    }
  }
  // Bullets.
  let section = '';
  let highlights = 0;
  let total = 0;
  lines.forEach((raw, i) => {
    const at = i + 1;
    if (raw.startsWith('## ')) {
      section = raw.slice(3).trim();
      return;
    }
    if (!raw.startsWith('- ')) return;
    // Highlights repeat bullets that appear below, so they do not count against the total.
    if (section === 'Highlights') highlights++;
    else total++;

    const match = raw.match(/^- \*\*(.+?)\*\*\s+—\s+(.+)$/);
    if (!match) {
      add(at, 'bullet must read `- **Label** — Description.`');
      return;
    }
    const label = match[1] ?? '';
    const description = match[2] ?? '';

    if (label.length > MAX_LABEL_CHARS) {
      add(at, `label is ${label.length} chars, over ${MAX_LABEL_CHARS}: "${label}"`);
    }
    const labelWords = wordCount(label);
    if (labelWords > MAX_LABEL_WORDS) {
      add(at, `label is ${labelWords} words, over ${MAX_LABEL_WORDS}: "${label}"`);
    }

    const limit = hasBoundaryClause(description) ? MAX_DESCRIPTION_WITH_BOUNDARY : MAX_DESCRIPTION;
    if (description.length > limit) {
      const why = limit === MAX_DESCRIPTION ? '' : ' (boundary allowance already applied)';
      add(at, `description is ${description.length} chars, over ${limit}${why}: "${label}"`);
    }
    if (PIXELS.test(description)) {
      add(at, `pixel measurement in "${label}" — say what the reader sees, not how many pixels`);
    }
    if (EMOJI.test(raw)) add(at, `emoji in "${label}"`);
  });

  if (highlights && (highlights < HIGHLIGHTS_MIN || highlights > HIGHLIGHTS_MAX)) {
    add(1, `${highlights} highlights, wanted ${HIGHLIGHTS_MIN}-${HIGHLIGHTS_MAX}`);
  }
  /* Highlights are asked for only once a finished list has enough bullets to choose from. */
  if (
    !inDevelopment &&
    total >= MIN_BULLETS_FOR_HIGHLIGHTS &&
    !seen.some((s) => s.name === 'Highlights')
  ) {
    add(firstSection + 1, 'no `## Highlights` section');
  }
  // Published notes are frozen, so no bullet cap; the size cap stays.
  if (!shipped) {
    const bulletCap = inDevelopment ? MAX_BULLETS_IN_DEVELOPMENT : MAX_BULLETS;
    if (total > bulletCap) {
      add(
        1,
        `${total} bullets, over ${bulletCap} — apply the importance bar, then merge by surface`
      );
    }
  }
  if (/<details/i.test(body)) {
    add(1, '`<details>` fold — a wall behind a click is still a wall; drop or merge instead');
  }

  return found;
}

const cliArgs = process.argv.slice(2);
const releasing = cliArgs.includes('--release');
const only = cliArgs.find((arg) => !arg.startsWith('--'));
// `--release`: nothing is exempt as a draft, so the version about to ship is checked in full.
const inDevelopment = releasing ? null : versionInDevelopment();
const shipped = shippedVersions();
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.replace(/\.md$/, ''))
  .filter((v) => (only ? v === only : !GRANDFATHERED.has(v)))
  .sort();

if (only && files.length === 0) {
  console.error(`No release log for ${only}`);
  process.exit(1);
}

let failed = 0;
for (const version of files) {
  const draft = version === inDevelopment;
  // A clone with no tags, such as a CI checkout, still knows what shipped: every earlier version.
  const published = !draft && (shipped.has(version) || isBefore(version, inDevelopment));
  const state = draft ? '  (in development)' : published ? '  (published)' : '';
  const findings = lintLog(
    version,
    readFileSync(join(DIR, `${version}.md`), 'utf8'),
    draft,
    published
  );
  if (findings.length === 0) {
    console.log(`  ok  ${version}${state}`);
    continue;
  }
  failed += findings.length;
  console.log(`\nrelease-logs/${version}.md${state}`);
  for (const f of findings) console.log(`  ${String(f.line).padStart(4)}  ${f.message}`);
}

if (failed > 0) {
  console.log(
    `\n${failed} finding${failed === 1 ? '' : 's'}. See .wiki/guides/release-log-style.md`
  );
  process.exit(1);
}
console.log(`\n${files.length} release log${files.length === 1 ? '' : 's'} clean.`);
