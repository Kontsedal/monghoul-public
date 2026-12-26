/**
 * Reads a folder of release files into what `verifyRelease` checks. `release-assemble.ts` and
 * `release-verify.ts files` use it, so a local check and the CI check read a folder the same way.
 */
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blake2bFile } from './minisign';
import { CHECKSUMS, MANIFEST, PKGBUILD, UPDATER_PLATFORMS, updaterAsset } from './releaseDraft';
import type { ReleaseContents } from './releaseVerify';

/** `plugins.updater.pubkey` of `src-tauri/tauri.conf.json`: the key the app checks updates with. */
export function updaterPublicKey(): string {
  const conf = join(import.meta.dir, '..', '..', '..', 'src-tauri', 'tauri.conf.json');
  return JSON.parse(readFileSync(conf, 'utf8')).plugins.updater.pubkey;
}

/** The asset names the updater downloads for `version`. */
export function updaterAssets(version: string): Set<string> {
  return new Set(Object.keys(UPDATER_PLATFORMS).map((platform) => updaterAsset(platform, version)));
}

/** The SHA-256 of a file in lower-case hex, read as a stream so an installer is not held whole. */
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The small text files the checks read: these three, and every signature. */
export function isTextAsset(name: string): boolean {
  return [MANIFEST, CHECKSUMS, PKGBUILD].includes(name) || name.endsWith('.sig');
}

export async function readReleaseFolder(
  dir: string,
  version: string,
  markedPrerelease: boolean
): Promise<ReleaseContents> {
  const names = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const texts: Record<string, string> = {};
  const hashes: Record<string, string> = {};
  const blake2b: Record<string, string> = {};
  const signed = updaterAssets(version);
  for (const name of names) {
    if (isTextAsset(name)) texts[name] = readFileSync(join(dir, name), 'utf8');
    hashes[name] = await hashFile(join(dir, name));
    if (signed.has(name)) blake2b[name] = (await blake2bFile(join(dir, name))).toString('hex');
  }
  return {
    version,
    markedPrerelease,
    names,
    texts,
    hashes,
    updater: { publicKey: updaterPublicKey(), blake2b }
  };
}
