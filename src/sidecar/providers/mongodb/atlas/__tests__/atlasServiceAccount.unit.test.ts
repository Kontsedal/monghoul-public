import { afterEach, describe, expect, it } from 'bun:test';
import {
  AtlasApiClient,
  AtlasApiError,
  clearAtlasTokenCache,
  credentialsFromConfig,
  forgetAtlasTokens,
  isServiceAccount
} from '@sidecar/providers/mongodb/atlas/atlasApiClient';

/**
 * The OAuth2 (Programmatic Service Account) arm of `AtlasApiClient`. Service accounts authenticate
 * with a bearer token minted from client credentials, not with a Digest challenge.
 * `atlasApiClient.unit.test.ts` covers the Digest arm. This file covers what exists only for this one:
 *
 *  - the token mint (`POST /api/oauth/token`, Basic auth, `grant_type=client_credentials`)
 *  - the module-level token cache. The router builds a fresh client per request, so a
 *    per-instance cache would never be read twice.
 *  - the single 401 refresh-and-retry
 *  - `credentialsFromConfig`, the one place that decides which arm a stored config is
 *
 * The request shapes come from the Admin API documentation, not from a live service account. The
 * cases pin our own behaviour around them.
 */
const BASE = 'https://atlas.test/api/atlas/v2';
const CREDS = {
  authType: 'service-account'
} as const;
const SA = { ...CREDS, clientId: 'mdb_sa_id_abc', clientSecret: 'mdb_sa_sk_xyz' };

interface Call {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body?: string;
}

/**
 * A fetch that answers the token endpoint from `tokens` (in order) and every other URL from
 * `apiResponses` (in order), recording each call.
 */
function harness(options: {
  tokens?: Array<{ token: string; expiresIn?: number; status?: number; body?: string }>;
  api?: Response[];
}) {
  const calls: Call[] = [];
  let tokenIndex = 0;
  let apiIndex = 0;
  const fetchImpl = (async (url: unknown, init: unknown) => {
    const i = (init ?? {}) as { method?: string; headers?: Record<string, string>; body?: string };
    calls.push({
      url: String(url),
      method: i.method,
      headers: i.headers ?? {},
      body: i.body
    });
    // Matched on the path, not the whole URL: one case overrides the base URL to prove the token
    // endpoint is derived from it, and an equality check would route that request to the API arm.
    if (String(url).endsWith('/api/oauth/token')) {
      const spec = options.tokens?.[tokenIndex++];
      if (!spec) throw new Error('unexpected extra token request');
      if (spec.status && spec.status >= 400) {
        return new Response(spec.body ?? '{}', { status: spec.status });
      }
      return new Response(
        JSON.stringify({
          access_token: spec.token,
          token_type: 'Bearer',
          expires_in: spec.expiresIn ?? 3600
        }),
        { status: 200 }
      );
    }
    const next = options.api?.[apiIndex++];
    if (!next) throw new Error('unexpected extra API request');
    return next;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const ok = (body: unknown = { ok: true }) => new Response(JSON.stringify(body), { status: 200 });
const unauthorized = () => new Response(JSON.stringify({ detail: 'expired' }), { status: 401 });

const isTokenUrl = (url: string) => url.endsWith('/api/oauth/token');
const tokenCalls = (calls: Call[]) => calls.filter((c) => isTokenUrl(c.url));
const apiCalls = (calls: Call[]) => calls.filter((c) => !isTokenUrl(c.url));

afterEach(() => {
  // The cache is module state and outlives a test. Every case here starts from empty on purpose:
  // a leaked token would make the "mints once" cases pass for the wrong reason.
  clearAtlasTokenCache();
});

describe('the token mint', () => {
  it('posts client credentials and sends the token as a bearer', async () => {
    const { calls, fetchImpl } = harness({ tokens: [{ token: 'tok-1' }], api: [ok()] });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    expect(await client.request<{ ok: boolean }>('/groups/g1/databaseUsers')).toEqual({ ok: true });

    const [mint] = tokenCalls(calls);
    expect(mint!.method).toBe('POST');
    expect(mint!.body).toBe('grant_type=client_credentials');
    expect(mint!.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    // Basic auth, base64 of `clientId:clientSecret` — not a bearer, not a query parameter.
    expect(mint!.headers['Authorization']).toBe(
      `Basic ${Buffer.from(`${SA.clientId}:${SA.clientSecret}`).toString('base64')}`
    );

    const [call] = apiCalls(calls);
    expect(call!.headers['Authorization']).toBe('Bearer tok-1');
    // And the Accept header the Admin API needs is still there — the bearer is added, not swapped in.
    expect(call!.headers['Accept']).toContain('application/vnd.atlas.');
  });

  it('derives the token URL from the base URL, not from cloud.mongodb.com', async () => {
    // The token endpoint is a sibling of the Admin API (`/api/oauth/token` and
    // `/api/atlas/v2/...`), so a hard-coded host would make every test here talk to the real Atlas.
    const { calls, fetchImpl } = harness({ tokens: [{ token: 't' }], api: [ok()] });
    await new AtlasApiClient(SA, 'https://other.example/api/atlas/v2', fetchImpl).request('/x');
    expect(calls[0]!.url).toBe('https://other.example/api/oauth/token');
  });

  it('reports a rejected credential as 401, whatever the OAuth endpoint called it', async () => {
    // OAuth answers a bad secret with 400 `invalid_client`. Passed through, the user would be told
    // "bad request"; as a 401 it reaches `mapAtlasApiError`'s "check the credentials" wording.
    const { fetchImpl } = harness({
      tokens: [
        {
          token: '',
          status: 400,
          body: JSON.stringify({ error: 'invalid_client', error_description: 'bad secret' })
        }
      ]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    let error: unknown;
    try {
      await client.request('/groups/g1');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AtlasApiError);
    expect((error as AtlasApiError).status).toBe(401);
    expect((error as AtlasApiError).message).toBe('bad secret');
    expect((error as AtlasApiError).errorCode).toBe('SERVICE_ACCOUNT_AUTH_FAILED');
  });

  it('treats a 200 with no access_token as a failure, not as an empty bearer', async () => {
    const { fetchImpl } = harness({ tokens: [{ token: '' }] });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);
    let error: unknown;
    try {
      await client.request('/groups/g1');
    } catch (err) {
      error = err;
    }
    expect((error as AtlasApiError).status).toBe(401);
  });
});

describe('the token cache', () => {
  it('mints once across SEPARATE client instances', async () => {
    // The reason the cache is module-level: `atlas.ts` builds a client per request, so this is the
    // real shape of a second call. An instance-scoped cache would mint twice here.
    const { calls, fetchImpl } = harness({ tokens: [{ token: 'tok-1' }], api: [ok(), ok()] });

    await new AtlasApiClient(SA, BASE, fetchImpl).request('/groups/g1');
    await new AtlasApiClient(SA, BASE, fetchImpl).request('/groups/g2');

    expect(tokenCalls(calls).length).toBe(1);
    expect(apiCalls(calls).map((c) => c.headers['Authorization'])).toEqual([
      'Bearer tok-1',
      'Bearer tok-1'
    ]);
  });

  it('mints once for CONCURRENT first requests', async () => {
    // Two callers arriving before any token exists share the in-flight promise. Without that the
    // cache holds the second mint and the first request carries a token that is already replaced.
    const { calls, fetchImpl } = harness({
      tokens: [{ token: 'tok-1' }],
      api: [ok({ n: 1 }), ok({ n: 2 })]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    await Promise.all([client.request('/a'), client.request('/b')]);
    expect(tokenCalls(calls).length).toBe(1);
  });

  it('keys the cache per client id', async () => {
    const { calls, fetchImpl } = harness({
      tokens: [{ token: 'tok-a' }, { token: 'tok-b' }],
      api: [ok(), ok()]
    });
    await new AtlasApiClient(SA, BASE, fetchImpl).request('/a');
    await new AtlasApiClient({ ...SA, clientId: 'other' }, BASE, fetchImpl).request('/b');

    expect(tokenCalls(calls).length).toBe(2);
    expect(apiCalls(calls).map((c) => c.headers['Authorization'])).toEqual([
      'Bearer tok-a',
      'Bearer tok-b'
    ]);
  });

  it('re-mints when the token is inside its expiry margin', async () => {
    // `expires_in: 30` is shorter than the 60s margin, so the entry is already stale when written
    // and the second request mints again rather than sending a token about to die mid-flight.
    const { calls, fetchImpl } = harness({
      tokens: [
        { token: 'short', expiresIn: 30 },
        { token: 'fresh', expiresIn: 3600 }
      ],
      api: [ok(), ok()]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    await client.request('/a');
    await client.request('/b');

    expect(tokenCalls(calls).length).toBe(2);
    expect(apiCalls(calls)[1]!.headers['Authorization']).toBe('Bearer fresh');
  });

  it('does not cache a FAILED mint', async () => {
    // One network blip must not lock the account out for as long as an entry would live.
    const { calls, fetchImpl } = harness({
      tokens: [{ token: '', status: 500 }, { token: 'tok-2' }],
      api: [ok()]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    await client.request('/a').catch(() => {});
    expect(await client.request<{ ok: boolean }>('/b')).toEqual({ ok: true });
    expect(tokenCalls(calls).length).toBe(2);
  });

  it('is emptied by clearAtlasTokenCache', async () => {
    const { calls, fetchImpl } = harness({
      tokens: [{ token: 'tok-1' }, { token: 'tok-2' }],
      api: [ok(), ok()]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    await client.request('/a');
    clearAtlasTokenCache();
    await client.request('/b');

    expect(tokenCalls(calls).length).toBe(2);
  });
});

describe('a rejected token', () => {
  it('is refreshed once, and the retry carries the NEW token', async () => {
    const { calls, fetchImpl } = harness({
      tokens: [{ token: 'stale' }, { token: 'fresh' }],
      api: [unauthorized(), ok()]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    expect(await client.request<{ ok: boolean }>('/groups/g1')).toEqual({ ok: true });
    expect(tokenCalls(calls).length).toBe(2);
    expect(apiCalls(calls).map((c) => c.headers['Authorization'])).toEqual([
      'Bearer stale',
      'Bearer fresh'
    ]);
  });

  it('is not refreshed twice — a genuinely rejected token surfaces as a 401', async () => {
    // The retry exists for an expired token, not for a wrong credential (which fails at the mint).
    // Looping on it would turn one bad answer into an unbounded stream of token requests.
    const { calls, fetchImpl } = harness({
      tokens: [{ token: 't1' }, { token: 't2' }],
      api: [unauthorized(), unauthorized()]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    let error: unknown;
    try {
      await client.request('/groups/g1');
    } catch (err) {
      error = err;
    }
    expect((error as AtlasApiError).status).toBe(401);
    expect(tokenCalls(calls).length).toBe(2);
    expect(apiCalls(calls).length).toBe(2);
  });

  it('does not fire on a 403, which is an IP-allowlist problem and not a token problem', async () => {
    const { calls, fetchImpl } = harness({
      tokens: [{ token: 't1' }],
      api: [new Response(JSON.stringify({ detail: 'IP not allowed' }), { status: 403 })]
    });
    const client = new AtlasApiClient(SA, BASE, fetchImpl);

    let error: unknown;
    try {
      await client.request('/groups/g1');
    } catch (err) {
      error = err;
    }
    expect((error as AtlasApiError).status).toBe(403);
    expect(tokenCalls(calls).length).toBe(1);
    expect(apiCalls(calls).length).toBe(1);
  });
});

describe('credentialsFromConfig', () => {
  it('reads the service-account arm off the discriminator', () => {
    expect(
      credentialsFromConfig({
        authType: 'service-account',
        clientId: 'id',
        clientSecret: 'secret',
        projectId: 'p'
      } as never)
    ).toEqual({ authType: 'service-account', clientId: 'id', clientSecret: 'secret' });
  });

  it('defaults to the API-key arm, including for a row written before authType existed', () => {
    for (const cfg of [
      { authType: 'api-key', publicKey: 'pub', privateKey: 'priv' },
      { publicKey: 'pub', privateKey: 'priv' }
    ]) {
      expect(credentialsFromConfig(cfg as never)).toEqual({
        authType: 'api-key',
        publicKey: 'pub',
        privateKey: 'priv'
      });
    }
  });

  it('is undefined for anything incomplete, per arm', () => {
    // The one completeness check in the codebase, so callers do not repeat it.
    expect(credentialsFromConfig(undefined)).toBeUndefined();
    expect(credentialsFromConfig({ publicKey: 'pub' } as never)).toBeUndefined();
    expect(credentialsFromConfig({ privateKey: 'priv' } as never)).toBeUndefined();
    expect(
      credentialsFromConfig({ authType: 'service-account', clientId: 'id' } as never)
    ).toBeUndefined();
    expect(
      credentialsFromConfig({ authType: 'service-account', clientSecret: 's' } as never)
    ).toBeUndefined();
    // A service-account row is NOT rescued by a leftover key pair: the arms are exclusive, and
    // falling through to Digest with the wrong credential would fail confusingly.
    expect(
      credentialsFromConfig({
        authType: 'service-account',
        publicKey: 'pub',
        privateKey: 'priv'
      } as never)
    ).toBeUndefined();
  });
});

describe('isServiceAccount', () => {
  it('reads the discriminator, which only one arm has', () => {
    expect(isServiceAccount(SA)).toBe(true);
    expect(isServiceAccount({ publicKey: 'p', privateKey: 'k' })).toBe(false);
    expect(isServiceAccount({ authType: 'api-key', publicKey: 'p', privateKey: 'k' })).toBe(false);
  });
});

describe('forgetAtlasTokens', () => {
  it("forgets one service account's token and keeps another's", async () => {
    const { calls, fetchImpl } = harness({
      tokens: [{ token: 'a-1' }, { token: 'b-1' }, { token: 'a-2' }],
      api: [ok(), ok(), ok(), ok()]
    });
    const a = new AtlasApiClient(SA, BASE, fetchImpl);
    const b = new AtlasApiClient({ ...SA, clientId: 'mdb_sa_id_other' }, BASE, fetchImpl);
    await a.request('/a');
    await b.request('/b');
    forgetAtlasTokens(SA.clientId);
    await a.request('/a2');
    await b.request('/b2');
    // A minted again; B kept its token.
    expect(tokenCalls(calls).length).toBe(3);
  });
});

describe('a forget during a mint', () => {
  it("does not write the old secret's token back into the cache", async () => {
    let tokenCount = 0;
    let releaseFirst: () => void = () => {};
    const calls: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/oauth/token')) {
        tokenCount++;
        const body = JSON.stringify({
          access_token: `tok-${tokenCount}`,
          token_type: 'Bearer',
          expires_in: 3600
        });
        if (tokenCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return new Response(body, { status: 200 });
      }
      return ok();
    }) as unknown as typeof fetch;
    const client = new AtlasApiClient(SA, BASE, fetchImpl);
    const first = client.request('/a');
    await Bun.sleep(5);
    // The user saves new credentials for the same account while the mint is in flight.
    forgetAtlasTokens(SA.clientId);
    releaseFirst();
    await first;
    await client.request('/b');
    expect(tokenCalls(calls.map((url) => ({ url, headers: {} }))).length).toBe(2);
  });
});
