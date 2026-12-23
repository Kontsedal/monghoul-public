/**
 * The release notes, read from GitHub's public releases API for the renderer. The webview connects
 * only to the app and its sidecar (`connect-src` in `src-tauri/tauri.conf.json`), so the read is
 * here. It sends no credential and no cookie, gives up after its timeout, refuses a page past its
 * size cap, and answers only the version and the notes of each published release.
 */

import {
  compareParsed,
  type PublishedRelease,
  parseVersion,
  RELEASES_REPO
} from '@shared/releaseVersions';
import z from 'zod';

export const RELEASES_API = `https://api.github.com/repos/${RELEASES_REPO}/releases`;

/** GitHub's largest page. */
const PAGE_SIZE = 100;
/** A stop for the page loop. Five pages is 500 releases, far more than the repo holds. */
const MAX_PAGES = 5;
const TIMEOUT_MS = 10_000;
/** A page of 100 releases with long notes is well under this. */
const MAX_BYTES = 4 * 1024 * 1024;
/** One release's notes past this are left out rather than shown cut. */
const MAX_BODY_CHARS = 200_000;

const releaseSchema = z.object({
  tag_name: z.string().min(1).max(64),
  body: z.string().nullish(),
  draft: z.boolean().optional()
});

/** The published releases down to `from`, newest first. `null` on any failed page. */
export type ReleasesReader = (from: string) => Promise<PublishedRelease[] | null>;

/** The page's text, or `null` when it is past `maxBytes`. */
async function cappedText(response: Response, maxBytes: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export function createReleasesReader(
  options: { fetch?: typeof fetch; url?: string; timeoutMs?: number; maxBytes?: number } = {}
): ReleasesReader {
  const fetchFn = options.fetch ?? fetch;
  const url = options.url ?? RELEASES_API;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;

  async function page(n: number): Promise<unknown[] | null> {
    const response = await fetchFn(`${url}?per_page=${PAGE_SIZE}&page=${n}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Monghoul' },
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return null;
    const text = await cappedText(response, maxBytes);
    if (text === null) return null;
    const data: unknown = JSON.parse(text);
    return Array.isArray(data) ? data : null;
  }

  return async (from) => {
    try {
      const lower = parseVersion(from);
      const out: PublishedRelease[] = [];
      for (let n = 1; n <= MAX_PAGES; n += 1) {
        const items = await page(n);
        if (!items) return null;
        let reachedFrom = false;
        for (const item of items) {
          const parsed = releaseSchema.safeParse(item);
          if (!parsed.success || parsed.data.draft === true) continue;
          const version = parsed.data.tag_name.replace(/^v/, '');
          const body = parsed.data.body ?? null;
          out.push({ version, body: body !== null && body.length <= MAX_BODY_CHARS ? body : null });
          const at = parseVersion(version);
          if (lower && at && compareParsed(at, lower) <= 0) reachedFrom = true;
        }
        if (reachedFrom || items.length < PAGE_SIZE) break;
      }
      return out;
    } catch {
      // No network, a timeout, or a page that is not JSON: the next launch tries again.
      return null;
    }
  };
}
