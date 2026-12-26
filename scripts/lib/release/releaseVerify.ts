/**
 * The checks a release must pass before it is published. `release-verify.ts` runs them on a
 * folder of release files and on the draft in GitHub, so the two cannot disagree.
 */

import { archPkgbuildProblems } from './archPackage';
import { type MinisignPublicKey, parsePublicKey, signatureProblem } from './minisign';
import {
  CHECKSUMS,
  isPrerelease,
  isVersion,
  MANIFEST,
  PKGBUILD,
  RELEASE_REPO,
  releaseAssets,
  UPDATER_PLATFORMS,
  updaterAsset
} from './releaseDraft';
import { assetUrl, parseSha256sums } from './releaseManifest';

/** One release, as the checks see it. */
export interface ReleaseContents {
  version: string;
  /** How the release is marked: a pre-release, or a final release. */
  markedPrerelease: boolean;
  /** Every asset name. */
  names: string[];
  /** The text of `latest.json`, `SHA256SUMS`, `PKGBUILD` and every `.sig` file that exists. */
  texts: Record<string, string>;
  /** The SHA-256 of each asset, in lower-case hex. */
  hashes: Record<string, string>;
  /** What the updater signatures are checked with. */
  updater: {
    /** `plugins.updater.pubkey` of `tauri.conf.json`. */
    publicKey: string;
    /** The BLAKE2b-512 hash of each updater asset, in lower-case hex. */
    blake2b: Record<string, string>;
  };
  repo?: string;
}

/** The problems that stop the release. Empty means it may be published. */
export function verifyRelease(release: ReleaseContents): string[] {
  const { version } = release;
  if (!isVersion(version)) return [`${version} is not a version.`];
  return [
    ...markProblems(release),
    ...assetSetProblems(release),
    ...signatureProblems(release),
    ...updaterSignatureProblems(release),
    ...manifestProblems(release),
    ...checksumProblems(release),
    ...pkgbuildProblems(release)
  ];
}

function markProblems({ version, markedPrerelease }: ReleaseContents): string[] {
  if (isPrerelease(version) && !markedPrerelease) {
    return [`v${version} has a pre-release part, so it must be marked a pre-release.`];
  }
  if (!isPrerelease(version) && markedPrerelease) {
    return [`v${version} is a final version, so it must not be marked a pre-release.`];
  }
  return [];
}

function assetSetProblems({ version, names }: ReleaseContents): string[] {
  const expected = releaseAssets(version);
  const have = new Set(names);
  const missing = expected.filter((name) => !have.has(name));
  const unexpected = names.filter((name) => !expected.includes(name)).sort();
  return [
    ...(missing.length > 0 ? [`Missing: ${missing.join(', ')}`] : []),
    ...(unexpected.length > 0 ? [`Not part of a release: ${unexpected.join(', ')}`] : [])
  ];
}

/**
 * Every `.sig` in a release is an updater file's signature, and the check below verifies each one.
 * A `.sig` beside any other file is refused, whoever made it: a build leg signs with a throwaway
 * key, so no published key could verify it.
 */
function signatureProblems({ version, names, texts }: ReleaseContents): string[] {
  const updaterSigs = Object.keys(UPDATER_PLATFORMS).map(
    (platform) => `${updaterAsset(platform, version)}.sig`
  );
  const problems: string[] = [];
  for (const name of names.filter((n) => n.endsWith('.sig'))) {
    if (!updaterSigs.includes(name)) {
      problems.push(`${name} is not the signature of an updater file.`);
    } else if (!texts[name]?.trim()) {
      problems.push(`${name} is empty.`);
    }
  }
  return problems;
}

/** Each updater asset's signature must verify against the updater key, as the app checks it. */
function updaterSignatureProblems({ version, texts, updater }: ReleaseContents): string[] {
  let key: MinisignPublicKey;
  try {
    key = parsePublicKey(updater.publicKey);
  } catch (error) {
    return [`The updater public key cannot be read: ${(error as Error).message}`];
  }
  const problems: string[] = [];
  for (const platform of Object.keys(UPDATER_PLATFORMS)) {
    const asset = updaterAsset(platform, version);
    const sig = texts[`${asset}.sig`];
    // A missing or empty signature is reported by the checks above.
    if (!sig?.trim()) continue;
    const hash = updater.blake2b[asset];
    if (hash === undefined) {
      problems.push(`${asset} has no BLAKE2b-512 hash, so ${asset}.sig cannot be checked.`);
      continue;
    }
    const problem = signatureProblem(sig, key, Buffer.from(hash, 'hex'));
    if (problem) problems.push(`${asset}.sig does not verify: ${problem}`);
  }
  return problems;
}

function manifestProblems(release: ReleaseContents): string[] {
  const { version, names, texts } = release;
  const text = texts[MANIFEST];
  if (text === undefined) return names.includes(MANIFEST) ? [`${MANIFEST} was not read.`] : [];
  let manifest: {
    version?: unknown;
    platforms?: Record<string, { url?: unknown; signature?: unknown }>;
  };
  try {
    manifest = JSON.parse(text);
  } catch {
    return [`${MANIFEST} is not valid JSON.`];
  }
  const problems: string[] = [];
  if (manifest.version !== `v${version}`) {
    problems.push(`${MANIFEST} names ${String(manifest.version)}, not v${version}.`);
  }
  const platforms = manifest.platforms ?? {};
  const wanted = Object.keys(UPDATER_PLATFORMS);
  const extra = Object.keys(platforms).filter((p) => !wanted.includes(p));
  if (extra.length > 0) problems.push(`${MANIFEST} has unknown platforms: ${extra.join(', ')}`);
  for (const platform of wanted) {
    const entry = platforms[platform];
    if (!entry) {
      problems.push(`${MANIFEST} has no ${platform}, so its users get no update.`);
      continue;
    }
    const url = String(entry.url);
    const asset = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
    if (platform === 'windows-x86_64' && asset.endsWith('.msi')) {
      problems.push(
        `${MANIFEST} names the MSI for Windows. The updater needs the NSIS setup .exe.`
      );
    }
    const expectedUrl = assetUrl(
      version,
      updaterAsset(platform, version),
      release.repo ?? RELEASE_REPO
    );
    if (url !== expectedUrl) problems.push(`${platform} URL is ${url}, not ${expectedUrl}.`);
    if (!names.includes(asset))
      problems.push(`${platform} URL names ${asset}, which is not an asset.`);
    const sig = texts[`${asset}.sig`]?.trim();
    if (sig === undefined) {
      problems.push(`${platform}: there is no ${asset}.sig to compare with.`);
    } else if (entry.signature !== sig) {
      problems.push(`${platform} signature is not the text of ${asset}.sig.`);
    }
  }
  return problems;
}

/** A missing `PKGBUILD` is reported by `assetSetProblems`. */
function pkgbuildProblems({ version, names, texts, hashes }: ReleaseContents): string[] {
  if (!names.includes(PKGBUILD)) return [];
  const sha256 = hashes[updaterAsset('linux-x86_64-deb', version)];
  const text = texts[PKGBUILD];
  if (text === undefined || sha256 === undefined) return [`${PKGBUILD} was not checked.`];
  return archPkgbuildProblems(text, { version, sha256 });
}

function checksumProblems({ names, texts, hashes }: ReleaseContents): string[] {
  const text = texts[CHECKSUMS];
  if (text === undefined) return names.includes(CHECKSUMS) ? [`${CHECKSUMS} was not read.`] : [];
  const { sums, problems } = parseSha256sums(text);
  const covered = names.filter((name) => name !== CHECKSUMS);
  for (const name of covered) {
    const listed = sums[name];
    if (listed === undefined) {
      problems.push(`${CHECKSUMS} does not list ${name}.`);
    } else if (hashes[name] === undefined) {
      problems.push(`${name} has no hash to compare with ${CHECKSUMS}.`);
    } else if (hashes[name] !== listed) {
      problems.push(`${name} does not match its ${CHECKSUMS} line.`);
    }
  }
  for (const name of Object.keys(sums)) {
    if (!covered.includes(name))
      problems.push(`${CHECKSUMS} lists ${name}, which is not an asset.`);
  }
  return problems;
}
