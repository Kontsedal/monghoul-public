import { describe, expect, it } from 'bun:test';
import { buildMCPCorsHeaders, isAllowedMCPOrigin } from '@sidecar/mcp/transport/mcpCors';

/**
 * The MCP port's origin policy: a public site, an opaque origin and a non-loopback address are
 * refused. The allowlist is deliberately not a reflector. With no cookies in play, a reflected
 * origin grants a browser exactly what `Access-Control-Allow-Origin: *` does.
 */
describe('isAllowedMCPOrigin', () => {
  it('allows the Tauri webview on every platform', () => {
    // macOS and Linux, then Windows: the two shapes the renderer actually arrives as.
    expect(isAllowedMCPOrigin('tauri://localhost')).toBe(true);
    expect(isAllowedMCPOrigin('http://tauri.localhost')).toBe(true);
  });

  it('allows loopback in every spelling, on any port', () => {
    expect(isAllowedMCPOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedMCPOrigin('http://127.0.0.1:27320')).toBe(true);
    expect(isAllowedMCPOrigin('http://127.1.2.3:8080')).toBe(true);
    expect(isAllowedMCPOrigin('http://[::1]:9090')).toBe(true);
    expect(isAllowedMCPOrigin('https://localhost')).toBe(true);
  });

  it('refuses a public site, which is what the wildcard used to allow', () => {
    expect(isAllowedMCPOrigin('https://evil.example')).toBe(false);
    expect(isAllowedMCPOrigin('http://192.168.1.10:3000')).toBe(false);
  });

  it('refuses an opaque origin and a non-http scheme', () => {
    // A sandboxed iframe and a `file://` page both send the literal string `null`.
    expect(isAllowedMCPOrigin('null')).toBe(false);
    expect(isAllowedMCPOrigin('file://')).toBe(false);
    expect(isAllowedMCPOrigin('')).toBe(false);
    expect(isAllowedMCPOrigin('not a url')).toBe(false);
  });

  it('is not fooled by a hostname that merely contains an allowed one', () => {
    // `localhost.evil.example` resolves wherever its owner points it, and a prefix match would
    // have taken it.
    expect(isAllowedMCPOrigin('http://localhost.evil.example')).toBe(false);
    expect(isAllowedMCPOrigin('http://127.0.0.1.evil.example')).toBe(false);
    expect(isAllowedMCPOrigin('http://notlocalhost')).toBe(false);
  });
});

describe('buildMCPCorsHeaders', () => {
  it('emits allow-origin only for an allowed origin', () => {
    expect(buildMCPCorsHeaders('tauri://localhost')['Access-Control-Allow-Origin']).toBe(
      'tauri://localhost'
    );
    expect(
      buildMCPCorsHeaders('https://evil.example')['Access-Control-Allow-Origin']
    ).toBeUndefined();
    expect(buildMCPCorsHeaders(null)['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('never answers with a wildcard', () => {
    for (const origin of ['tauri://localhost', 'http://localhost:5173', 'https://evil.example']) {
      expect(buildMCPCorsHeaders(origin)['Access-Control-Allow-Origin']).not.toBe('*');
    }
  });

  it('allows the headers the transport and the token need through a preflight', () => {
    const allowed = buildMCPCorsHeaders(null)['Access-Control-Allow-Headers'] ?? '';
    // Without `Authorization` the preflight fails and a browser client cannot send the token at
    // all.
    for (const header of [
      'Authorization',
      'Content-Type',
      'mcp-session-id',
      'mcp-protocol-version',
      'last-event-id'
    ]) {
      expect(allowed).toContain(header);
    }
  });

  it('varies on Origin, so a cached reply cannot be reused across origins', () => {
    expect(buildMCPCorsHeaders(null)['Vary']).toBe('Origin');
  });
});
