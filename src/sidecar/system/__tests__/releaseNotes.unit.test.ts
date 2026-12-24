import { describe, expect, it } from 'bun:test';
import { createReleasesReader, RELEASES_API } from '@sidecar/system/releaseNotes';

/**
 * The sidecar reads the release notes from GitHub's public releases API, because the webview
 * connects only to the app and its sidecar. It sends no credential, gives up after its timeout or
 * past its size cap, and answers only the version and the notes of each published release.
 */

interface Seen {
  url: string;
  init: RequestInit | undefined;
}

/** A fetch that answers each page from `pages`, and records what it was asked. */
function pagesFetch(pages: unknown[], seen: Seen[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init });
    const page = Number(new URL(String(input)).searchParams.get('page'));
    return new Response(JSON.stringify(pages[page - 1] ?? []), {
      headers: { 'Content-Type': 'application/json' }
    });
  }) as typeof fetch;
}

const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  body: `Monghoul ${tag}`,
  draft: false,
  author: { login: 'someone' },
  assets: [{ browser_download_url: 'https://example.invalid/x' }],
  ...extra
});

describe('the release notes reader', () => {
  it('asks GitHub with no credential and answers only the version and the notes', async () => {
    const seen: Seen[] = [];
    const read = createReleasesReader({
      fetch: pagesFetch([[release('v2.4.0'), release('v2.3.0')]], seen)
    });

    expect(await read('2.3.0')).toEqual([
      { version: '2.4.0', body: 'Monghoul v2.4.0' },
      { version: '2.3.0', body: 'Monghoul v2.3.0' }
    ]);
    expect(seen.map((s) => s.url)).toEqual([`${RELEASES_API}?per_page=100&page=1`]);
    const headers = new Headers(seen[0]?.init?.headers);
    expect([
      headers.get('authorization'),
      headers.get('cookie'),
      seen[0]?.init?.credentials
    ]).toEqual([null, null, 'omit']);
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('skips drafts and entries with no tag, and reads pages until it reaches the old version', async () => {
    const full = Array.from({ length: 100 }, (_, i) => release(`v3.0.${200 - i}`));
    const seen: Seen[] = [];
    const read = createReleasesReader({
      fetch: pagesFetch(
        [full, [release('v3.0.100'), release('v2.9.0', { draft: true }), { body: 'x' }]],
        seen
      )
    });

    const releases = await read('3.0.100');
    expect(releases?.length).toBe(101);
    expect(seen).toHaveLength(2);
  });

  it('answers null for a failed page, a shape that is not a list, a timeout and a page past the size cap', async () => {
    const failing = createReleasesReader({
      fetch: (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch
    });
    const object = createReleasesReader({ fetch: pagesFetch([{ message: 'rate limited' }]) });
    const slow = createReleasesReader({
      timeoutMs: 20,
      fetch: ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        )) as unknown as typeof fetch
    });
    const huge = createReleasesReader({
      maxBytes: 1000,
      fetch: pagesFetch([[release('v2.4.0', { body: 'x'.repeat(5000) })]])
    });

    expect([
      await failing('1.0.0'),
      await object('1.0.0'),
      await slow('1.0.0'),
      await huge('1.0.0')
    ]).toEqual([null, null, null, null]);
  });
});
