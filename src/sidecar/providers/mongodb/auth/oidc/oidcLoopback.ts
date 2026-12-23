/**
 * The loopback listener that receives the provider's redirect after sign-in (`Bun.serve` on
 * loopback only, like `mcp/transport/mcpHttpHost.ts`). It binds the Redirect URI's host and port, both
 * `127.0.0.1` and `::1` for `localhost`, so no other program can take the code; a taken port is an
 * error naming it. A request with a wrong or missing `state` gets a plain page and neither
 * completes nor cancels the wait. It closes as soon as the wait ends.
 */
import { OidcSignInError, portInUseText, providerText } from './oidcErrors';
import { PAGE_HEADERS, type SignInPageKind, signInPage } from './oidcPages';

export interface RedirectWait {
  /** The redirect's query, once a request with the right `state` and a code arrives. */
  result: Promise<URLSearchParams>;
  /** Stops the listener. The wait rejects if it has not ended. */
  close(): void;
}

type Server = ReturnType<typeof Bun.serve>;

/** The addresses `Bun.serve` binds for a Redirect URI's host name. */
function bindHosts(hostname: string): string[] {
  if (hostname === 'localhost') return ['127.0.0.1', '::1'];
  return [hostname.replace(/^\[|\]$/g, '')];
}

const isPortInUse = (error: unknown) =>
  (error as { code?: unknown })?.code === 'EADDRINUSE' || /EADDRINUSE/.test(String(error));

const page = (kind: SignInPageKind, status: number, detail?: string) =>
  new Response(signInPage(kind, detail), {
    status,
    // No keep-alive: a closed listener must refuse the next request, not serve it on an old socket.
    headers: { ...PAGE_HEADERS, Connection: 'close' }
  });

const plain = (status: number, text: string) =>
  new Response(text, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' }
  });

/**
 * Listens for the redirect to `redirectUri` with `state`. Throws `OidcSignInError` at once when
 * the port is taken or nothing can bind.
 */
export function waitForRedirect(options: {
  redirectUri: string;
  state: string;
  signal: AbortSignal;
}): RedirectWait {
  const target = new URL(options.redirectUri);
  const port = Number(target.port);
  let resolve!: (params: URLSearchParams) => void;
  let reject!: (error: Error) => void;
  const result = new Promise<URLSearchParams>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  let ended = false;
  /** A request ended the wait: its page is still on its way, so the listener stops gently. */
  let answered = false;

  const handle = (request: Request): Response => {
    const url = new URL(request.url);
    if (url.pathname !== target.pathname) return plain(404, 'Not found.');
    if (request.method !== 'GET') return plain(405, 'Method not allowed.');
    const params = url.searchParams;
    if (ended || params.get('state') !== options.state) return page('stray', 400);
    answered = true;
    const error = params.get('error');
    if (error !== null) {
      if (error === 'access_denied') {
        reject(
          new OidcSignInError(
            'cancelled',
            'The sign-in was cancelled in the browser. Connect again to sign in.'
          )
        );
        return page('cancelled', 200);
      }
      const reason = providerText(params.get('error_description') || error);
      reject(new OidcSignInError('failed', `The identity provider refused the sign-in: ${reason}`));
      return page('failed', 200, reason);
    }
    if (!params.get('code')) {
      reject(new OidcSignInError('failed', 'The identity provider sent no sign-in code.'));
      return page('failed', 400);
    }
    resolve(params);
    return page('done', 200);
  };

  const servers: Server[] = [];
  const stopAll = (force: boolean) => {
    for (const server of servers.splice(0)) server.stop(force);
  };
  for (const hostname of bindHosts(target.hostname)) {
    try {
      servers.push(Bun.serve({ hostname, port, fetch: handle }));
    } catch (error) {
      if (isPortInUse(error)) {
        stopAll(true);
        throw new OidcSignInError('failed', portInUseText(port));
      }
      // `::1` of `localhost` on a computer with no IPv6: the other address is enough.
    }
  }
  if (servers.length === 0) {
    throw new OidcSignInError(
      'failed',
      `The app could not listen on ${options.redirectUri}. Change the Redirect URI.`
    );
  }

  const onAbort = () => reject(abortError(options.signal));
  if (options.signal.aborted) onAbort();
  else options.signal.addEventListener('abort', onAbort, { once: true });

  // After a request's answer, stop taking new requests and let that answer go; else stop at once.
  const end = () => finish(!answered);
  void result.then(end, end);
  function finish(force: boolean) {
    ended = true;
    options.signal.removeEventListener('abort', onAbort);
    stopAll(force);
  }

  return {
    result,
    close() {
      // After the redirect, the listener already stopped and its last page may still be sending.
      if (ended) return;
      reject(new OidcSignInError('cancelled', 'The sign-in was cancelled.'));
      finish(true);
    }
  };
}

/** The signal's reason as an Error, so a caller can tell a cancel from a timeout. */
function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  return reason instanceof Error ? reason : new OidcSignInError('cancelled', String(reason));
}
