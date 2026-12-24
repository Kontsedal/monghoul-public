import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { AtlasApiClient, AtlasApiError } from '@sidecar/providers/mongodb/atlas/atlasApiClient';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const BASE = 'https://atlas.test/api/atlas/v2';

function digestChallenge(): Response {
  return new Response(JSON.stringify({ detail: 'auth required' }), {
    status: 401,
    headers: {
      'WWW-Authenticate':
        'Digest realm="MMS Public API", nonce="NONCE123", qop="auth", algorithm=MD5'
    }
  });
}

describe('AtlasApiClient — HTTP Digest auth', () => {
  it('sends an unauthenticated request, then retries with a valid Digest header', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    let n = 0;
    const fetchImpl = (async (url: unknown, init: unknown) => {
      const i = init as { headers?: Record<string, string> };
      calls.push({ url: String(url), headers: i?.headers ?? {} });
      n += 1;
      return n === 1
        ? digestChallenge()
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new AtlasApiClient({ publicKey: 'pub', privateKey: 'priv' }, BASE, fetchImpl);
    const res = await client.request<{ ok: boolean }>('/groups/abc/databaseUsers/admin/joe');

    expect(res).toEqual({ ok: true });
    expect(calls.length).toBe(2);
    expect(calls[0]!.headers['Authorization']).toBeUndefined();

    const auth = calls[1]!.headers['Authorization']!;
    expect(auth).toContain('username="pub"');
    expect(auth).toContain('realm="MMS Public API"');

    // Reconstruct the expected qop=auth response hash.
    const uri = '/api/atlas/v2/groups/abc/databaseUsers/admin/joe';
    const ha1 = md5('pub:MMS Public API:priv');
    const ha2 = md5(`GET:${uri}`);
    const nc = /nc=([^,]+)/.exec(auth)![1]!;
    const cnonce = /cnonce="([^"]+)"/.exec(auth)![1]!;
    const expected = md5(`${ha1}:NONCE123:${nc}:${cnonce}:auth:${ha2}`);
    expect(auth).toContain(`response="${expected}"`);
  });
});

describe('AtlasApiClient — pagination', () => {
  it('aggregates the { results, totalCount } envelope across pages', async () => {
    const fetchImpl = (async (url: unknown) => {
      const page = Number(new URL(String(url)).searchParams.get('pageNum'));
      return page === 1
        ? new Response(JSON.stringify({ results: [{ id: 1 }, { id: 2 }], totalCount: 3 }), {
            status: 200
          })
        : new Response(JSON.stringify({ results: [{ id: 3 }], totalCount: 3 }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = new AtlasApiClient({ publicKey: 'p', privateKey: 'k' }, BASE, fetchImpl);
    const all = await client.list<{ id: number }>('/groups/x/databaseUsers');
    expect(all.map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it('handles a bare-array list response (customDBRoles)', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify([{ roleName: 'r1' }, { roleName: 'r2' }]), {
        status: 200
      })) as unknown as typeof fetch;
    const client = new AtlasApiClient({ publicKey: 'p', privateKey: 'k' }, BASE, fetchImpl);
    const all = await client.list<{ roleName: string }>('/groups/x/customDBRoles/roles');
    expect(all.map((r) => r.roleName)).toEqual(['r1', 'r2']);
  });
});

describe('AtlasApiClient — errors & retry', () => {
  it('retries once on 429 then resolves', async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      return n === 1
        ? new Response('{}', { status: 429, headers: { 'Retry-After': '0' } })
        : new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = new AtlasApiClient({ publicKey: 'p', privateKey: 'k' }, BASE, fetchImpl);
    const res = await client.request<{ ok: boolean }>('/x');
    expect(res).toEqual({ ok: true });
    expect(n).toBe(2);
  });

  it('throws AtlasApiError carrying status + errorCode', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          error: 403,
          errorCode: 'IP_ADDRESS_NOT_ON_ACCESS_LIST',
          detail: 'IP not allowed'
        }),
        { status: 403 }
      )) as unknown as typeof fetch;
    const client = new AtlasApiClient({ publicKey: 'p', privateKey: 'k' }, BASE, fetchImpl);
    let caught: unknown;
    try {
      await client.request('/x');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AtlasApiError);
    expect((caught as AtlasApiError).status).toBe(403);
    expect((caught as AtlasApiError).errorCode).toBe('IP_ADDRESS_NOT_ON_ACCESS_LIST');
  });
});
