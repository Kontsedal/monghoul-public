import { describe, expect, it } from 'bun:test';
import { OidcSignInError } from '@sidecar/providers/mongodb/auth/oidc/oidcErrors';
import {
  authorizationUrlProblem,
  isLoopbackHost,
  oidcIssuerProblem
} from '@sidecar/providers/mongodb/auth/oidc/oidcIssuer';
import { waitForRedirect } from '@sidecar/providers/mongodb/auth/oidc/oidcLoopback';
import { escapeHtml, signInPage } from '@sidecar/providers/mongodb/auth/oidc/oidcPages';

/**
 * The loopback listener of a MONGODB-OIDC sign-in, with real requests on a free port: a stray
 * request must not end the wait, the right one must, every page escapes what it shows, a taken
 * port is an error that names it, and the listener closes after every ending.
 */

/** A port nothing listens on: the OS picks one, and the probe lets it go. */
function freePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}

const STATE = 'state-1234';

async function get(url: string): Promise<{ status: number; body: string } | 'refused'> {
  try {
    const response = await fetch(url, { headers: { Connection: 'close' } });
    return { status: response.status, body: await response.text() };
  } catch {
    return 'refused';
  }
}

/** Whether `promise` is still pending after the event loop turns a few times. */
async function pending(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );
  await Bun.sleep(30);
  return !settled;
}

function listen(path = '/redirect', host = '127.0.0.1') {
  const port = freePort();
  const controller = new AbortController();
  const base = `http://${host}:${port}${path}`;
  const wait = waitForRedirect({ redirectUri: base, state: STATE, signal: controller.signal });
  wait.result.catch(() => {});
  return { port, base, wait, controller };
}

describe('the loopback listener', () => {
  it('a wrong or missing state gets a plain page and does not end the wait', async () => {
    const { base, wait } = listen();
    try {
      const wrong = await get(`${base}?code=abc&state=other`);
      const missing = await get(`${base}?code=abc`);

      expect(wrong).toMatchObject({ status: 400 });
      expect(missing).toMatchObject({ status: 400 });
      expect((wrong as { body: string }).body).toContain('does not match a sign-in');
      expect(await pending(wait.result)).toBe(true);
    } finally {
      wait.close();
    }
  });

  it('answers only the redirect path', async () => {
    const { port, wait } = listen('/cb');
    try {
      expect(await get(`http://127.0.0.1:${port}/other?state=${STATE}&code=x`)).toMatchObject({
        status: 404
      });
      expect(await pending(wait.result)).toBe(true);
    } finally {
      wait.close();
    }
  });

  it('the right state with a code ends the wait, says the tab can close, and closes', async () => {
    const { base, wait } = listen();

    const answer = await get(`${base}?code=the-code&state=${STATE}`);
    const params = await wait.result;

    expect(answer).toMatchObject({ status: 200 });
    expect((answer as { body: string }).body).toContain('You can close this tab');
    expect(params.get('code')).toBe('the-code');
    expect(await get(`${base}?code=again&state=${STATE}`)).toBe('refused');
  });

  it("escapes the provider's text on the page and ends the wait as failed", async () => {
    const { base, wait } = listen();
    const hostile = '<script>alert("x")</script>&<img src=x>';

    const answer = await get(
      `${base}?state=${STATE}&error=server_error&error_description=${encodeURIComponent(hostile)}`
    );
    const error = await wait.result.then(
      () => null,
      (reason: unknown) => reason
    );

    const body = (answer as { body: string }).body;
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('<img');
    expect(body).toContain(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&lt;img src=x&gt;'
    );
    expect(error).toBeInstanceOf(OidcSignInError);
    expect((error as OidcSignInError).outcome).toBe('failed');
    expect((error as Error).message).toContain('The identity provider refused the sign-in');
    expect(await get(`${base}?state=${STATE}&code=x`)).toBe('refused');
  });

  it('access_denied is a cancelled sign-in', async () => {
    const { base, wait } = listen();

    const answer = await get(`${base}?state=${STATE}&error=access_denied`);
    const error = (await wait.result.catch((reason: unknown) => reason)) as OidcSignInError;

    expect((answer as { body: string }).body).toContain('cancelled');
    expect(error.outcome).toBe('cancelled');
  });

  it('a taken port is an error that names the port and the Redirect URI', () => {
    const port = freePort();
    const other = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response('other') });
    try {
      expect(() =>
        waitForRedirect({
          redirectUri: `http://127.0.0.1:${port}/redirect`,
          state: STATE,
          signal: new AbortController().signal
        })
      ).toThrow(`Port ${port} of the Redirect URI is in use by another program`);
    } finally {
      other.stop(true);
    }
  });

  it('localhost listens on both loopback addresses, and either taken is the named error', async () => {
    const { port, wait } = listen('/redirect', 'localhost');
    try {
      expect(await get(`http://127.0.0.1:${port}/redirect`)).toMatchObject({ status: 400 });
      expect(await get(`http://[::1]:${port}/redirect`)).toMatchObject({ status: 400 });
    } finally {
      wait.close();
    }

    const taken = freePort();
    const other = Bun.serve({ hostname: '127.0.0.1', port: taken, fetch: () => new Response('') });
    try {
      expect(() =>
        waitForRedirect({
          redirectUri: `http://localhost:${taken}/redirect`,
          state: STATE,
          signal: new AbortController().signal
        })
      ).toThrow(`Port ${taken}`);
      // The failed start left nothing bound on the other address.
      expect(await get(`http://[::1]:${taken}/redirect`)).toBe('refused');
    } finally {
      other.stop(true);
    }
  });

  it('the signal ends the wait with its reason and closes the listener', async () => {
    const { base, wait, controller } = listen();
    const reason = new OidcSignInError('timed-out', 'too slow');

    controller.abort(reason);

    expect(await wait.result.catch((error: unknown) => error)).toBe(reason);
    expect(await get(`${base}?state=${STATE}&code=x`)).toBe('refused');
  });

  it('close ends the wait and closes the listener', async () => {
    const { base, wait } = listen();

    wait.close();

    expect(await wait.result.catch((error: unknown) => (error as OidcSignInError).outcome)).toBe(
      'cancelled'
    );
    expect(await get(`${base}?state=${STATE}&code=x`)).toBe('refused');
  });
});

describe('the pages', () => {
  it('escape the five HTML characters', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;'
    );
  });

  it('hold no script and no external resource', () => {
    for (const kind of ['done', 'failed', 'cancelled', 'stray'] as const) {
      const html = signInPage(kind, 'detail');
      expect(html).not.toMatch(/<script|<link|<img|src=|https?:\/\//i);
    }
  });
});

describe('the sign-in page rule', () => {
  it('opens only a web page: https, or http on this computer', () => {
    expect(authorizationUrlProblem('https://login.example.com/authorize?x=1')).toBeNull();
    expect(authorizationUrlProblem('http://localhost:28090/monghoul/authorize')).toBeNull();
    expect(authorizationUrlProblem('http://login.example.com/authorize')).toContain('https');
  });

  it('refuses an address the opener would start as a program or a file', () => {
    for (const address of [
      'file:///C:/Windows/System32/calc.exe',
      'ms-settings:',
      'javascript:alert(1)',
      'not a url'
    ]) {
      expect(authorizationUrlProblem(address)).not.toBeNull();
    }
  });
});

describe('the issuer rule', () => {
  it('takes https anywhere and http on this computer only', () => {
    expect(oidcIssuerProblem('https://login.example.com/tenant')).toBeNull();
    expect(oidcIssuerProblem('http://localhost:28090/monghoul')).toBeNull();
    expect(oidcIssuerProblem('http://127.0.0.5:8080')).toBeNull();
    expect(oidcIssuerProblem('http://[::1]:8080/x')).toBeNull();
  });

  it('refuses http on another host with a sentence that names the issuer', () => {
    const problem = oidcIssuerProblem('http://idp.example.com/realm');

    expect(problem).toContain('http://idp.example.com/realm');
    expect(problem).toContain('https');
    expect(oidcIssuerProblem('ftp://localhost/x')).not.toBeNull();
    expect(oidcIssuerProblem('not a url')).toContain('not a URL');
  });

  it('knows the loopback hosts', () => {
    expect(isLoopbackHost('LOCALHOST')).toBe(true);
    expect(isLoopbackHost('127.1.2.3')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('128.0.0.1')).toBe(false);
    expect(isLoopbackHost('localhost.example.com')).toBe(false);
  });
});
