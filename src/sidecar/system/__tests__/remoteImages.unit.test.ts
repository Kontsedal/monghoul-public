import { describe, expect, it } from 'bun:test';
import { createImageFetcher, isPublicAddress } from '@sidecar/system/remoteImages';

/**
 * A Markdown preview's remote image, read by the sidecar when the user asks for it. The window's
 * Content Security Policy loads no image from the internet, so the sidecar reads it and the
 * preview shows it as a `data:` URL. The read is bounded: https only, a public address only, no
 * redirect, no credential, an image type, a size cap and a timeout.
 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function fetcher(
  answer: () => Response,
  options: { address?: string; maxBytes?: number; timeoutMs?: number } = {}
) {
  const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
  const read = createImageFetcher({
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), init });
      return answer();
    }) as typeof fetch,
    lookup: async () => [options.address ?? '93.184.215.14'],
    ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {})
  });
  return { read, seen };
}

const image = (body: ConstructorParameters<typeof Response>[0] = PNG, type = 'image/png') =>
  new Response(body, { headers: { 'Content-Type': type } });

describe('isPublicAddress', () => {
  it('refuses loopback, private, link-local, shared and multicast addresses', () => {
    const refused = [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::7f00:1',
      '64:ff9b::7f00:1',
      '64:ff9b::10.0.0.1',
      '64:ff9b:1::1',
      '2002:7f00:1::',
      '2001:0:7f00:1::1',
      'fec0::1',
      'fe80::1%eth0'
    ];
    expect(refused.filter(isPublicAddress)).toEqual([]);
    expect(
      ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c', '64:ff9b::5db8:d70e'].every(
        isPublicAddress
      )
    ).toBe(true);
  });
});

describe('the remote image reader', () => {
  it('answers the image as a data URL, asked with no credential and no redirect', async () => {
    const { read, seen } = fetcher(() => image());
    expect(await read('https://example.com/a.png')).toEqual({
      dataUrl: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`
    });
    expect([seen[0]?.init?.credentials, seen[0]?.init?.redirect]).toEqual(['omit', 'manual']);
    expect(new Headers(seen[0]?.init?.headers).get('cookie')).toBeNull();
  });

  it('refuses http, another scheme, a local address, a redirect, a non-image, a large file and a slow one', async () => {
    const said = async (url: string, answer: () => Response, options = {}) =>
      ((await fetcher(answer, options).read(url)) as { error?: string }).error;

    expect(await said('http://example.com/a.png', () => image())).toContain('https');
    expect(await said('file:///etc/passwd', () => image())).toContain('https');
    expect(await said('https://intranet/a.png', () => image(), { address: '10.0.0.5' })).toContain(
      'local'
    );
    expect(
      await said(
        'https://example.com/a.png',
        () => new Response(null, { status: 302, headers: { Location: 'https://10.0.0.5/' } })
      )
    ).toContain('302');
    expect(await said('https://example.com/a', () => image('<html>', 'text/html'))).toContain(
      'not an image'
    );
    expect(
      await said('https://example.com/a.png', () => image(new Uint8Array(5000)), { maxBytes: 1000 })
    ).toContain('larger');
    const slow = createImageFetcher({
      timeoutMs: 20,
      lookup: async () => ['93.184.215.14'],
      fetch: ((_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('The operation timed out.'))
          )
        )) as unknown as typeof fetch
    });
    expect(((await slow('https://example.com/a.png')) as { error: string }).error).toContain(
      'timed out'
    );
  });
});
