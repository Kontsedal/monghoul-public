/**
 * Caps a source file at 800 lines.
 *
 * ## Why a line count is a rule at all
 *
 * It is a proxy, and a crude one: 800 lines of a flat lookup table is fine and 300 lines of
 * tangled control flow is not. It is enforced anyway because the failure it catches is one
 * review never catches: a file does not become unreadable in the commit that makes it
 * unreadable. It gets there eighty lines at a time, and every one of those commits was
 * reasonable on its own.
 *
 * The number is a forcing function, not a judgement. Hitting it means the next person to open
 * the file pays for a decision nobody made, and the fix is to make that decision now (pull the
 * helpers out, split the component, move the branch to its own module) while the person holding
 * the context is still you.
 *
 * ## What it covers, and what it does not
 *
 * Source only: `.ts`, `.tsx` and `.rs` under `src/`, `scripts/`, `src-tauri/src/` and
 * `.storybook/`. Four things are out of scope on purpose, because for them length is not a smell:
 *
 * - **Tests**: `tests/` and every `__tests__` folder. A suite grows one case at a time and that is
 *   the point. A test file capped by line count gets split on the count rather than on the seam,
 *   which buys nothing and costs the ability to read a subject's cases in one place.
 * - **Markdown**: `FEATURES.md` and `docs/features/` are the product's specification, which other
 *   projects read, and they are supposed to be long.
 * - **`*.stories.tsx`**: one export per visual case, no branching. Length tracks how much is
 *   covered.
 * - **Flat data tables**: see `EXEMPT` below, which needs a written reason per entry.
 *
 * ## The exemption list cannot rot
 *
 * Every `EXEMPT` entry is re-checked: an entry whose path is gone, or whose file has since
 * dropped under the limit, is itself reported. A stale exemption is a hole nobody knows is open.
 *
 * Run: `bun run lint:filesize`
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * The cap. Not a target to fill — a file at 780 lines is already asking for the same split, it
 * just has not been forced yet.
 */
const LIMIT = 800;

/** Roots holding source code. `tests/` is deliberately absent; see the header. */
const ROOTS = ['src', 'scripts', join('src-tauri', 'src'), '.storybook'];

const EXTENSIONS = ['.ts', '.tsx', '.rs'];

/** Directory names never worth walking into. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'target', '.git', '__tests__']);

/**
 * Files where the line count measures data, not complexity, so splitting them would trade a long
 * file for an import graph and buy nothing. Each entry states why — "it is long" is not a reason,
 * and a new entry here is a design decision, not a way to make the gate quiet.
 */
const EXEMPT: Record<string, string> = {
  'src/shared/theme/defaults.ts':
    'The built-in themes, one flat token map each. Splitting them by theme hides the ' +
    'thing a reader actually comes here to do: compare the same token across them all.'
};

/** `*.stories.tsx` — one export per visual case, so length tracks coverage. */
const isStory = (rel: string) => rel.endsWith('.stories.tsx');

function walk(dir: string, out: string[]): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (EXTENSIONS.some((ext) => entry.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Lines as a human counts them: a trailing newline ends the last line rather than starting an
 * empty one, so `wc -l` and this agree.
 */
function countLines(path: string): number {
  const text = readFileSync(path, 'utf8');
  if (text === '') return 0;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.length;
}

const ROOT = resolve('.');
const toRel = (path: string) => relative(ROOT, path).split(sep).join('/');

const files: string[] = [];
for (const root of ROOTS) walk(resolve(root), files);

const problems: string[] = [];
const measured = new Map<string, number>();

for (const path of files) {
  const rel = toRel(path);
  const lines = countLines(path);
  measured.set(rel, lines);
  if (isStory(rel) || rel in EXEMPT) continue;
  if (lines > LIMIT) {
    problems.push(`${rel}: ${lines} lines, ${lines - LIMIT} over the ${LIMIT} limit`);
  }
}

// An exemption that no longer describes anything is a hole nobody knows is open.
for (const rel of Object.keys(EXEMPT)) {
  const lines = measured.get(rel);
  if (lines === undefined) {
    problems.push(`${rel}: exempt in file-size-lint.ts, but the file is gone — drop the entry`);
  } else if (lines <= LIMIT) {
    problems.push(
      `${rel}: exempt, but ${lines} lines is already under ${LIMIT} — drop the entry so the ` +
        'file is held to the rule like any other'
    );
  }
}

console.log(`file-size-lint: ${files.length} source files checked against ${LIMIT} lines`);
if (problems.length > 0) {
  for (const problem of problems.sort()) console.log(`  ${problem}`);
  console.log(
    `\n${problems.length} file${problems.length === 1 ? '' : 's'} over the limit. Split on a ` +
      'seam — a helper module, a child component, a branch of its own. See AGENTS.md.'
  );
  process.exit(1);
}
console.log(`clean: no source file exceeds ${LIMIT} lines`);
