import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { gunzipSync } from 'node:zlib';
import { DialogGrants } from '@sidecar/platform/dialogGrants';
import {
  DIALOG_GRANT_PATH,
  HOST_SECRET_HEADER,
  handleHostRoute
} from '@sidecar/platform/hostRoutes';
import {
  bearerToken,
  buildCorsHeaders,
  createHttpServer,
  extractToken,
  isAllowedOrigin,
  isLoopbackHost,
  maybeCompress,
  type OriginPolicy,
  originVerdict,
  timingSafeEqualStr
} from '@sidecar/platform/httpServer';
import { logger } from '@sidecar/platform/logger';
import { initTRPC } from '@trpc/server';

describe('buildCorsHeaders', () => {
  it('answers a preflight from an allowed origin with exactly what the renderer sends', () => {
    expect(buildCorsHeaders('tauri://localhost', true)).toEqual({
      'Access-Control-Allow-Origin': 'tauri://localhost',
      'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Last-Event-ID',
      Vary: 'Origin'
    });
  });

  it('puts only the origin on a response that is not a preflight', () => {
    expect(buildCorsHeaders('tauri://localhost')).toEqual({
      'Access-Control-Allow-Origin': 'tauri://localhost',
      Vary: 'Origin'
    });
  });

  it('allows nothing with no allowed origin, and never falls back to *', () => {
    expect([buildCorsHeaders(null), buildCorsHeaders(null, true)]).toEqual([
      { Vary: 'Origin' },
      { Vary: 'Origin' }
    ]);
  });
});

describe('extractToken', () => {
  const url = new URL('http://localhost/trpc/x?token=fromquery');

  it('prefers the Bearer authorization header', () => {
    const req = new Request('http://localhost/trpc/x', {
      headers: { authorization: 'Bearer abc123' }
    });
    expect(extractToken(req, url)).toBe('abc123');
  });

  it('falls back to the token query param', () => {
    const req = new Request('http://localhost/trpc/x');
    expect(extractToken(req, url)).toBe('fromquery');
  });

  it('returns null when neither is present', () => {
    const req = new Request('http://localhost/trpc/x');
    expect(extractToken(req, new URL('http://localhost/trpc/x'))).toBeNull();
  });
});

describe('bearerToken', () => {
  it('reads the Bearer header and never the query', () => {
    const withHeader = new Request('http://localhost/trpc/x?token=fromquery', {
      headers: { authorization: 'Bearer abc123' }
    });
    const queryOnly = new Request('http://localhost/trpc/x?token=fromquery');
    const basic = new Request('http://localhost/trpc/x', {
      headers: { authorization: 'Basic abc123' }
    });
    expect([bearerToken(withHeader), bearerToken(queryOnly), bearerToken(basic)]).toEqual([
      'abc123',
      null,
      null
    ]);
  });
});

describe('timingSafeEqualStr', () => {
  it('returns true for equal strings', () => {
    expect(timingSafeEqualStr('hunter2', 'hunter2')).toBe(true);
  });

  it('returns false for different lengths', () => {
    expect(timingSafeEqualStr('short', 'longer-value')).toBe(false);
  });

  it('returns false for equal-length but different strings', () => {
    expect(timingSafeEqualStr('aaaa', 'aaab')).toBe(false);
  });

  it('returns false for a prefix of the token, in either order', () => {
    expect(timingSafeEqualStr('hunt', 'hunter2')).toBe(false);
    expect(timingSafeEqualStr('hunter2', 'hunt')).toBe(false);
    expect(timingSafeEqualStr('', 'hunter2')).toBe(false);
  });
});

describe('maybeCompress', () => {
  function reqWith(acceptEncoding?: string): Request {
    return new Request('http://localhost/trpc/x', {
      headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {}
    });
  }

  it('leaves SSE streams untouched', async () => {
    const res = new Response('data: hi\n\n', {
      headers: { 'content-type': 'text/event-stream' }
    });
    const result = await maybeCompress(reqWith('gzip'), res);
    expect(result).toBe(res);
  });

  it('does nothing when the client does not accept gzip', async () => {
    const res = new Response('x'.repeat(4096), { headers: { 'content-type': 'application/json' } });
    const result = await maybeCompress(reqWith(undefined), res);
    expect(result).toBe(res);
  });

  it('does not compress bodies below the threshold', async () => {
    const res = new Response('small', { headers: { 'content-type': 'application/json' } });
    const result = await maybeCompress(reqWith('gzip'), res);
    expect(result.headers.get('content-encoding')).toBeNull();
    expect(await result.text()).toBe('small');
  });

  it('gzips large bodies when the client accepts it', async () => {
    const payload = 'x'.repeat(4096);
    const res = new Response(payload, { headers: { 'content-type': 'application/json' } });
    const result = await maybeCompress(reqWith('gzip, deflate'), res);
    expect(result.headers.get('content-encoding')).toBe('gzip');
    const raw = Buffer.from(await result.arrayBuffer());
    expect(gunzipSync(raw).toString('utf8')).toBe(payload);
  });
});

describe('createHttpServer', () => {
  let server: ReturnType<typeof createHttpServer> | null = null;

  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  // The router is never reached on these paths (auth, CORS and routing short-circuit first), so a
  // stub router is sufficient.
  function start(authToken = 'secret') {
    server = createHttpServer({ authToken, router: {} as any });
    return `http://localhost:${server.port}`;
  }

  it('rejects /trpc requests with no token', async () => {
    const base = start();
    const res = await fetch(`${base}/trpc/foo.bar`);
    expect(res.status).toBe(401);
  });

  it('rejects /trpc requests with a wrong token', async () => {
    const base = start();
    const res = await fetch(`${base}/trpc/foo?token=wrong`);
    expect(res.status).toBe(401);
  });

  it('answers CORS preflight, echoing the request origin', async () => {
    const base = start();
    const res = await fetch(`${base}/trpc/foo`, {
      method: 'OPTIONS',
      headers: { origin: 'tauri://localhost' }
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
  });

  it('refuses a /trpc call that carries only a prefix of the token', async () => {
    const base = start('secret-token');
    const res = await fetch(`${base}/trpc/foo.bar`, {
      headers: { authorization: 'Bearer secret' }
    });
    expect(res.status).toBe(401);
  });

  it('says yes to the private network check only for an allowed origin', async () => {
    const base = start();
    const ask = (headers: Record<string, string>) =>
      fetch(`${base}/trpc/foo`, {
        method: 'OPTIONS',
        headers: { 'access-control-request-private-network': 'true', ...headers }
      });
    const webview = await ask({ origin: 'tauri://localhost' });
    expect(webview.headers.get('access-control-allow-private-network')).toBe('true');
    const noOrigin = await ask({});
    expect(noOrigin.status).toBe(204);
    expect(noOrigin.headers.get('access-control-allow-private-network')).toBeNull();
  });

  it('returns 404 for unknown paths', async () => {
    const base = start();
    const res = await fetch(`${base}/nope`);
    expect(res.status).toBe(404);
  });

  it('sends /host/ to the host route; the tRPC token does not open it', async () => {
    const grants = new DialogGrants();
    server = createHttpServer({
      authToken: 'trpc-token',
      router: {} as any,
      hostRoute: (request) => handleHostRoute(request, { secret: 'host-secret', grants })
    });
    const base = `http://localhost:${server.port}`;
    const path = process.platform === 'win32' ? 'C:\\data\\in.json' : '/data/in.json';
    const body = JSON.stringify({ path, purpose: 'read' });
    const withToken = await fetch(`${base}${DIALOG_GRANT_PATH}?token=trpc-token`, {
      method: 'POST',
      headers: { Authorization: 'Bearer trpc-token' },
      body
    });
    const withSecret = await fetch(`${base}${DIALOG_GRANT_PATH}`, {
      method: 'POST',
      headers: { [HOST_SECRET_HEADER]: 'host-secret', origin: 'http://evil.example' },
      body
    });
    const { grant } = (await withSecret.json()) as { grant: string };
    // The host secret is not a tRPC token.
    const trpc = await fetch(`${base}/trpc/foo.bar`, {
      headers: { Authorization: 'Bearer host-secret' }
    });
    expect([withToken.status, withSecret.status, trpc.status]).toEqual([401, 200, 401]);
    expect(grants.redeem(grant, 'read')).toBe(path);
    // No CORS header on a host route, so a page in a browser cannot read the answer.
    expect(withSecret.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('answers a preflight to /host/ with the host route, not with CORS', async () => {
    const grants = new DialogGrants();
    server = createHttpServer({
      authToken: 'trpc-token',
      router: {} as any,
      hostRoute: (request) => handleHostRoute(request, { secret: 'host-secret', grants })
    });
    const base = `http://localhost:${server.port}`;
    const answers = [];
    for (const path of [DIALOG_GRANT_PATH, '/host/unknown']) {
      const res = await fetch(`${base}${path}`, {
        method: 'OPTIONS',
        headers: {
          origin: 'http://evil.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': HOST_SECRET_HEADER
        }
      });
      answers.push([res.status, res.headers.get('access-control-allow-origin')]);
    }
    expect(answers).toEqual([
      [401, null],
      [404, null]
    ]);
  });

  it('answers 404 under /host/ when no host route is set', async () => {
    const base = start();
    const res = await fetch(`${base}${DIALOG_GRANT_PATH}`, {
      method: 'POST',
      headers: { origin: 'http://evil.example' },
      body: '{}'
    });
    expect([res.status, res.headers.get('access-control-allow-origin')]).toEqual([404, null]);
  });
});

/**
 * The AUTHORIZED path through the server. The cases above short-circuit before the router (auth,
 * CORS preflight, 404), so these cover the dispatch underneath: the tRPC handler call, the CORS
 * headers merged onto its response, the gzip pass, and the 500 a throwing router turns into.
 * Without that 500, an unhandled error inside a procedure would reach the client as a dropped
 * connection rather than a status, and the log line `Unhandled error in tRPC handler` is the only
 * trace it leaves.
 */
describe('createHttpServer — a request that gets through', () => {
  let server: ReturnType<typeof createHttpServer> | null = null;

  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  const t = initTRPC.create();
  const testRouter = t.router({
    ping: t.procedure.query(() => 'pong'),
    /** Big enough to be worth gzipping (the threshold is 1 KB). */
    big: t.procedure.query(() => 'x'.repeat(4096)),
    boom: t.procedure.query(() => {
      throw new Error('procedure exploded');
    })
  });

  function start(authToken = 'secret') {
    server = createHttpServer({ authToken, router: testRouter });
    return `http://localhost:${server.port}`;
  }

  const call = (base: string, path: string, init?: RequestInit) =>
    fetch(`${base}/trpc/${path}`, {
      ...init,
      headers: { Authorization: 'Bearer secret', ...(init?.headers ?? {}) }
    });

  it('dispatches to the router and answers its result', async () => {
    const base = start();
    const res = await call(base, 'ping');

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: { data: 'pong' } });
  });

  it('refuses the token in the query, so no credential rides in a URL', async () => {
    // The renderer's event stream sends the header too (`trpcLinks.ts`). A URL ends up in logs,
    // proxies and crash reports.
    const base = start();
    const res = await fetch(`${base}/trpc/ping?token=secret`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('rejects a token that is right except for its length', async () => {
    const base = start();
    const res = await fetch(`${base}/trpc/ping`, { headers: { Authorization: 'Bearer secretx' } });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('merges the CORS headers onto the router response', async () => {
    // The webview's origin differs per platform, so the echo has to survive the tRPC handler
    // setting its own headers.
    const base = start();
    const res = await call(base, 'ping', { headers: { Origin: 'tauri://localhost' } });

    expect(res.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
    expect(res.headers.get('vary')).toBe('Origin');
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('gzips a large response when the client accepts it', async () => {
    const base = start();
    const res = await call(base, 'big', { headers: { 'Accept-Encoding': 'gzip' } });

    expect(res.status).toBe(200);
    // `fetch` decodes it transparently, so the payload is the assertion that survives.
    const body = (await res.json()) as { result: { data: string } };
    expect(body.result.data).toHaveLength(4096);
  });

  it('leaves a small response alone', async () => {
    const base = start();
    const res = await call(base, 'ping', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.json()).toMatchObject({ result: { data: 'pong' } });
  });

  it('reports a throwing procedure as a tRPC error, not as a dropped connection', async () => {
    const base = start();
    const res = await call(base, 'boom');

    // tRPC itself turns a thrown procedure into a 500 with an error envelope; the server's own
    // catch is the layer behind that, for anything the handler cannot itself render.
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error?: { message?: string } };
    expect(body.error?.message).toBeTruthy();
  });

  it('still requires the token for an unknown procedure', async () => {
    // The auth gate is in front of routing, so a wrong path must not reveal whether it exists.
    const base = start();
    const unauthorized = await fetch(`${base}/trpc/nope.nope`);
    expect(unauthorized.status).toBe(401);
    const authorized = await call(base, 'nope.nope');
    expect(authorized.status).toBe(404);
  });

  it('binds loopback only', async () => {
    // The sidecar is never a network service: the token is the gate, and this is the wall.
    start();
    expect(server!.hostname).toBe('127.0.0.1');
  });
});

describe('isAllowedOrigin', () => {
  const windows = { platform: 'win32', dev: false } as const;
  const mac = { platform: 'darwin', dev: false } as const;

  it("takes the webview's origin on each platform, and no origin at all", () => {
    for (const origin of ['http://tauri.localhost', 'https://tauri.localhost', null]) {
      expect({ origin, ok: isAllowedOrigin(origin, windows) }).toEqual({ origin, ok: true });
    }
    expect(isAllowedOrigin('tauri://localhost', mac)).toBe(true);
    expect(isAllowedOrigin('tauri://localhost', { platform: 'linux', dev: false })).toBe(true);
  });

  it('takes the Vite origins only in a source run', () => {
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5273']) {
      expect(isAllowedOrigin(origin, { platform: 'win32', dev: true })).toBe(true);
      expect(isAllowedOrigin(origin, windows)).toBe(false);
    }
  });

  it('refuses a foreign origin on Windows', () => {
    for (const origin of ['https://evil.example', 'http://localhost:8080', 'null']) {
      expect({ origin, ok: isAllowedOrigin(origin, windows) }).toEqual({ origin, ok: false });
    }
  });
});

describe('isLoopbackHost', () => {
  it('takes the loopback names with the server port, and nothing else', () => {
    for (const host of ['127.0.0.1:4000', 'localhost:4000', '[::1]:4000']) {
      expect(isLoopbackHost(host, 4000)).toBe(true);
    }
    for (const host of [
      'evil.example:4000',
      '127.0.0.1:4001',
      'localhost',
      '127.0.0.1.evil.example:4000',
      null
    ]) {
      expect({ host, ok: isLoopbackHost(host, 4000) }).toEqual({ host, ok: false });
    }
  });
});

describe('createHttpServer — origin and host', () => {
  let server: ReturnType<typeof createHttpServer> | null = null;
  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  const t = initTRPC.create();
  const router = t.router({ ping: t.procedure.query(() => 'pong') });
  const start = () => {
    server = createHttpServer({ authToken: 'secret', router });
    return server.port as number;
  };

  /** A raw request, because `fetch` sets `Host` itself. */
  async function rawStatus(port: number, host: string): Promise<number> {
    const { connect } = await import('node:net');
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(
          `GET /trpc/ping HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer secret\r\n` +
            'Connection: close\r\n\r\n'
        );
      });
      let text = '';
      socket.on('data', (chunk) => {
        text += chunk.toString();
      });
      socket.on('end', () => resolve(Number(text.split(' ')[1])));
      socket.on('error', reject);
    });
  }

  it('refuses a Host that is not this loopback server, before the token', async () => {
    const port = start();
    expect(await rawStatus(port, `127.0.0.1:${port}`)).toBe(200);
    expect(await rawStatus(port, `rebound.example:${port}`)).toBe(403);
  });

  it('refuses a web origin with 403 and no CORS allowance on every platform', async () => {
    const port = start();
    const res = await fetch(`http://127.0.0.1:${port}/trpc/ping`, {
      headers: { Origin: 'https://evil.example', Authorization: 'Bearer secret' }
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('serves a caller with no origin and the token, and refuses one without the token', async () => {
    const port = start();
    const auth = { headers: { Authorization: 'Bearer secret' } };
    expect((await fetch(`http://127.0.0.1:${port}/trpc/ping`, auth)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/trpc/ping`)).status).toBe(401);
  });
});

describe('createHttpServer — no token in the log', () => {
  let server: ReturnType<typeof createHttpServer> | null = null;
  const spies: Array<{ mockRestore(): void }> = [];
  afterEach(() => {
    server?.stop(true);
    server = null;
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  const t = initTRPC.create();
  const router = t.router({
    ping: t.procedure.query(() => 'pong'),
    boom: t.procedure.query(() => {
      throw new Error('procedure exploded');
    })
  });

  it('writes no line that holds the token or the query of a request', async () => {
    const lines: string[] = [];
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
      spies.push(
        spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
          lines.push(
            JSON.stringify(args, (_key, value) => (value instanceof Error ? String(value) : value))
          );
        }) as never)
      );
    }
    server = createHttpServer({ authToken: 'secret-probe', router });
    const base = `http://127.0.0.1:${server.port}`;
    const probes: Array<[string, RequestInit]> = [
      ['/trpc/ping?token=secret-probe', {}],
      ['/trpc/ping?token=secret-probe', { headers: { Origin: 'https://evil.example' } }],
      ['/trpc/ping?token=secret-probe', { headers: { Origin: 'http://attacker.localhost:9' } }],
      ['/trpc/boom?token=secret-probe', { headers: { Authorization: 'Bearer secret-probe' } }],
      ['/trpc/nope?token=secret-probe', { headers: { Authorization: 'Bearer secret-probe' } }],
      [
        '/trpc/ping?token=secret-probe',
        { method: 'OPTIONS', headers: { Origin: 'tauri://localhost' } }
      ],
      ['/elsewhere?token=secret-probe', {}],
      ['/host/x?token=secret-probe', {}]
    ];
    for (const [path, init] of probes) await (await fetch(`${base}${path}`, init)).text();

    expect(
      lines.filter((line) => line.includes('secret-probe') || line.includes('?token'))
    ).toEqual([]);
  });
});

describe('originVerdict', () => {
  const windows: OriginPolicy = { platform: 'win32', dev: false };
  const unmeasured: OriginPolicy[] = [
    { platform: 'darwin', dev: false },
    { platform: 'linux', dev: false }
  ];

  it('allows the documented webview origins and no origin on every platform', () => {
    for (const policy of [windows, ...unmeasured]) {
      for (const origin of [
        'tauri://localhost',
        'http://tauri.localhost',
        'https://tauri.localhost',
        null
      ]) {
        expect({ origin, verdict: originVerdict(origin, policy) }).toEqual({
          origin,
          verdict: 'allow'
        });
      }
    }
  });

  it('refuses every web origin that is not on this machine, on every platform', () => {
    for (const policy of [windows, ...unmeasured]) {
      for (const origin of [
        'https://evil.example',
        'http://evil.example:8080',
        'http://192.168.1.5',
        'https://127.0.0.1.evil.example',
        'http://localhost.evil.example',
        'not an origin'
      ]) {
        expect({ origin, verdict: originVerdict(origin, policy) }).toEqual({
          origin,
          verdict: 'refuse'
        });
      }
    }
  });

  it('lets an origin that could be the webview through on macOS and Linux only', () => {
    for (const origin of [
      'null',
      'tauri://other',
      'monghoul-app://localhost',
      'http://127.0.0.1:3000',
      'http://localhost:8080',
      'http://[::1]:9000',
      'https://app.localhost'
    ]) {
      expect({ origin, verdict: originVerdict(origin, windows) }).toEqual({
        origin,
        verdict: 'refuse'
      });
      for (const policy of unmeasured) {
        expect({ origin, verdict: originVerdict(origin, policy) }).toEqual({
          origin,
          verdict: 'unmeasured'
        });
      }
    }
  });

  it('keeps isAllowedOrigin as the yes or no of the verdict', () => {
    expect(isAllowedOrigin('http://localhost:8080', windows)).toBe(false);
    expect(isAllowedOrigin('http://localhost:8080', { platform: 'linux', dev: false })).toBe(true);
    expect(isAllowedOrigin('https://evil.example', { platform: 'linux', dev: false })).toBe(false);
  });
});

describe('createHttpServer — CORS and the origin log', () => {
  let server: ReturnType<typeof createHttpServer> | null = null;
  const spies: Array<{ mockRestore(): void }> = [];
  afterEach(() => {
    server?.stop(true);
    server = null;
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  const t = initTRPC.create();
  const router = t.router({ ping: t.procedure.query(() => 'pong') });
  const auth = { Authorization: 'Bearer secret' };

  function start(originPolicy: OriginPolicy): string {
    server = createHttpServer({ authToken: 'secret', router, originPolicy });
    return `http://127.0.0.1:${server.port}`;
  }

  /** Every `Access-Control-*` header and `Vary`, by lower-case name. */
  function corsOf(res: Response): Record<string, string> {
    const out: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      if (name.startsWith('access-control-') || name === 'vary') out[name] = value;
    });
    return out;
  }

  function preflight(base: string, origin: string): Promise<Response> {
    return fetch(`${base}/trpc/system.onTaskEvent`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization, last-event-id'
      }
    });
  }

  it('answers an allowed preflight with 204 and exact headers', async () => {
    const base = start({ platform: 'win32', dev: false });
    const res = await preflight(base, 'http://tauri.localhost');
    expect(res.status).toBe(204);
    expect(corsOf(res)).toEqual({
      'access-control-allow-origin': 'http://tauri.localhost',
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'Authorization, Content-Type, Last-Event-ID',
      vary: 'Origin'
    });
  });

  it('lets the webview reach the loopback server when Chromium asks about the private network', async () => {
    const base = start({ platform: 'win32', dev: false });
    const ask = (origin: string, extra: Record<string, string> = {}) =>
      fetch(`${base}/trpc/ping`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'authorization',
          ...extra
        }
      });
    const asked = { 'Access-Control-Request-Private-Network': 'true' };

    const allowed = await ask('http://tauri.localhost', asked);
    const notAsked = await ask('http://tauri.localhost');
    const refused = await ask('https://evil.example', asked);

    expect([allowed.status, notAsked.status, refused.status]).toEqual([204, 204, 403]);
    expect(allowed.headers.get('access-control-allow-private-network')).toBe('true');
    expect(notAsked.headers.get('access-control-allow-private-network')).toBeNull();
    expect(refused.headers.get('access-control-allow-private-network')).toBeNull();
  });

  it('refuses a preflight from a refused origin with 403 and no allowance', async () => {
    const base = start({ platform: 'darwin', dev: false });
    const res = await preflight(base, 'https://evil.example');
    expect(res.status).toBe(403);
    expect(corsOf(res)).toEqual({ vary: 'Origin' });
  });

  it('lets the renderer read a 401 and a 404, so a bad token does not look like a network error', async () => {
    const base = start({ platform: 'win32', dev: false });
    const origin = { Origin: 'http://tauri.localhost' };
    const unauthorized = await fetch(`${base}/trpc/ping`, { headers: origin });
    const missing = await fetch(`${base}/elsewhere`, { headers: origin });
    const ok = await fetch(`${base}/trpc/ping`, { headers: { ...origin, ...auth } });
    for (const res of [unauthorized, missing, ok]) {
      expect(corsOf(res)).toEqual({
        'access-control-allow-origin': 'http://tauri.localhost',
        vary: 'Origin'
      });
    }
    expect([unauthorized.status, missing.status, ok.status]).toEqual([401, 404, 200]);
  });

  it('sends no allowance to a caller with no origin', async () => {
    const base = start({ platform: 'win32', dev: false });
    const res = await fetch(`${base}/trpc/ping`, { headers: auth });
    expect(res.status).toBe(200);
    expect(corsOf(res)).toEqual({ vary: 'Origin' });
  });

  it('serves an unmeasured origin on Linux, and logs each distinct origin once without the URL', async () => {
    const lines: string[] = [];
    for (const level of ['info', 'warn'] as const) {
      spies.push(
        spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
          lines.push(JSON.stringify(args));
        }) as never)
      );
    }
    const base = start({ platform: 'linux', dev: false });
    const call = (origin: string) =>
      fetch(`${base}/trpc/ping?token=secret-probe`, { headers: { Origin: origin, ...auth } });

    const first = await call('http://localhost:8080');
    await call('http://localhost:8080');
    const refused = await call('https://evil.example');
    await call('https://evil.example');
    await call('tauri://localhost');

    expect([first.status, refused.status]).toEqual([200, 403]);
    expect(lines.filter((line) => line.includes('http://localhost:8080'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('https://evil.example'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('tauri://localhost'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('secret-probe') || line.includes('/trpc'))).toEqual(
      []
    );
  });
});
