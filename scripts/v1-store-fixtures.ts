/**
 * Generate the v1 store fixtures in `tests/fixtures/v1Stores/` from the v1 release tags.
 *
 * Usage: `bun scripts/v1-store-fixtures.ts [--seeded-only]` from the repository root, with the v1
 * tags fetched. The full run takes a few minutes: it builds a store with every release from v1.4.0
 * on. `--seeded-only` builds only the seeded stores, and keeps every `formats/*.sql` file and its
 * manifest entry as they are.
 *
 * Each store is built by the code of its release: the script exports that tag's `src/main` and
 * `src/shared` into `out/v1stores/<tag>/` and runs `scripts/lib/v1StoreChild.ts` against it in its
 * own process. The npm packages come from this checkout's `node_modules`, so a fixture shows what
 * the release's code writes, not a byte copy of a store a user had.
 *
 * Two kinds:
 * - `formats/<tag>.sql`: the store a release creates on its first launch, one per distinct schema.
 *   The script builds the fresh store of every tag from v1.4.0 to the newest v1 tag, groups the
 *   tags by their exact CREATE statements, and keeps the first tag of each group. The manifest
 *   lists every member tag. Releases before 1.4.0 wrote other files (`monghoul-v5.db`,
 *   `monghoul-v6.db`) that 1.4.0 left behind, so no v1.14.1 store can come from them.
 * - `seeded/<name>.sql`: a store with synthetic user data written through the release's own
 *   repositories, one per secret format. Every value is invented; see the README there. A seed
 *   step that fails stops the run. The manifest lists the steps that ran (`seeded`) and the
 *   features the release does not have yet (`absent`).
 *
 * The fixtures are committed. Re-run this only to add a fixture or after a change to the
 * generator: every file it writes changes on a re-run, because the stores hold random IDs,
 * timestamps and (in the seeded ones) random IVs. A change to the seed steps alone needs only
 * `--seeded-only`. The manifest's `formatsFrom` names the run that wrote the format fixtures.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { $ } from 'bun';

const ROOT = resolve(import.meta.dir, '..');
const WORK = join(ROOT, 'out', 'v1stores');
const OUT = join(ROOT, 'tests', 'fixtures', 'v1Stores');
const CHILD = join(ROOT, 'scripts', 'lib', 'v1StoreChild.ts');
const GENERATOR_FILES = [
  'scripts/v1-store-fixtures.ts',
  'scripts/lib/v1StoreChild.ts',
  'scripts/lib/v1StoreSeedData.ts',
  'scripts/lib/sqliteSqlDump.ts'
];
const FIRST_SUPPORTED = [1, 4, 0];
const SEEDED_ONLY = process.argv.includes('--seeded-only');

// The manifest names the commit that holds the generator. With uncommitted generator edits that
// commit holds other code, and the recorded hash matches no revision.
const dirty = (await $`git -C ${ROOT} status --porcelain -- ${GENERATOR_FILES}`.text()).trim();
if (dirty) {
  console.error(`commit the generator files first; they have uncommitted edits:\n${dirty}`);
  process.exit(1);
}
const generatorRevision = (await $`git -C ${ROOT} rev-parse --short HEAD`.text()).trim();
// Hashed now, with the check above, so an edit during a long run cannot reach the record.
const generatorSha256 = createHash('sha256')
  .update(GENERATOR_FILES.map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n'))
  .digest('hex');

/** One seeded store per secret format a v1 release writes. */
const SEEDED = [
  { name: 'v1.4.19-plaintext', tag: 'v1.4.19', mode: 'plaintext' },
  { name: 'v1.11.0-legacy', tag: 'v1.11.0', mode: 'legacy' },
  { name: 'v1.14.1-legacy', tag: 'v1.14.1', mode: 'legacy' },
  { name: 'v1.14.1-keychain', tag: 'v1.14.1', mode: 'keychain' }
] as const;

interface ManifestEntry {
  file: string;
  tag: string;
  kind: 'format' | 'seeded';
  secrets: string;
  sha256: string;
  members?: string[];
  seeded?: string[];
  absent?: string[];
}

/**
 * The generator run that wrote a set of fixtures: the commit that held the generator, the files
 * that make up the generator then, and the SHA-256 of those files joined by a newline.
 */
interface Run {
  generatedOn: string;
  generatorRevision: string;
  generatorSha256: string;
  generatorFiles: string[];
}

interface Manifest extends Run {
  formatsFrom?: Run;
  fixtures: ManifestEntry[];
}

function version(tag: string): number[] {
  return tag.replace(/^v/, '').split('.').map(Number);
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function exportTag(tag: string): Promise<string> {
  const dir = join(WORK, tag);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  // `tar` runs in the target directory rather than taking it as an argument: Git for Windows'
  // `tar` reads `C:` in a path as a remote host.
  await $`git -C ${ROOT} archive ${tag} src/main src/shared | tar -x`.cwd(dir).quiet();
  // The release's own aliases, so `@shared/...` resolves to the exported tree, not to HEAD.
  writeFileSync(
    join(dir, 'tsconfig.json'),
    `${JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@shared/*': ['./src/shared/*'], '@main/*': ['./src/main/*'] } } })}\n`
  );
  return dir;
}

function build(
  tagDir: string,
  tag: string,
  mode: string,
  name: string
): { sql: string; report: { seeded: string[]; absent: string[]; skipped: string[] } } {
  const data = join(WORK, '_data', name);
  rmSync(data, { recursive: true, force: true });
  mkdirSync(data, { recursive: true });
  const sqlPath = join(WORK, '_data', `${name}.sql`);
  const reportPath = join(WORK, '_data', `${name}.json`);
  rmSync(sqlPath, { force: true });
  rmSync(reportPath, { force: true });
  const child = Bun.spawnSync(['bun', CHILD, tagDir, tag, mode, sqlPath, reportPath], {
    cwd: tagDir,
    env: { ...process.env, MONGHOUL_DATA_DIR: data, LOG_LEVEL: 'silent' },
    stdout: 'pipe',
    stderr: 'pipe'
  });
  // The child's exit code is not the signal: the release's logger can throw from its exit hook
  // after the outputs are written. A missing output is.
  if (!existsSync(sqlPath) || !existsSync(reportPath)) {
    throw new Error(`${name}: the child wrote no store\n${child.stderr.toString().slice(-2000)}`);
  }
  return {
    sql: readFileSync(sqlPath, 'utf8'),
    report: JSON.parse(readFileSync(reportPath, 'utf8'))
  };
}

function secretsOf(tag: string): string {
  const v = version(tag);
  if (compare(v, [1, 4, 20]) < 0) return 'plaintext';
  if (compare(v, [1, 12, 0]) < 0) return 'legacy (connection fields)';
  return 'keychain or legacy, by the launch state';
}

/**
 * The CREATE statements of a dump, which come before its first row: what makes two releases'
 * schemas the same format. A statement spans several lines, so the whole section is compared.
 */
function schemaOf(sql: string): string {
  const firstRow = sql.indexOf('\nINSERT INTO ');
  return firstRow === -1 ? sql : sql.slice(0, firstRow);
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const exported = new Map<string, string>();
async function tagDir(tag: string): Promise<string> {
  let dir = exported.get(tag);
  if (!dir) {
    dir = await exportTag(tag);
    exported.set(tag, dir);
  }
  return dir;
}

/** The survey: a fresh store per tag, grouped by schema in tag order. */
async function survey(): Promise<ManifestEntry[]> {
  const tags = (await $`git -C ${ROOT} tag --list ${'v1.*'}`.text())
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => /^v1\.\d+\.\d+$/.test(t) && compare(version(t), FIRST_SUPPORTED) >= 0)
    .sort((a, b) => compare(version(a), version(b)));

  // A format the new survey does not produce must not survive from an older run.
  rmSync(join(OUT, 'formats'), { recursive: true, force: true });
  mkdirSync(join(OUT, 'formats'), { recursive: true });

  const groups: { schema: string; members: string[]; sql: string }[] = [];
  for (const tag of tags) {
    const { sql } = build(await tagDir(tag), tag, 'fresh', tag);
    const schema = schemaOf(sql);
    const last = groups.at(-1);
    if (last && last.schema === schema) last.members.push(tag);
    else groups.push({ schema, members: [tag], sql });
    process.stdout.write(`${tag} `);
  }
  console.log(`\n${tags.length} tags, ${groups.length} schema formats`);

  return groups.map((group) => {
    const tag = group.members[0] as string;
    const file = `formats/${tag}.sql`;
    writeFileSync(join(OUT, file), group.sql);
    return {
      file,
      tag,
      kind: 'format',
      secrets: secretsOf(tag),
      sha256: sha256(group.sql),
      members: group.members
    };
  });
}

/**
 * The format entries of the committed manifest, unchanged, for `--seeded-only`. It stops when a
 * format file no longer matches its hash, because the run would then record a wrong one.
 */
function committedFormats(previous: Manifest): ManifestEntry[] {
  const formats = previous.fixtures.filter((f) => f.kind === 'format');
  for (const format of formats) {
    if (sha256(readFileSync(join(OUT, format.file), 'utf8')) !== format.sha256) {
      throw new Error(`${format.file} does not match its manifest hash; run the full survey`);
    }
  }
  console.log(`kept ${formats.length} format fixtures from the committed manifest`);
  return formats;
}

const previous: Manifest | null = SEEDED_ONLY
  ? JSON.parse(readFileSync(join(OUT, 'manifest.json'), 'utf8'))
  : null;
const manifest: ManifestEntry[] = previous ? committedFormats(previous) : await survey();
mkdirSync(join(OUT, 'seeded'), { recursive: true });

for (const fixture of SEEDED) {
  const { sql, report } = build(await tagDir(fixture.tag), fixture.tag, fixture.mode, fixture.name);
  if (report.skipped.length > 0) {
    throw new Error(`${fixture.name}: a seed step failed\n${report.skipped.join('\n')}`);
  }
  const file = `seeded/${fixture.name}.sql`;
  writeFileSync(join(OUT, file), sql);
  manifest.push({
    file,
    tag: fixture.tag,
    kind: 'seeded',
    secrets: fixture.mode,
    sha256: sha256(sql),
    seeded: report.seeded,
    absent: report.absent
  });
  console.log(
    `seeded  ${fixture.name}: ${report.seeded.length} steps, ${report.absent.length} absent`
  );
}

const run: Run = {
  generatedOn: new Date().toISOString().slice(0, 10),
  generatorRevision,
  generatorSha256,
  generatorFiles: GENERATOR_FILES
};
const formatsFrom: Run = previous
  ? (previous.formatsFrom ?? {
      generatedOn: previous.generatedOn,
      generatorRevision: previous.generatorRevision,
      generatorSha256: previous.generatorSha256,
      generatorFiles: previous.generatorFiles
    })
  : run;
const written: Manifest = { ...run, formatsFrom, fixtures: manifest };
const manifestPath = join(OUT, 'manifest.json');
writeFileSync(manifestPath, `${JSON.stringify(written, null, 2)}\n`);
// The repository's formatter, so a run leaves the manifest as the format check wants it.
const formatted = await $`bunx biome format --write ${manifestPath}`.cwd(ROOT).quiet().nothrow();
if (formatted.exitCode !== 0) {
  console.warn('biome could not format the manifest; run `bun run format` before committing');
}
console.log(`wrote ${manifest.length} fixtures to ${OUT}`);
