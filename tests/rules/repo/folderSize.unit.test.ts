import { describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { FOLDER_FILES, KIND_FOLDERS } from './folderSize.baseline';

/**
 * The size and the shape of the folders. A folder holds at most `LIMIT` files directly, so a
 * reader sees it on one screen. A folder over the limit splits into sub-folders named after a
 * part a reader would name, such as `client/`, `catalog/` or `run/`.
 *
 * **What counts.** Every file on disk directly in a folder under `SCOPE`, added to git or not, so a
 * new file counts before its first commit. The files in `__tests__/` and `__snapshots__/` do not
 * count: they follow their subjects, and a cap on them would block new tests. An ALL-CAPS `.md`
 * note such as `README.md` does not count either. A folder in `EXEMPT` holds data or docs and has
 * no limit.
 *
 * **The baseline.** `folderSize.baseline.ts` lists the folders over the limit when the rule came
 * in, each with its count. The list only shrinks: a count above its entry fails, and so does an
 * entry above the real count or at the limit or under it. A change that splits a folder lowers or
 * deletes its entry.
 *
 * **Depth.** No file is more than `RENDERER_DEPTH` folders below `src/renderer/`. Under
 * `src/sidecar/`, no file is more than `SIDECAR_LEVELS` sub-folder levels below its domain folder,
 * such as `query/`, or below its engine folder, such as `providers/mongodb/`.
 *
 * **Names.** A sub-folder under `src/` names a part, never a kind of file: no new folder is named
 * after one of `KIND_NAMES`. The ones that stood when the rule came in are in `KIND_FOLDERS`.
 */

const LIMIT = 20;
const SCOPE = ['src', 'scripts', 'tests', '.storybook'];
const RENDERER_DEPTH = 5;
const SIDECAR_LEVELS = 2;
const KIND_NAMES = [
  'utils',
  'helpers',
  'components',
  'hooks',
  'services',
  'types',
  'common',
  'misc'
];

/**
 * The folders that hold data or docs, each with its reason. `x/**` is the folder and every folder
 * below it. The folders outside `SCOPE` are named so that the list is the one place to look.
 */
const EXEMPT: Record<string, string> = {
  'tests/fixtures/**': 'recorded data, which the tests read by name',
  'tests/visual/baselines': 'recorded pictures, one for each story',
  'src/sidecar/platform/storage/stages':
    'a ledger: one file for each landed stage, and migrationStages.ts is the index',
  'src/renderer/assets': 'pictures and fonts the renderer loads',
  '.wiki/**': 'pages a reader finds through the maps and wiki:for',
  'release-logs': 'one file for each version',
  '': 'the repo root: config files whose place the tools fix'
};

/** The folders the walk does not enter: installed packages, and the tests beside their subjects. */
const SKIPPED = new Set(['node_modules', '__tests__', '__snapshots__']);

interface Tree {
  /** Each folder walked, from the repo root, with `/`. */
  folders: string[];
  /** Each counted file, from the repo root, with `/`. */
  files: string[];
}

const isNote = (name: string) => /^[A-Z0-9_]+\.md$/.test(name);

/** The folders and counted files under each scope folder of `root`, leaving out `ignored`. */
function walk(root: string, scope: readonly string[], ignored: ReadonlySet<string>): Tree {
  const tree: Tree = { folders: [], files: [] };
  const visit = (folder: string) => {
    tree.folders.push(folder);
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (ignored.has(path)) continue;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name) && !ignored.has(`${path}/`)) visit(path);
      } else if (!isNote(entry.name)) {
        tree.files.push(path);
      }
    }
  };
  for (const folder of scope) visit(folder);
  return tree;
}

/** The files and folders under the scope that git ignores, as git names them. */
function ignoredPaths(): Set<string> {
  const listed = Bun.spawnSync(
    ['git', 'ls-files', '-o', '-i', '--exclude-standard', '--directory', '--', ...SCOPE],
    { cwd: REPO_ROOT }
  );
  if (listed.exitCode !== 0) throw new Error(listed.stderr.toString());
  return new Set(listed.stdout.toString().split('\n').filter(Boolean));
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The number of counted files directly in each folder that holds one. */
function countFiles(files: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) counts.set(parentOf(file), (counts.get(parentOf(file)) ?? 0) + 1);
  return counts;
}

function isExempt(folder: string, exempt: Record<string, string>): boolean {
  return Object.keys(exempt).some((key) =>
    key.endsWith('/**')
      ? folder === key.slice(0, -3) || folder.startsWith(key.slice(0, -2))
      : folder === key
  );
}

/** Each folder over the limit or over its baseline entry, and each stale entry. */
function sizeFindings(
  counts: ReadonlyMap<string, number>,
  baseline: Record<string, number>,
  exempt: Record<string, string>
): string[] {
  const found: string[] = [];
  for (const [folder, count] of counts) {
    if (isExempt(folder, exempt)) continue;
    const allowed = baseline[folder] ?? LIMIT;
    if (count > allowed) {
      found.push(
        folder in baseline
          ? `${folder}: ${count} files, over its baseline of ${allowed}. Split it into sub-folders.`
          : `${folder}: ${count} files, over the limit of ${LIMIT}. Split it into sub-folders.`
      );
    }
  }
  for (const [folder, entry] of Object.entries(baseline)) {
    const count = counts.get(folder) ?? 0;
    if (count <= LIMIT) {
      found.push(`${folder}: ${count} files, at the limit or under it. Delete its baseline entry.`);
    } else if (count < entry) {
      found.push(`${folder}: ${count} files, under its baseline of ${entry}. Lower the entry.`);
    }
  }
  return found.sort();
}

/** Each file nested deeper than the renderer or the sidecar allows. */
function depthFindings(files: readonly string[]): string[] {
  const found: string[] = [];
  for (const file of files) {
    const folders = file.split('/').slice(0, -1);
    if (file.startsWith('src/renderer/')) {
      const depth = folders.length - 2;
      if (depth > RENDERER_DEPTH) {
        found.push(`${file}: ${depth} folders below src/renderer/, over ${RENDERER_DEPTH}`);
      }
    } else if (file.startsWith('src/sidecar/')) {
      const below = folders.slice(2);
      const home = below[0] === 'providers' ? 2 : 1;
      const levels = below.length - home;
      if (levels > SIDECAR_LEVELS) {
        const homeFolder = `src/sidecar/${below.slice(0, home).join('/')}/`;
        found.push(`${file}: ${levels} folder levels below ${homeFolder}, over ${SIDECAR_LEVELS}`);
      }
    }
  }
  return found.sort();
}

/** Each folder under `src/` named after a kind of file and not in the baseline, and each stale entry. */
function kindNameFindings(folders: readonly string[], baseline: readonly string[]): string[] {
  const found: string[] = [];
  const kept = new Set(baseline);
  for (const folder of folders) {
    const name = folder.slice(folder.lastIndexOf('/') + 1);
    if (folder.startsWith('src/') && KIND_NAMES.includes(name) && !kept.has(folder)) {
      found.push(`${folder}: name the part it holds, not the kind of file`);
    }
  }
  const present = new Set(folders);
  for (const folder of baseline) {
    if (!present.has(folder)) found.push(`${folder}: gone. Delete its baseline entry.`);
  }
  return found.sort();
}

const tree = walk(REPO_ROOT, SCOPE, ignoredPaths());
const counts = countFiles(tree.files);

describe('folder size', () => {
  it('walks the real tree', () => {
    expect(tree.folders.length).toBeGreaterThan(200);
    // An independent listing: what git sees, added or not, by the same counting rule.
    const listed = Bun.spawnSync(['git', 'ls-files', '-co', '--exclude-standard', '--', ...SCOPE], {
      cwd: REPO_ROOT
    });
    const fromGit = listed.stdout
      .toString()
      .split('\n')
      .filter(
        (path) =>
          path !== '' &&
          !path.split('/').some((part) => SKIPPED.has(part)) &&
          !isNote(path.slice(path.lastIndexOf('/') + 1)) &&
          existsSync(join(REPO_ROOT, path))
      );
    const onDisk = new Set(tree.files);
    expect(fromGit.filter((path) => !onDisk.has(path))).toEqual([]);
    expect(tree.files.length).toBe(fromGit.length);
  });

  it('holds every folder to the limit or to its baseline entry, and no entry is stale', () => {
    expect(sizeFindings(counts, FOLDER_FILES, EXEMPT)).toEqual([]);
  });

  it('nests no file deeper than the renderer or the sidecar allows', () => {
    expect(depthFindings(tree.files)).toEqual([]);
  });

  it('names no new folder under src/ after a kind of file', () => {
    expect(kindNameFindings(tree.folders, KIND_FOLDERS)).toEqual([]);
  });

  it('names an exempt folder that exists, with a reason', () => {
    for (const [key, reason] of Object.entries(EXEMPT)) {
      const folder = key.endsWith('/**') ? key.slice(0, -3) : key;
      expect(readdirSync(join(REPO_ROOT, folder)).length).toBeGreaterThan(0);
      expect(reason.length).toBeGreaterThan(10);
    }
  });
});

describe('folder size on planted trees', () => {
  const files = (folder: string, count: number) =>
    Array.from({ length: count }, (_, i) => `${folder}/file${i}.ts`);

  it('fails a folder of 21 files and passes one of 20', () => {
    expect(sizeFindings(countFiles(files('src/a', 21)), {}, {})).toEqual([
      'src/a: 21 files, over the limit of 20. Split it into sub-folders.'
    ]);
    expect(sizeFindings(countFiles(files('src/a', 20)), {}, {})).toEqual([]);
  });

  it('fails a folder over its baseline entry and passes one at it', () => {
    const tree = countFiles(files('src/a', 31));
    expect(sizeFindings(tree, { 'src/a': 30 }, {})).toEqual([
      'src/a: 31 files, over its baseline of 30. Split it into sub-folders.'
    ]);
    expect(sizeFindings(tree, { 'src/a': 31 }, {})).toEqual([]);
  });

  it('fails a stale entry: the folder shrank, reached the limit, or is gone', () => {
    expect(sizeFindings(countFiles(files('src/a', 25)), { 'src/a': 30 }, {})).toEqual([
      'src/a: 25 files, under its baseline of 30. Lower the entry.'
    ]);
    expect(sizeFindings(countFiles(files('src/a', 20)), { 'src/a': 30 }, {})).toEqual([
      'src/a: 20 files, at the limit or under it. Delete its baseline entry.'
    ]);
    expect(sizeFindings(new Map(), { 'src/gone': 30 }, {})).toEqual([
      'src/gone: 0 files, at the limit or under it. Delete its baseline entry.'
    ]);
  });

  it('skips an exempt folder and the folders below a `/**` entry', () => {
    const tree = countFiles([...files('tests/data', 30), ...files('tests/data/deep', 30)]);
    expect(sizeFindings(tree, {}, { 'tests/data/**': 'recorded data' })).toEqual([]);
    expect(sizeFindings(tree, {}, { 'tests/data': 'recorded data' })).toEqual([
      'tests/data/deep: 30 files, over the limit of 20. Split it into sub-folders.'
    ]);
  });

  it('fails a renderer file six folders deep and a sidecar file three levels below its home', () => {
    expect(
      depthFindings([
        'src/renderer/a/b/c/d/e/five.ts',
        'src/renderer/a/b/c/d/e/f/six.ts',
        'src/sidecar/query/a/b/two.ts',
        'src/sidecar/query/a/b/c/three.ts',
        'src/sidecar/providers/mongodb/a/b/two.ts',
        'src/sidecar/providers/mongodb/a/b/c/three.ts'
      ])
    ).toEqual([
      'src/renderer/a/b/c/d/e/f/six.ts: 6 folders below src/renderer/, over 5',
      'src/sidecar/providers/mongodb/a/b/c/three.ts: 3 folder levels below src/sidecar/providers/mongodb/, over 2',
      'src/sidecar/query/a/b/c/three.ts: 3 folder levels below src/sidecar/query/, over 2'
    ]);
  });

  it('fails a new utils/ folder under src/, passes a baseline one, and fails a stale entry', () => {
    expect(kindNameFindings(['src/renderer/features/x/utils', 'tests/utils'], [])).toEqual([
      'src/renderer/features/x/utils: name the part it holds, not the kind of file'
    ]);
    expect(kindNameFindings(['src/renderer/utils'], ['src/renderer/utils'])).toEqual([]);
    expect(kindNameFindings([], ['src/renderer/utils'])).toEqual([
      'src/renderer/utils: gone. Delete its baseline entry.'
    ]);
  });

  it('counts a file that git has not seen, and no file in __tests__ or a note', () => {
    const root = mkdtempSync(join(tmpdir(), 'folder-size-'));
    try {
      mkdirSync(join(root, 'src/a/__tests__'), { recursive: true });
      for (let i = 0; i < 21; i++) writeFileSync(join(root, `src/a/file${i}.ts`), '');
      writeFileSync(join(root, 'src/a/__tests__/file0.unit.test.ts'), '');
      writeFileSync(join(root, 'src/a/README.md'), '');
      writeFileSync(join(root, 'src/a/ignored.ts'), '');
      const planted = walk(root, ['src'], new Set(['src/a/ignored.ts']));
      expect(countFiles(planted.files).get('src/a')).toBe(21);
      expect(planted.folders).toEqual(['src', 'src/a']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
