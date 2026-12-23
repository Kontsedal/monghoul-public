/**
 * A remote image of a Markdown preview, read by the sidecar when the user asks for it.
 *
 * The window's Content Security Policy loads images only from the app and `data:` URLs, so a
 * Markdown image from the internet shows as a placeholder with a Load button. Load asks this
 * reader, which answers the image as a `data:` URL. A Markdown note can come from a shared file
 * or an AI assistant, so the read is bounded: it runs only on the user's click, takes `https:`
 * only, refuses a host that resolves to a loopback, private, link-local or other local address,
 * follows no redirect, sends no credential, takes only an image type, and stops at a size cap and
 * a timeout. A host whose DNS answer changes between the check and the request is the one gap
 * left; the click and the https-only rule narrow it.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 5 * 1024 * 1024;

const LOCAL = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  LOCAL.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b:1::', 48],
  ['2001::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
] as const) {
  LOCAL.addSubnet(network, prefix, 'ipv6');
}

/**
 * The IPv4 address inside an IPv6 one, however it is written: mapped (`::ffff:0:0/96`), compatible
 * (`::/96`) or NAT64 (`64:ff9b::/96`). A host can name a local IPv4 address in any of these forms.
 */
function embeddedIpv4(address: string): string | null {
  // The URL parser writes an IPv6 address in hexadecimal groups, a dotted tail included.
  const host = new URL(`http://[${address.replace(/%.*$/, '')}]/`).hostname.slice(1, -1);
  const match = /^(?:::ffff:|::|64:ff9b::)(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/.exec(host);
  if (!match) return null;
  const high = Number.parseInt(match[1] ?? '0', 16);
  const low = Number.parseInt(match[2] ?? '0', 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

/** True for an address on the internet: not loopback, private, link-local, shared or multicast. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  const embedded = family === 6 ? embeddedIpv4(address) : null;
  if (embedded !== null) return isPublicAddress(embedded);
  return !LOCAL.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

type ImageAnswer = { dataUrl: string } | { error: string };
export type ImageFetcher = (url: string) => Promise<ImageAnswer>;

/** The body's bytes, or `null` past `maxBytes`. */
async function cappedBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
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
  return Buffer.concat(chunks);
}

export function createImageFetcher(
  options: {
    fetch?: typeof fetch;
    /** Every address a host name resolves to. */
    lookup?: (host: string) => Promise<string[]>;
    timeoutMs?: number;
    maxBytes?: number;
  } = {}
): ImageFetcher {
  const fetchFn = options.fetch ?? fetch;
  const lookup =
    options.lookup ??
    (async (host: string) => (await dnsLookup(host, { all: true })).map((entry) => entry.address));
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;

  return async (url) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { error: 'The image address is not a URL.' };
    }
    if (parsed.protocol !== 'https:') return { error: 'Only https images are loaded.' };
    try {
      const host = parsed.hostname.replace(/^\[|\]$/g, '');
      const addresses = isIP(host) ? [host] : await lookup(host);
      if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
        return { error: 'The image is on a local or private address, which is not loaded.' };
      }
      const response = await fetchFn(parsed.href, {
        headers: { Accept: 'image/*', 'User-Agent': 'Monghoul' },
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) return { error: `The server answered ${response.status}.` };
      const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim() ?? '';
      if (!type.startsWith('image/')) return { error: 'The address is not an image.' };
      const bytes = await cappedBytes(response, maxBytes);
      if (bytes === null) return { error: 'The image is larger than 5 MB.' };
      return { dataUrl: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { error: `The image could not be read: ${message}` };
    }
  };
}
