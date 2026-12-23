/**
 * Generate the 2.0 store fixture in `tests/fixtures/v2Stores/`.
 *
 * Usage: `bun scripts/v2-store-fixture.ts` from the repository root.
 *
 * The 2.0 code makes the store, not today's head: the script exports `src/main` and `src/shared`
 * at `REF` (the 2.0 storage, whose last stage is `m07-tabs-drop-page-size`) into
 * `out/v2stores/<ref>/`, with that revision's `package.json`, and runs
 * `scripts/lib/v2StoreChild.ts` against it in its own process. The store starts as the v1 seeded
 * fixture `v1.14.1-legacy`, so it also holds 1.x data upgraded by the 2.0 stages. The npm packages
 * come from this checkout's `node_modules`.
 *
 * A run is repeatable: the same `REF`, input and generator give the same dump bytes (the child
 * fixes the clock and the random sources). The manifest records the ref, the input and its hash,
 * the generator files and their hash, the dump's hash, and what the child wrote.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { $ } from 'bun';

const ROOT = resolve(import.meta.dir, '..');
/** The commit of the 2.0 storage. */
const REF = '8b1b7da67';
const INPUT = 'tests/fixtures/v1Stores/seeded/v1.14.1-legacy.sql';
const FIXTURE = 'v2.0-mg01.sql';
const WORK = join(ROOT, 'out', 'v2stores');
const OUT = join(ROOT, 'tests', 'fixtures', 'v2Stores');
const CHILD = join(ROOT, 'scripts', 'lib', 'v2StoreChild.ts');
const GENERATOR_FILES = [
  'scripts/v2-store-fixture.ts',
  'scripts/lib/v2StoreChild.ts',
  'scripts/lib/sqliteSqlDump.ts'
];

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// The manifest names the commit that holds the generator, so the generator must be committed.
const dirty = (await $`git -C ${ROOT} status --porcelain -- ${GENERATOR_FILES}`.text()).trim();
if (dirty) {
  console.error(`commit the generator files first; they have uncommitted edits:\n${dirty}`);
  process.exit(1);
}
const generatorRevision = (await $`git -C ${ROOT} rev-parse --short HEAD`.text()).trim();
const generatorSha256 = sha256(
  GENERATOR_FILES.map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n')
);
const refRevision = (await $`git -C ${ROOT} rev-parse --short ${REF}`.text()).trim();

// The 2.0 tree.
const tree = join(WORK, REF);
rmSync(tree, { recursive: true, force: true });
mkdirSync(tree, { recursive: true });
// `tar` runs in the target directory: Git for Windows' `tar` reads `C:` in a path as a host.
await $`git -C ${ROOT} archive ${REF} src/main src/shared | tar -x`.cwd(tree).quiet();
// The 2.0 code reads its version from `package.json` (`platform/version.ts`), and the ledger
// records it: the ref's own file, not this checkout's.
const refPackage = await $`git -C ${ROOT} show ${REF}:package.json`.text();
writeFileSync(join(tree, 'package.json'), refPackage);
/**
 * The npm packages the child ran with: each runtime dependency of the ref, with the ref's range and
 * the version this checkout's `node_modules` holds. A later run on other versions shows in the
 * manifest's diff.
 */
const packages = Object.fromEntries(
  Object.entries(
    (JSON.parse(refPackage) as { dependencies?: Record<string, string> }).dependencies ?? {}
  )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, range]) => {
      const installed = join(ROOT, 'node_modules', name, 'package.json');
      const version = existsSync(installed)
        ? (JSON.parse(readFileSync(installed, 'utf8')) as { version: string }).version
        : null;
      return [name, { ref: range, installed: version }];
    })
);
writeFileSync(
  join(tree, 'tsconfig.json'),
  `${JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@shared/*': ['./src/shared/*'], '@main/*': ['./src/main/*'] } } })}\n`
);

const data = join(WORK, '_data');
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
const sqlPath = join(WORK, `${FIXTURE}.out`);
const reportPath = join(WORK, 'report.json');
rmSync(sqlPath, { force: true });
rmSync(reportPath, { force: true });
const child = Bun.spawnSync(['bun', CHILD, tree, join(ROOT, INPUT), sqlPath, reportPath], {
  cwd: tree,
  env: { ...process.env, MONGHOUL_DATA_DIR: data, LOG_LEVEL: 'silent' },
  stdout: 'pipe',
  stderr: 'pipe'
});
// A missing output is the failure signal, as in the v1 generator: the 2.0 logger can throw from
// its exit hook after the outputs are written.
if (!existsSync(sqlPath) || !existsSync(reportPath)) {
  console.error(`the child wrote no store (exit ${child.exitCode})`);
  console.error(child.stderr.toString().slice(-2000));
  process.exit(1);
}
const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
  written: Record<string, string>;
  failed: string[];
  counts: Record<string, number>;
};
if (report.failed.length > 0) {
  console.error(`a step failed:\n${report.failed.join('\n')}`);
  process.exit(1);
}

const sql = readFileSync(sqlPath, 'utf8');
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, FIXTURE), sql);
const manifest = {
  generatedOn: new Date().toISOString().slice(0, 10),
  generatorRevision,
  generatorSha256,
  generatorFiles: GENERATOR_FILES,
  packages,
  fixtures: [
    {
      file: FIXTURE,
      ref: refRevision,
      lastStage: 'm07-tabs-drop-page-size',
      secrets: 'legacy',
      input: { file: INPUT, sha256: sha256(readFileSync(join(ROOT, INPUT), 'utf8')) },
      sha256: sha256(sql),
      written: Object.keys(report.written),
      counts: report.counts
    }
  ]
};
const manifestPath = join(OUT, 'manifest.json');
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
const formatted = await $`bunx biome format --write ${manifestPath}`.cwd(ROOT).quiet().nothrow();
if (formatted.exitCode !== 0) {
  console.warn('biome could not format the manifest; run `bun run format` before committing');
}
console.log(`wrote ${FIXTURE}: ${Object.keys(report.written).length} steps, sha256 ${sha256(sql)}`);
