/**
 * CORS and origin policy for the MCP port. `*`, or a reflected origin (the same thing with no
 * cookies), would let any open page read MCP responses once it knew the token. So an allowlist:
 * loopback and the Tauri webview. Any other origin is refused outright, because without CORS
 * headers a `no-cors` POST still reaches the handler, and a blind write matters here. CLI clients
 * send no `Origin`, so its absence is allowed: the browser, not the page, sets it.
 */

/** `[::1]` is what `URL` yields for an IPv6 loopback origin; the bare form appears in hand input. */
const LOOPBACK_HOSTS = new Set(['localhost', '[::1]', '::1']);

/**
 * The whole of 127.0.0.0/8, anchored. A `startsWith('127.')` test takes
 * `http://127.0.0.1.evil.example` — a hostname its owner points wherever they like. `URL`
 * normalizes shorthand (`127.1` parses to `127.0.0.1`), so matching the dotted quad loses nothing.
 */
const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/;

/**
 * Headers every MCP response carries. `Authorization` is on the allow list because that is where
 * the token travels; `mcp-session-id`, `mcp-protocol-version` and `last-event-id` are the
 * three the Streamable HTTP transport sets, and a preflight that does not list them fails.
 */
const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Accept, mcp-session-id, mcp-protocol-version, last-event-id',
  'Access-Control-Expose-Headers': 'mcp-session-id',
  'Access-Control-Max-Age': '600',
  Vary: 'Origin'
};

/** Loopback over http/https, or the Tauri webview's own scheme. Anything else is cross-origin. */
export function isAllowedMCPOrigin(origin: string): boolean {
  // A sandboxed iframe, a `file://` page and a redirected cross-origin request all send this.
  if (origin === 'null') return false;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  // The renderer webview: `tauri://localhost` on macOS and Linux, `http://tauri.localhost` on
  // Windows — the second is covered by the `.localhost` suffix below.
  if (parsed.protocol === 'tauri:') return true;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const host = parsed.hostname;
  return LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || IPV4_LOOPBACK.test(host);
}

/**
 * The CORS headers for one request. The allow-origin header appears only for an allowed origin;
 * a request with no `Origin` gets the rest, which costs nothing and keeps preflight replies
 * uniform.
 */
export function buildMCPCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = { ...MCP_CORS_HEADERS };
  if (origin && isAllowedMCPOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}
