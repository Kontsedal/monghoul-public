#!/usr/bin/env bun
/**
 * Signs the updater files of a release with the updater key, in a job that installs nothing.
 *
 * ```sh
 * bun --no-install scripts/release/release-sign-updates.ts v3.0.0 --dir <release files> \
 *   --hashes <folder of updater-files.*.json> --out <folder for the .sig files>
 * ```
 *
 * Each build leg leaves its updater files and a list with their SHA-256 (`release-build.ts
 * --sign-updates-later`). This script checks that the folder holds exactly the five updater files
 * and that each matches its list, before it reads the key. Then it signs each file, checks every
 * signature against `plugins.updater.pubkey`, and writes the `.sig` files to `--out`.
 *
 * The key comes from `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. It
 * imports only Bun, Node built-ins and repository files, so it runs with no `node_modules`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { blake2bFile, parsePublicKey, signatureProblem } from '../lib/release/minisign';
import { versionOfTag } from '../lib/release/releaseDraft';
import { hashFile, updaterAssets, updaterPublicKey } from '../lib/release/releaseFolder';
import {
  decodeUpdaterKey,
  publicKeyFile,
  signUpdate,
  updaterHashProblems
} from '../lib/release/updaterSign';

const ROOT = join(import.meta.dir, '..', '..');

function fail(message: string): never {
  console.error(`\n❌ ${message}`);
  process.exit(1);
}

function folder(name: string): string {
  const value = (() => {
    const i = process.argv.indexOf(name);
    return i === -1 ? undefined : process.argv[i + 1];
  })();
  if (!value) fail(`Pass ${name} <folder>.`);
  return isAbsolute(value) ? value : join(ROOT, value);
}

async function main(): Promise<void> {
  const tag = process.argv[2] ?? '';
  const version = versionOfTag(tag) ?? fail(`Pass a release tag such as v3.0.0, not "${tag}".`);
  const dir = folder('--dir');
  const hashesDir = folder('--hashes');
  const out = folder('--out');

  const expected = [...updaterAssets(version)].sort();
  const lists = readdirSync(hashesDir)
    .filter((name) => /^updater-files\..+\.json$/.test(name))
    .map(
      (name) => JSON.parse(readFileSync(join(hashesDir, name), 'utf8')) as Record<string, string>
    );
  const actual: Record<string, string> = {};
  for (const name of expected) {
    if (existsSync(join(dir, name))) actual[name] = await hashFile(join(dir, name));
  }
  const problems = updaterHashProblems(expected, lists, actual);
  if (problems.length > 0)
    fail(`The updater files do not match the builds:\n  ${problems.join('\n  ')}`);

  // Only now is the key read.
  const keyText =
    process.env['TAURI_SIGNING_PRIVATE_KEY'] ?? fail('TAURI_SIGNING_PRIVATE_KEY is not set.');
  const key = decodeUpdaterKey(keyText, process.env['TAURI_SIGNING_PRIVATE_KEY_PASSWORD'] ?? '');
  const configured = updaterPublicKey();
  const publicKey = parsePublicKey(configured);
  const payload = (file: string) => Buffer.from(file, 'base64').toString('utf8').split('\n')[1];
  if (payload(publicKeyFile(key)) !== payload(configured)) {
    fail(`The key is not the updater key in tauri.conf.json (${publicKey.keyId}).`);
  }

  mkdirSync(out, { recursive: true });
  const timestamp = Math.floor(Date.now() / 1000);
  for (const name of expected) {
    const hash = await blake2bFile(join(dir, name));
    const sig = signUpdate(key, hash, name, timestamp);
    const problem = signatureProblem(sig, publicKey, hash);
    if (problem) fail(`The new signature of ${name} does not verify: ${problem}`);
    writeFileSync(join(out, `${name}.sig`), sig);
    console.log(`✅ ${name}.sig`);
  }
}

if (import.meta.main) await main();
