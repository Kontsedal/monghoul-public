/** `latest.json` and `SHA256SUMS`, made from the files alone, so no stale entry carries over. */
import { RELEASE_REPO, UPDATER_PLATFORMS, updaterAsset } from './releaseDraft';

/** One platform in `latest.json`. */
export interface UpdaterEntry {
  url: string;
  signature: string;
}

/** The Tauri updater manifest, in the shape every release since 2.0 publishes. */
export interface LatestJson {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, UpdaterEntry>;
}

/** The download URL of one asset of the release for `version`. */
export function assetUrl(version: string, asset: string, repo = RELEASE_REPO): string {
  return `https://github.com/${repo}/releases/download/v${version}/${asset}`;
}

export interface ManifestInput {
  version: string;
  notes: string;
  pubDate: string;
  /** The text of each `.sig` file, by file name. */
  signatures: Record<string, string>;
  repo?: string;
}

/** Throws on a missing or empty signature, since a platform left out stops its updates. */
export function buildManifest(input: ManifestInput): LatestJson {
  const platforms: Record<string, UpdaterEntry> = {};
  for (const platform of Object.keys(UPDATER_PLATFORMS)) {
    const asset = updaterAsset(platform, input.version);
    const signature = input.signatures[`${asset}.sig`]?.trim();
    if (!signature) throw new Error(`No signature for ${asset}: ${asset}.sig is missing or empty.`);
    platforms[platform] = { url: assetUrl(input.version, asset, input.repo), signature };
  }
  return {
    version: `v${input.version}`,
    notes: input.notes,
    pub_date: input.pubDate,
    platforms
  };
}

/** The summary paragraph of a release log: the prose between the title and the first `##`. */
export function releaseSummary(log: string): string {
  const lines = log.replace(/\r\n/g, '\n').split('\n');
  const firstSection = lines.findIndex((line) => line.startsWith('## '));
  const body = lines.slice(1, firstSection === -1 ? lines.length : firstSection);
  return body.join(' ').replace(/\s+/g, ' ').trim();
}

/** `SHA256SUMS` text: one `<hash>  <name>` line per file, sorted by name, as `sha256sum` writes. */
export function sha256sums(hashes: Record<string, string>): string {
  return Object.keys(hashes)
    .sort()
    .map((name) => `${hashes[name]}  ${name}\n`)
    .join('');
}

/** Reads `SHA256SUMS` text. A line that is not `<64 hex>  <name>` is a problem. */
export function parseSha256sums(text: string): {
  sums: Record<string, string>;
  problems: string[];
} {
  const sums: Record<string, string> = {};
  const problems: string[] = [];
  text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .forEach((line, i) => {
      if (line.trim() === '') return;
      const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
      if (!match?.[1] || !match[2]) {
        problems.push(`SHA256SUMS line ${i + 1} is not "<sha256>  <name>": ${line}`);
        return;
      }
      if (match[2] in sums) problems.push(`SHA256SUMS lists ${match[2]} twice.`);
      sums[match[2]] = match[1];
    });
  return { sums, problems };
}
