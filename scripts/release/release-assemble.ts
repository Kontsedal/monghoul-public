#!/usr/bin/env bun
/**
 * Turn a folder of build files into a complete release folder: SBOMs, `latest.json`, the Arch
 * `PKGBUILD` and `SHA256SUMS`, then the draft's checks. Needs `cargo-cyclonedx` on PATH.
 *
 * ```sh
 * bun run release:assemble -- v3.0.0 --dir dist/release
 * bun run release:assemble -- v3.0.0 --dir dist/release --pub-date 2026-12-20T10:00:00Z
 * ```
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { npmComponent, shippedPackageDirs } from '../lib/notices/npmBundle';
import type { Component } from '../lib/notices/render';
import { archPkgbuild } from '../lib/release/archPackage';
import {
  CHECKSUMS,
  isPrerelease,
  MANIFEST,
  notesFile,
  PKGBUILD,
  sbomAssets,
  UPDATER_PLATFORMS,
  updaterAsset,
  versionOfTag
} from '../lib/release/releaseDraft';
import { hashFile, readReleaseFolder } from '../lib/release/releaseFolder';
import { buildManifest, releaseSummary, sha256sums } from '../lib/release/releaseManifest';
import { missingAttestFields, npmBom } from '../lib/release/releaseSbom';
import { verifyRelease } from '../lib/release/releaseVerify';

const ROOT = join(import.meta.dir, '..', '..');
const TAURI_DIR = join(ROOT, 'src-tauri');

function fail(message: string): never {
  console.error(`\n❌ ${message}`);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function writeNpmSbom(path: string, version: string, timestamp: string): Promise<void> {
  const components: Component[] = [];
  for (const [dir, bundles] of await shippedPackageDirs(ROOT)) {
    components.push(npmComponent(ROOT, dir, bundles));
  }
  if (components.length === 0) fail('The npm SBOM found no shipped package.');
  const bom = npmBom({ version, uuid: randomUUID(), timestamp, components });
  writeFileSync(path, `${JSON.stringify(bom, null, 2)}\n`);
  console.log(`  ${components.length} npm packages`);
}

/** `cargo cyclonedx` writes beside `Cargo.toml`, so the file is moved into the release folder. */
async function writeCargoSbom(path: string): Promise<void> {
  const name = 'monghoul-release-sbom';
  const proc = Bun.spawn(
    [
      'cargo',
      'cyclonedx',
      '--format',
      'json',
      '--spec-version',
      '1.6',
      '--target',
      'all',
      '--no-build-deps',
      '--override-filename',
      name,
      '-q'
    ],
    { cwd: TAURI_DIR, stdout: 'inherit', stderr: 'inherit' }
  );
  if ((await proc.exited) !== 0) fail('cargo cyclonedx failed. Is cargo-cyclonedx on PATH?');
  renameSync(join(TAURI_DIR, `${name}.json`), path);
  const count = (JSON.parse(readFileSync(path, 'utf8')).components ?? []).length;
  if (count === 0) fail('The Rust SBOM lists no crate.');
  console.log(`  ${count} Rust crates`);
}

async function main(): Promise<void> {
  const tag = process.argv[2] ?? '';
  const version = versionOfTag(tag);
  if (!version) fail('Pass the tag first: bun run release:assemble -- v3.0.0 --dir <folder>');
  const dirArg = arg('--dir');
  if (!dirArg) fail('Pass the folder of build files with --dir.');
  const dir = isAbsolute(dirArg) ? dirArg : join(ROOT, dirArg);
  if (!existsSync(dir)) fail(`${dir} does not exist.`);
  const pubDate = arg('--pub-date') ?? new Date().toISOString();
  for (const stale of [MANIFEST, CHECKSUMS, PKGBUILD]) rmSync(join(dir, stale), { force: true });

  console.log(`\n🧾 SBOMs for ${tag}`);
  const sboms = sbomAssets(version);
  await writeNpmSbom(join(dir, sboms.npm), version, pubDate);
  await writeCargoSbom(join(dir, sboms.cargo));
  // The attest action would refuse such a file only later, in the job that holds the write token.
  for (const name of Object.values(sboms)) {
    const missing = missingAttestFields(JSON.parse(readFileSync(join(dir, name), 'utf8')));
    if (missing.length > 0) fail(`${name} cannot be attested: it has no ${missing.join(', ')}.`);
  }

  console.log(`\n📝 ${MANIFEST}`);
  const signatures: Record<string, string> = {};
  for (const platform of Object.keys(UPDATER_PLATFORMS)) {
    const sig = `${updaterAsset(platform, version)}.sig`;
    if (existsSync(join(dir, sig))) signatures[sig] = readFileSync(join(dir, sig), 'utf8');
  }
  const log = join(ROOT, notesFile(version));
  if (!existsSync(log)) fail(`${notesFile(version)} does not exist.`);
  let manifest: ReturnType<typeof buildManifest>;
  try {
    manifest = buildManifest({
      version,
      notes: releaseSummary(readFileSync(log, 'utf8')),
      pubDate,
      signatures
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`  ${Object.keys(manifest.platforms).join(', ')}`);

  if (!isPrerelease(version)) {
    console.log(`\n📦 ${PKGBUILD}`);
    const deb = join(dir, updaterAsset('linux-x86_64-deb', version));
    if (!existsSync(deb)) fail(`${deb} does not exist.`);
    const template = readFileSync(join(ROOT, 'packaging', 'arch', PKGBUILD), 'utf8');
    writeFileSync(
      join(dir, PKGBUILD),
      archPkgbuild(template, { version, sha256: await hashFile(deb) })
    );
  }

  console.log(`\n#️⃣  ${CHECKSUMS}`);
  const hashes: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    if (name !== CHECKSUMS) hashes[name] = await hashFile(join(dir, name));
  }
  writeFileSync(join(dir, CHECKSUMS), sha256sums(hashes));
  console.log(`  ${Object.keys(hashes).length} files`);

  console.log('\n🔎 Checking the folder');
  const problems = verifyRelease(await readReleaseFolder(dir, version, isPrerelease(version)));
  if (problems.length > 0) fail(`The release folder is not complete:\n  ${problems.join('\n  ')}`);
  console.log(`\n✅ ${dir} holds a complete ${tag}.`);
}

if (import.meta.main) await main();
