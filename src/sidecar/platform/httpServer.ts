import type { AnyRouter } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { logger } from './logger';

const MIN_COMPRESS_SIZE = 1024;

/**
 * The CORS headers for an allowed origin, or `null` for none. It echoes the origin, never `*`. A
 * preflight also names the methods and headers the renderer sends: `Authorization` on every call,
 * `Content-Type` on a mutation and `Last-Event-ID` when the event stream reconnects. `Vary: Origin`
 * goes on every answer, because each one depends on the origin.
 */
export function buildCorsHeaders(origin: string | null, preflight = false): Record<string, string> {
  if (!origin) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    ...(preflight
      ? {
          'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, Last-Event-ID'
        }
      : {}),
    Vary: 'Origin'
  };
}

/** The token of an `Authorization: Bearer` header, the only form `/trpc` takes. */
export function bearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization');
  return auth?.startsWith('Bearer ') ? auth.slice(7) : null;
}

/**
 * The bearer token from the header, else `?token=`. Only the MCP server takes the query form, for
 * old configs and AI clients that cannot set a header. URLs leak into history and proxies, so the
 * modal's snippets use the header.
 */
export function extractToken(request: Request, url: URL): string | null {
  return bearerToken(request) ?? url.searchParams.get('token');
}

/**
 * The app webview's origins, as Tauri 2 documents them: `tauri://localhost` on macOS and Linux,
 * `http://tauri.localhost` on Windows, and `https://tauri.localhost` there with `useHttpsScheme`.
 * Only the Windows one is measured.
 */
const WEBVIEW_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost'
]);

/** The Vite servers of a source run: `bun run dev` on 5173 and the video tools on 5273. */
const DEV_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5273',
  'http://127.0.0.1:5273'
]);

export interface OriginPolicy {
  platform: NodeJS.Platform;
  /** A source run. A packaged sidecar has `NODE_ENV` baked as `production` by `build-server.ts`. */
  dev: boolean;
}

const RUNTIME_POLICY: OriginPolicy = {
  platform: process.platform,
  dev: process.env.NODE_ENV !== 'production'
};

/**
 * What the server does with an `Origin`:
 * - `allow`: no `Origin` (a client that is not a browser, gated by the token), a documented webview
 *   origin, or a Vite origin in a source run.
 * - `unmeasured`: on macOS and Linux, an origin the webview could still send, because its `Origin`
 *   there is not measured: `null`, a scheme that is not `http` or `https`, or a page on this
 *   machine. The server serves it and logs it, so the release rehearsal can settle it.
 * - `refuse`: everything else. A page on a web host is never the app, on any platform.
 */
export type OriginVerdict = 'allow' | 'unmeasured' | 'refuse';

export function originVerdict(
  origin: string | null,
  policy: OriginPolicy = RUNTIME_POLICY
): OriginVerdict {
  if (origin === null || WEBVIEW_ORIGINS.has(origin)) return 'allow';
  if (policy.dev && DEV_ORIGINS.has(origin)) return 'allow';
  if (policy.platform === 'win32') return 'refuse';
  return couldBeWebview(origin) ? 'unmeasured' : 'refuse';
}

/** `null`, a custom scheme, or `http` and `https` on a loopback or `.localhost` host. */
function couldBeWebview(origin: string): boolean {
  if (origin === 'null') return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  const host = url.hostname;
  return (
    host === '127.0.0.1' || host === '[::1]' || host === 'localhost' || host.endsWith('.localhost')
  );
}

export function isAllowedOrigin(
  origin: string | null,
  policy: OriginPolicy = RUNTIME_POLICY
): boolean {
  return originVerdict(origin, policy) !== 'refuse';
}

/** How many distinct origins the server logs at most, so a page that varies its host cannot flood the log. */
const LOGGED_ORIGINS_MAX = 20;

/**
 * Logs each distinct browser origin once, with the verdict and never the URL. The release rehearsal
 * reads these lines to learn the webview's real `Origin` on macOS and Linux.
 */
function originLogger(): (origin: string, verdict: OriginVerdict) => void {
  const seen = new Set<string>();
  return (origin, verdict) => {
    if (seen.has(origin) || seen.size >= LOGGED_ORIGINS_MAX) return;
    seen.add(origin);
    const fields = { origin: origin.slice(0, 200), verdict };
    if (verdict === 'allow') logger.info(fields, 'tRPC origin seen');
    else if (verdict === 'unmeasured') {
      logger.warn(fields, 'tRPC origin not in the documented webview set, served until measured');
    } else logger.warn(fields, 'tRPC request refused: origin not allowed');
  };
}

/** `Host` must be loopback with this port, which refuses DNS rebinding. */
export function isLoopbackHost(host: string | null, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

/** Constant-time string compare to avoid timing side-channels. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Gzip a response in place when the client accepts it and the body is worth it. */
export async function maybeCompress(request: Request, response: Response): Promise<Response> {
  // Skip SSE streams — they must not be buffered
  const ct = response.headers.get('content-type') ?? '';
  if (ct.includes('text/event-stream')) return response;

  if (!(request.headers.get('accept-encoding') ?? '').includes('gzip')) return response;

  const body = await response.arrayBuffer();
  if (body.byteLength < MIN_COMPRESS_SIZE) {
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    });
  }

  const compressed = Bun.gzipSync(new Uint8Array(body));
  const headers = new Headers(response.headers);
  headers.set('Content-Encoding', 'gzip');
  headers.set('Content-Length', String(compressed.byteLength));
  return new Response(compressed, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export interface HttpServerOptions {
  /** Per-startup bearer token; loopback callers must present it to reach /trpc. */
  authToken: string;
  router: AnyRouter;
  /**
   * Handler for `/host/` routes, which only the Tauri host calls; the tRPC token does not open
   * them.
   */
  hostRoute?: (request: Request) => Promise<Response>;
  /** The platform and run kind the origin check uses. Tests set it; the app takes the runtime's. */
  originPolicy?: OriginPolicy;
}

/** The tRPC server on an OS-assigned port; the token gates every /trpc call. The caller owns it. */
export function createHttpServer({
  authToken,
  router,
  hostRoute,
  originPolicy = RUNTIME_POLICY
}: HttpServerOptions) {
  const logOrigin = originLogger();
  return Bun.serve({
    hostname: '127.0.0.1', // loopback only — the sidecar is never a network service
    port: 0,
    idleTimeout: 255, // max value — SSE subscriptions need long-lived connections
    fetch: async (request: Request, server) => {
      if (!isLoopbackHost(request.headers.get('host'), server.port ?? 0)) {
        return new Response('Forbidden', { status: 403 });
      }
      const url = new URL(request.url);
      // Before the origin check and the preflight, with no CORS headers: no browser page may call
      // them, and the shell sends no `Origin`.
      if (url.pathname.startsWith('/host/')) {
        return hostRoute ? hostRoute(request) : new Response('Not Found', { status: 404 });
      }

      const origin = request.headers.get('origin');
      const verdict = originVerdict(origin, originPolicy);
      if (origin !== null) logOrigin(origin, verdict);
      const allowedOrigin = verdict === 'refuse' ? null : origin;
      const corsHeaders = buildCorsHeaders(allowedOrigin);

      if (verdict === 'refuse') {
        return new Response(JSON.stringify({ error: 'Forbidden origin' }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      if (request.method === 'OPTIONS') {
        const headers = buildCorsHeaders(allowedOrigin, true);
        // Chromium's private network check asks before a page calls a loopback server. The
        // webview's page is the app's own, so an allowed origin gets a yes.
        if (allowedOrigin && request.headers.get('access-control-request-private-network')) {
          headers['Access-Control-Allow-Private-Network'] = 'true';
        }
        return new Response(null, { status: 204, headers });
      }

      // tRPC handler (handles queries, mutations, and subscriptions/SSE)
      if (url.pathname.startsWith('/trpc')) {
        // The header only: a token in the URL would reach logs, proxies and crash reports.
        const provided = bearerToken(request);
        if (!provided || !timingSafeEqualStr(provided, authToken)) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 401,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }

        try {
          const response = await fetchRequestHandler({
            endpoint: '/trpc',
            req: request,
            router,
            createContext: () => ({})
          });
          const newHeaders = new Headers(response.headers);
          for (const [k, v] of Object.entries(corsHeaders)) newHeaders.set(k, v);
          const corsResponse = new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: newHeaders
          });
          return maybeCompress(request, corsResponse);
        } catch (error) {
          logger.error({ error }, 'Unhandled error in tRPC handler');
          return new Response(JSON.stringify({ error: 'Internal server error' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
      }

      return new Response('Not Found', { status: 404, headers: corsHeaders });
    }
  });
}
