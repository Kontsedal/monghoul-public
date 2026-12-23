import { createHash, randomBytes } from 'node:crypto';
import { sleep } from '../../../platform/abort';
import { logger } from '../../../platform/logger';

/**
 * HTTP client for the Atlas Administration API v2: versioning, auth, pagination and 429 retry.
 * https://www.mongodb.com/docs/atlas/api/versioned-api-overview/
 */

export const ATLAS_BASE_URL = 'https://cloud.mongodb.com/api/atlas/v2';
/** Stable resource version for databaseUsers/customDBRoles (see versioned-api-overview). */
export const ATLAS_API_VERSION = '2023-01-01';
const MAX_429_RETRIES = 4;
const MAX_ITEMS_PER_PAGE = 500;
/** Refresh this long before expiry; the 401 retry covers the rest. */
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

/** `authType` is optional here, so a bare `{publicKey, privateKey}` is valid. */
export interface AtlasApiKeyCredentials {
  authType?: 'api-key';
  publicKey: string;
  privateKey: string;
}

/** OAuth2 client credentials. The secret expires (`secretExpiresAt`); a key pair does not. */
export interface AtlasServiceAccountCredentials {
  authType: 'service-account';
  clientId: string;
  clientSecret: string;
}

export type AtlasCredentials = AtlasApiKeyCredentials | AtlasServiceAccountCredentials;

/** The discriminator is only present on one arm, so read it rather than destructure. */
export function isServiceAccount(creds: AtlasCredentials): creds is AtlasServiceAccountCredentials {
  return creds.authType === 'service-account';
}

/** The credentials of a stored config, or `undefined` when incomplete. */
export function credentialsFromConfig(
  cfg:
    | {
        authType?: string;
        publicKey?: string;
        privateKey?: string;
        clientId?: string;
        clientSecret?: string;
      }
    | undefined
): AtlasCredentials | undefined {
  if (!cfg) return undefined;
  if (cfg.authType === 'service-account') {
    if (!cfg.clientId || !cfg.clientSecret) return undefined;
    return { authType: 'service-account', clientId: cfg.clientId, clientSecret: cfg.clientSecret };
  }
  if (!cfg.publicKey || !cfg.privateKey) return undefined;
  return { authType: 'api-key', publicKey: cfg.publicKey, privateKey: cfg.privateKey };
}

interface CachedToken {
  /** The bearer value, or the in-flight promise for it — see `fetchToken`. */
  token: Promise<string>;
  /** Wall-clock ms at which this entry stops being handed out. */
  expiresAt: number;
}

/**
 * Bearer tokens by `<tokenUrl>|<clientId>`, at module level because the router builds a client per
 * request. Promises, so concurrent first requests share one fetch.
 */
const tokenCache = new Map<string, CachedToken>();

/** Called when the account's secret changes, so no old token is served. */
export function forgetAtlasTokens(clientId: string): void {
  for (const key of tokenCache.keys()) {
    if (key.endsWith(`|${clientId}`)) tokenCache.delete(key);
  }
}

/** Drops every cached bearer token: for tests, and for a profile delete. */
export function clearAtlasTokenCache(): void {
  tokenCache.clear();
}

/** Normalized Atlas error carrying the HTTP status + Atlas errorCode for classification. */
export class AtlasApiError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly detail?: string;
  constructor(status: number, message: string, errorCode?: string, detail?: string) {
    super(message);
    this.name = 'AtlasApiError';
    this.status = status;
    this.errorCode = errorCode;
    this.detail = detail;
  }
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export interface AtlasRequestOptions {
  method?: HttpMethod;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Override the Accept-header version date (defaults to ATLAS_API_VERSION). */
  version?: string;
}

/** Standard paginated envelope returned by most Atlas list endpoints. */
interface AtlasListEnvelope<T> {
  results?: T[];
  totalCount?: number;
  links?: Array<{ href: string; rel: string }>;
}

export class AtlasApiClient {
  private readonly creds: AtlasCredentials;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(creds: AtlasCredentials, baseUrl: string = ATLAS_BASE_URL, fetchImpl?: typeof fetch) {
    this.creds = creds;
    this.baseUrl = baseUrl;
    // Bind so a passed-in mock keeps its own `this`; default to the global fetch.
    this.fetchImpl = fetchImpl ?? fetch;
  }

  /** Single request. Returns parsed JSON (or undefined for empty bodies, e.g. DELETE). */
  async request<T>(path: string, opts: AtlasRequestOptions = {}): Promise<T> {
    const url = this.buildUrl(path, opts.query);
    const version = opts.version ?? ATLAS_API_VERSION;
    const method = opts.method ?? 'GET';
    const headers: Record<string, string> = {
      Accept: `application/vnd.atlas.${version}+json`
    };
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['Content-Type'] = 'application/json';
    }
    return this.send<T>(url, method, headers, body, 0);
  }

  /**
   * Aggregate every page of a list endpoint. Handles both the standard
   * `{ results, totalCount }` envelope and the bare-array form (customDBRoles).
   */
  async list<T>(path: string, opts: AtlasRequestOptions = {}): Promise<T[]> {
    const out: T[] = [];
    let pageNum = 1;
    for (;;) {
      const res = await this.request<AtlasListEnvelope<T> | T[]>(path, {
        ...opts,
        query: { ...opts.query, itemsPerPage: MAX_ITEMS_PER_PAGE, pageNum }
      });
      if (Array.isArray(res)) {
        out.push(...res); // bare array — not paginated
        break;
      }
      const results = Array.isArray(res.results) ? res.results : [];
      out.push(...results);
      const total = typeof res.totalCount === 'number' ? res.totalCount : out.length;
      if (results.length === 0 || out.length >= total) break;
      pageNum += 1;
    }
    return out;
  }

  private buildUrl(path: string, query?: AtlasRequestOptions['query']): string {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  /** The 429 retry recurses through here, so a retried request re-reads the token. */
  private async send<T>(
    url: string,
    method: HttpMethod,
    headers: Record<string, string>,
    body: string | undefined,
    attempt: number
  ): Promise<T> {
    const response = isServiceAccount(this.creds)
      ? await this.sendWithBearer(url, method, headers, body)
      : await this.sendWithDigest(url, method, headers, body);

    if (response.status === 429 && attempt < MAX_429_RETRIES) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const delayMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : Math.min(2 ** attempt * 1000, 8000) + Math.floor(Math.random() * 250);
      logger.warn({ path: safePath(url), attempt, delayMs }, 'Atlas API rate-limited (429)');
      await sleep(delayMs);
      return this.send<T>(url, method, headers, body, attempt + 1);
    }

    return this.parseResponse<T>(response);
  }

  /** RFC 2617: an unauthenticated request to collect the challenge, then the real one. */
  private async sendWithDigest(
    url: string,
    method: HttpMethod,
    headers: Record<string, string>,
    body: string | undefined
  ): Promise<Response> {
    const challengeResponse = await this.fetchImpl(url, { method, headers, body });
    if (challengeResponse.status !== 401) return challengeResponse;

    const wwwAuth = challengeResponse.headers.get('www-authenticate');
    if (!wwwAuth || !/digest/i.test(wwwAuth)) return challengeResponse;

    const authHeader = this.buildDigestHeader(method, url, wwwAuth);
    return await this.fetchImpl(url, {
      method,
      headers: { ...headers, Authorization: authHeader },
      body
    });
  }

  /**
   * Exactly one retry on 401, with a fresh token, for a token revoked inside its margin. A wrong
   * secret fails at the token endpoint instead.
   */
  private async sendWithBearer(
    url: string,
    method: HttpMethod,
    headers: Record<string, string>,
    body: string | undefined
  ): Promise<Response> {
    const withToken = async (token: string) =>
      await this.fetchImpl(url, {
        method,
        headers: { ...headers, Authorization: `Bearer ${token}` },
        body
      });

    const response = await withToken(await this.accessToken(false));
    if (response.status !== 401) return response;

    logger.warn({ path: safePath(url) }, 'Atlas bearer token rejected; refreshing once');
    return await withToken(await this.accessToken(true));
  }

  /** `forceRefresh` drops the entry, so the 401 retry uses another token. */
  private async accessToken(forceRefresh: boolean): Promise<string> {
    if (!isServiceAccount(this.creds)) {
      throw new Error('accessToken called on an API-key client');
    }
    const tokenUrl = this.tokenUrl();
    const key = `${tokenUrl}|${this.creds.clientId}`;
    if (forceRefresh) tokenCache.delete(key);

    const cached = tokenCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return await cached.token;

    const creds = this.creds;
    // The entry is written with the PROMISE, synchronously, before the fetch is awaited: two
    // concurrent callers then share one token request instead of minting two. Which means the
    // placeholder needs a FUTURE expiry — written as already-expired, the second caller would
    // skip it and mint again, and the coalescing would be decorative.
    const pending = this.fetchToken(tokenUrl, creds);
    const tokenPromise = pending.then((r) => r.token);
    // Nobody may ever await this derived promise: when the mint fails the entry is deleted below,
    // so its rejection would go unobserved — an unhandled-rejection warning in the sidecar log,
    // and under `bun test` a failure attributed to whatever file happens to be running. The real
    // error still reaches the caller through the `await pending` in the try.
    tokenPromise.catch(() => {});
    tokenCache.set(key, {
      token: tokenPromise,
      expiresAt: Date.now() + TOKEN_EXPIRY_MARGIN_MS
    });
    // Only while the entry is still this call's: a forget during the mint (a credential save)
    // must not see the old secret's token written back.
    const stillOurs = () => tokenCache.get(key)?.token === tokenPromise;
    try {
      const { token, expiresInMs } = await pending;
      if (stillOurs()) {
        tokenCache.set(key, {
          token: Promise.resolve(token),
          expiresAt: Date.now() + Math.max(expiresInMs - TOKEN_EXPIRY_MARGIN_MS, 0)
        });
      }
      return token;
    } catch (error) {
      // A failed mint must not be cached at all, or one network blip locks the account out for
      // as long as the entry lives.
      if (stillOurs()) tokenCache.delete(key);
      throw error;
    }
  }

  /** A sibling of the Admin API from `baseUrl`'s origin, so a test origin covers it too. */
  private tokenUrl(): string {
    return new URL('/api/oauth/token', this.baseUrl).toString();
  }

  private async fetchToken(
    tokenUrl: string,
    creds: AtlasServiceAccountCredentials
  ): Promise<{ token: string; expiresInMs: number }> {
    const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
    const response = await this.fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    });

    const text = await response.text();
    if (!response.ok) {
      // Mapped to 401 rather than passed through, because whatever the token endpoint answers,
      // the user-facing meaning is the same one `mapAtlasApiError` already words for 401: the
      // credential is wrong. A 400 from an OAuth endpoint would otherwise read as "bad request".
      let detail: string | undefined;
      try {
        const parsed = JSON.parse(text) as { error_description?: string; detail?: string };
        detail = parsed.error_description ?? parsed.detail;
      } catch {
        // non-JSON error body
      }
      throw new AtlasApiError(
        401,
        detail ?? 'Atlas rejected the service account credentials',
        'SERVICE_ACCOUNT_AUTH_FAILED',
        detail
      );
    }

    const parsed = JSON.parse(text) as { access_token?: string; expires_in?: number };
    if (!parsed.access_token) {
      throw new AtlasApiError(
        401,
        'Atlas returned no access token for the service account',
        'SERVICE_ACCOUNT_AUTH_FAILED'
      );
    }
    // `expires_in` is seconds. A missing or nonsensical value is treated as "expired already",
    // which costs a mint per request rather than handing out a token of unknown age.
    const expiresIn = typeof parsed.expires_in === 'number' ? parsed.expires_in : 0;
    return { token: parsed.access_token, expiresInMs: Math.max(expiresIn, 0) * 1000 };
  }

  private buildDigestHeader(method: string, url: string, wwwAuth: string): string {
    if (isServiceAccount(this.creds)) {
      throw new Error('buildDigestHeader called on a service-account client');
    }
    const keys = this.creds;
    const params = parseAuthenticateHeader(wwwAuth);
    const realm = params['realm'] ?? '';
    const nonce = params['nonce'] ?? '';
    const opaque = params['opaque'];
    const algorithm = params['algorithm'] ?? 'MD5';
    const parsed = new URL(url);
    const digestUri = `${parsed.pathname}${parsed.search}`;

    const ha1 = md5(`${keys.publicKey}:${realm}:${keys.privateKey}`);
    const ha2 = md5(`${method}:${digestUri}`);

    let header =
      `Digest username="${keys.publicKey}", realm="${realm}", ` +
      `nonce="${nonce}", uri="${digestUri}"`;

    if (params['qop']) {
      const qop = params['qop']
        .split(',')
        .map((q) => q.trim())
        .includes('auth')
        ? 'auth'
        : (params['qop'].split(',')[0] ?? 'auth').trim();
      const cnonce = randomBytes(8).toString('hex');
      const nc = '00000001';
      const response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
      header += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}", response="${response}", algorithm=${algorithm}`;
    } else {
      const response = md5(`${ha1}:${nonce}:${ha2}`);
      header += `, response="${response}", algorithm=${algorithm}`;
    }
    if (opaque) header += `, opaque="${opaque}"`;
    return header;
  }

  private async parseResponse<T>(response: Response): Promise<T> {
    const text = await response.text();
    if (!response.ok) {
      let errorCode: string | undefined;
      let detail: string | undefined;
      try {
        const parsed = JSON.parse(text) as { errorCode?: string; detail?: string; error?: number };
        errorCode = parsed.errorCode;
        detail = parsed.detail;
      } catch {
        // non-JSON error body
      }
      throw new AtlasApiError(
        response.status,
        detail ?? `Atlas API request failed (${response.status})`,
        errorCode,
        detail
      );
    }
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }
}

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex');
}

function parseAuthenticateHeader(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  const body = header.replace(/^Digest\s+/i, '');
  const re = /(\w+)=(?:"([^"]*)"|([^,]*))/g;
  let match: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex-exec loop
  while ((match = re.exec(body)) !== null) {
    const key = match[1]!.toLowerCase();
    out[key] = (match[2] ?? match[3] ?? '').trim();
  }
  return out;
}

/** Pathname only — never log query strings or auth headers. */
function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return 'atlas';
  }
}
