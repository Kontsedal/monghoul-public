import { describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import { OIDC_SIGN_IN_REQUIRED_TEXT, OIDC_WAITING_TEXT } from '@shared/oidcSignIn';
import {
  OidcSignInError,
  OidcSignInRequiredError,
  SIGN_IN_CANCELLED_TEXT
} from '@sidecar/providers/mongodb/auth/oidc/oidcErrors';
import type { OidcFlow, OidcIdp, OidcTokens } from '@sidecar/providers/mongodb/auth/oidc/oidcFlow';
import {
  type OidcKey,
  OidcSignIns,
  type TokenRequest
} from '@sidecar/providers/mongodb/auth/oidc/oidcSignIns';
import { rejection } from '@tests/helpers/rejection';

/**
 * The MONGODB-OIDC token store with a fake flow: one sign-in for many callers, the refresh before
 * a new sign-in, no browser for a caller that is not interactive, sign-out, a cancel that frees the
 * key, and no token in any error, event or log line.
 */

const IDP: OidcIdp = { issuer: 'https://idp.example.com/realm', clientId: 'monghoul' };
const KEY: OidcKey = { profileId: 'p1', issuer: IDP.issuer, clientId: 'monghoul', username: null };

/** Token text that a leak check can find anywhere. */
const ACCESS = 'SECRET-ACCESS';
const REFRESH = 'SECRET-REFRESH';

interface FakeFlowOptions {
  /** Seconds each token lives. */
  lifetime?: number;
  /** The refresh grant fails. */
  refreshFails?: boolean;
  /** No refresh token in the answer. */
  noRefreshToken?: boolean;
  /** The browser step waits until `release()`. */
  hold?: boolean;
}

function fakeFlow(options: FakeFlowOptions = {}) {
  let issued = 0;
  const calls = { signIn: 0, refresh: 0, signInAborted: 0 };
  let release: (() => void) | undefined;
  const tokens = (): OidcTokens => {
    issued++;
    const receivedAt = Date.now();
    return {
      accessToken: `${ACCESS}-${issued}`,
      expiresAt: receivedAt + (options.lifetime ?? 3600) * 1000,
      receivedAt,
      refreshToken: options.noRefreshToken ? null : `${REFRESH}-${issued}`
    };
  };
  const flow: OidcFlow = {
    async signIn(_idp, { signal, browser }) {
      calls.signIn++;
      await Bun.sleep(1);
      browser.open('https://idp.example.com/realm/authorize?client_id=monghoul');
      if (options.hold) {
        await new Promise<void>((resolve, reject) => {
          release = resolve;
          signal.addEventListener('abort', () => {
            calls.signInAborted++;
            reject(signal.reason);
          });
        });
      }
      browser.returned();
      return tokens();
    },
    async refresh(_idp, refreshToken, _signal) {
      calls.refresh++;
      await Bun.sleep(1);
      if (options.refreshFails) {
        throw new OidcSignInError(
          'failed',
          'The identity provider refused to refresh: invalid_grant'
        );
      }
      return { ...tokens(), refreshToken: options.noRefreshToken ? null : refreshToken };
    }
  };
  return { flow, calls, release: () => release?.() };
}

function makeStore(options: FakeFlowOptions = {}, timeoutMs?: number) {
  const fake = fakeFlow(options);
  const events: AtomicEvent[] = [];
  const logs: unknown[] = [];
  const record = (...args: unknown[]) => {
    logs.push(args);
  };
  const progress: { id: string; text: string }[] = [];
  const operations = {
    getAll: () => [{ id: 'op1', progress: null, progressDescription: 'Establishing connection…' }],
    updateProgress: (id: string, _progress: number | null, text: string) => {
      progress.push({ id, text });
    }
  };
  const store = new OidcSignIns({
    flow: fake.flow,
    broadcast: (event) => events.push(event),
    operations: operations as never,
    log: { info: record, warn: record } as never,
    ...(timeoutMs === undefined ? {} : { timeoutMs })
  });
  return { store, ...fake, events, logs, progress };
}

const interactive = (extra: Partial<TokenRequest> = {}): TokenRequest => ({
  connectionId: 'p1',
  interactive: true,
  redirectUri: 'http://localhost:27097/redirect',
  ...extra
});
const background = (extra: Partial<TokenRequest> = {}): TokenRequest =>
  interactive({ interactive: false, ...extra });

const startedIds = (events: AtomicEvent[]) =>
  events.flatMap((event) => (event.type === 'oidcSignIn:started' ? [event.payload.signInId] : []));

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(2);
}

describe('the OIDC token store', () => {
  it('signs in once for many callers of one key, and answers each from memory after', async () => {
    const { store, calls, events } = makeStore();

    const answers = await Promise.all([
      store.tokenFor(KEY, IDP, interactive()),
      store.tokenFor(KEY, IDP, interactive()),
      store.tokenFor(KEY, IDP, background())
    ]);
    const later = await store.tokenFor(KEY, IDP, background());

    expect(calls.signIn).toBe(1);
    expect(new Set(answers.map((tokens) => tokens.accessToken)).size).toBe(1);
    expect(later.accessToken).toBe(answers[0]?.accessToken as string);
    expect(events.map((event) => event.type)).toEqual(['oidcSignIn:started', 'oidcSignIn:ended']);
    const [started, ended] = events as [
      Extract<AtomicEvent, { type: 'oidcSignIn:started' }>,
      Extract<AtomicEvent, { type: 'oidcSignIn:ended' }>
    ];
    expect(started.payload).toMatchObject({ connectionId: 'p1', providerHost: 'idp.example.com' });
    expect(ended.payload).toMatchObject({ outcome: 'done', message: null });
    expect(ended.payload.signInId).toBe(started.payload.signInId);
  });

  it('refreshes an expired token before it would ask for a new sign-in', async () => {
    const { store, calls } = makeStore({ lifetime: 0 });

    const first = await store.tokenFor(KEY, IDP, interactive());
    const second = await store.tokenFor(KEY, IDP, background());

    expect(calls).toMatchObject({ signIn: 1, refresh: 1 });
    expect(second.accessToken).not.toBe(first.accessToken);
  });

  it('a token the server refused is never answered again: the store refreshes it', async () => {
    const { store, calls } = makeStore();
    const first = await store.tokenFor(KEY, IDP, interactive());

    const second = await store.tokenFor(KEY, IDP, background({ refused: first.accessToken }));

    expect(calls.refresh).toBe(1);
    expect(second.accessToken).not.toBe(first.accessToken);
  });

  it('a caller that is not interactive never opens a browser: it gets the typed error', async () => {
    const { store, calls, events } = makeStore();

    const error = await store.tokenFor(KEY, IDP, background()).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(OidcSignInRequiredError);
    expect((error as Error).message).toBe(OIDC_SIGN_IN_REQUIRED_TEXT);
    expect(calls.signIn).toBe(0);
    expect(events).toEqual([]);
  });

  it('a failed refresh opens the browser only for an interactive caller', async () => {
    const { store, calls } = makeStore({ lifetime: 0, refreshFails: true });
    await store.tokenFor(KEY, IDP, interactive());

    const quiet = await store.tokenFor(KEY, IDP, background()).catch((reason: unknown) => reason);
    expect(quiet).toBeInstanceOf(OidcSignInRequiredError);
    expect(calls.signIn).toBe(1);

    await store.tokenFor(KEY, IDP, interactive());
    expect(calls.signIn).toBe(2);
  });

  it('a person who joins a background renewal that fails signs in after it', async () => {
    const { store, calls } = makeStore({ lifetime: 0, refreshFails: true });
    await store.tokenFor(KEY, IDP, interactive());

    const [quiet, person] = await Promise.allSettled([
      store.tokenFor(KEY, IDP, background()),
      store.tokenFor(KEY, IDP, interactive())
    ]);

    expect(quiet.status).toBe('rejected');
    expect(person.status).toBe('fulfilled');
    expect(calls.signIn).toBe(2);
  });

  it('uses a token that nothing can renew while the server still takes it', async () => {
    const { store, calls } = makeStore({ noRefreshToken: true, lifetime: 30 });
    await store.tokenFor(KEY, IDP, interactive());

    // 30 s left is inside the margin, but there is no refresh token: no second browser sign-in.
    await store.tokenFor(KEY, IDP, interactive({ minValidityMs: 60_000 }));

    expect(calls.signIn).toBe(1);
  });

  it('sign-out forgets the tokens: the next interactive call signs in again', async () => {
    const { store, calls, logs } = makeStore();
    await store.tokenFor(KEY, IDP, interactive());

    store.signOut('p1');

    expect(await rejection(store.tokenFor(KEY, IDP, background()))).toBeInstanceOf(
      OidcSignInRequiredError
    );
    await store.tokenFor(KEY, IDP, interactive());
    expect(calls.signIn).toBe(2);
    expect(JSON.stringify(logs)).toContain('Signed out');
  });

  it('a refresh that answers after a sign-out leaves no token in memory', async () => {
    // The provider's answer is on its way when the person signs out. A flow that does not stop at
    // the signal still returns tokens, and the store must not keep them.
    let answer: ((tokens: OidcTokens) => void) | undefined;
    const now = Date.now();
    const expired: OidcTokens = {
      accessToken: `${ACCESS}-old`,
      expiresAt: now - 1000,
      receivedAt: now - 5000,
      refreshToken: `${REFRESH}-old`
    };
    let signIns = 0;
    const flow: OidcFlow = {
      async signIn(_idp, { browser }) {
        signIns++;
        browser.open('https://idp.example.com/realm/authorize');
        browser.returned();
        return signIns === 1 ? expired : { ...expired, expiresAt: Date.now() + 3600_000 };
      },
      refresh: () => new Promise<OidcTokens>((resolve) => (answer = resolve))
    };
    const store = new OidcSignIns({
      flow,
      broadcast: () => {},
      log: { info: () => {}, warn: () => {} } as never
    });
    await store.tokenFor(KEY, IDP, interactive());

    const renewal = rejection(store.tokenFor(KEY, IDP, background()));
    await Bun.sleep(5);
    void store.signOut('p1');
    answer?.({ ...expired, accessToken: `${ACCESS}-late`, expiresAt: Date.now() + 3600_000 });

    expect(await renewal).toBeInstanceOf(OidcSignInError);
    expect(await rejection(store.tokenFor(KEY, IDP, background()))).toBeInstanceOf(
      OidcSignInRequiredError
    );
  });

  it('a profile, another issuer and another user are separate keys', async () => {
    const { store, calls } = makeStore();

    await store.tokenFor(KEY, IDP, interactive());
    await store.tokenFor({ ...KEY, profileId: 'p2' }, IDP, interactive());
    await store.tokenFor({ ...KEY, issuer: 'https://other.example' }, IDP, interactive());
    await store.tokenFor({ ...KEY, username: 'bob' }, IDP, interactive());

    expect(calls.signIn).toBe(4);
  });

  it('a cancelled sign-in ends its callers and frees the key for the next attempt', async () => {
    const { store, calls, events } = makeStore({ hold: true });
    const waiting = store.tokenFor(KEY, IDP, interactive()).catch((reason: unknown) => reason);
    await until(() => startedIds(events).length === 1);

    expect(store.cancel(startedIds(events)[0] as string)).toBe(true);
    const error = (await waiting) as OidcSignInError;

    expect(error).toBeInstanceOf(OidcSignInError);
    expect(error.outcome).toBe('cancelled');
    expect(error.message).toBe(SIGN_IN_CANCELLED_TEXT);
    const ended = events.at(-1) as Extract<AtomicEvent, { type: 'oidcSignIn:ended' }>;
    expect(ended.payload).toMatchObject({ outcome: 'cancelled', message: SIGN_IN_CANCELLED_TEXT });
    expect(store.cancel(startedIds(events)[0] as string)).toBe(false);

    const next = store.tokenFor(KEY, IDP, interactive());
    await until(() => startedIds(events).length === 2);
    expect(calls.signIn).toBe(2);
    store.cancel(startedIds(events)[1] as string);
    await next.catch(() => {});
  });

  it("the operation's cancel ends a sign-in that has no other caller", async () => {
    const { store, calls, events } = makeStore({ hold: true });
    const controller = new AbortController();
    const waiting = store
      .tokenFor(KEY, IDP, interactive({ signal: controller.signal }))
      .catch((reason: unknown) => reason);
    await until(() => startedIds(events).length === 1);

    controller.abort(new Error('Operation cancelled'));
    await waiting;
    await until(() => calls.signInAborted === 1);

    expect(calls.signInAborted).toBe(1);
    const ended = events.at(-1) as Extract<AtomicEvent, { type: 'oidcSignIn:ended' }>;
    expect(ended.payload.outcome).toBe('cancelled');
  });

  it('one caller leaving does not end a sign-in another caller still waits for', async () => {
    const { store, calls, events, release } = makeStore({ hold: true });
    const controller = new AbortController();
    const leaving = store
      .tokenFor(KEY, IDP, interactive({ signal: controller.signal }))
      .catch(() => 'left');
    const staying = store.tokenFor(KEY, IDP, interactive());
    await until(() => startedIds(events).length === 1);

    controller.abort(new Error('gone'));
    expect(await leaving).toBe('left');
    release();

    expect((await staying).accessToken).toStartWith(ACCESS);
    expect(calls.signInAborted).toBe(0);
  });

  it('a sign-in ends at its time limit as timed out', async () => {
    const { store, events } = makeStore({ hold: true }, 40);

    const error = (await store
      .tokenFor(KEY, IDP, interactive())
      .catch((reason: unknown) => reason)) as OidcSignInError;

    expect(error.outcome).toBe('timed-out');
    expect(error.message).toContain('5 minutes');
    const ended = events.at(-1) as Extract<AtomicEvent, { type: 'oidcSignIn:ended' }>;
    expect(ended.payload.outcome).toBe('timed-out');
  });

  it('shows the waiting text on the operation and pauses the deadline while the browser is open', async () => {
    const { store, progress, events, release } = makeStore({ hold: true });
    const waits: boolean[] = [];
    const answer = store.tokenFor(
      KEY,
      IDP,
      interactive({ operationId: 'op1', onBrowserWait: (waiting) => waits.push(waiting) })
    );
    await until(() => startedIds(events).length === 1);

    expect(progress).toEqual([{ id: 'op1', text: OIDC_WAITING_TEXT }]);
    expect(waits).toEqual([true]);
    release();
    await answer;

    expect(progress.at(-1)).toEqual({ id: 'op1', text: 'Establishing connection…' });
    expect(waits).toEqual([true, false]);
    const started = events[0] as Extract<AtomicEvent, { type: 'oidcSignIn:started' }>;
    expect(started.payload.operationId).toBe('op1');
  });

  it("a job's token is renewed when it has less than the job's margin left", async () => {
    const { store, calls } = makeStore({ lifetime: 120 });

    expect(await rejection(store.tokenForJob('p1', 300_000))).toBeInstanceOf(
      OidcSignInRequiredError
    );
    const first = await store.tokenFor(KEY, IDP, interactive());
    const job = await store.tokenForJob('p1', 300_000);

    expect(calls.refresh).toBe(1);
    expect(job.accessToken).not.toBe(first.accessToken);
  });

  it('dispose stops a running sign-in and forgets every token', async () => {
    const { store, events } = makeStore({ hold: true });
    const waiting = store.tokenFor(KEY, IDP, interactive()).catch((reason: unknown) => reason);
    await until(() => startedIds(events).length === 1);

    store.dispose();

    expect(((await waiting) as OidcSignInError).outcome).toBe('cancelled');
    expect(await rejection(store.tokenFor(KEY, IDP, background()))).toBeInstanceOf(
      OidcSignInRequiredError
    );
  });

  it('no token appears in an error, an event or a log line', async () => {
    const { store, events, logs } = makeStore({ lifetime: 0, refreshFails: true });
    const errors: unknown[] = [];

    await store.tokenFor(KEY, IDP, interactive());
    await store.tokenFor(KEY, IDP, background()).catch((error: unknown) => errors.push(error));
    await store.tokenFor(KEY, IDP, interactive());
    store.signOut('p1');

    const seen = JSON.stringify({
      events,
      logs,
      errors: errors.map((error) => ({ ...(error as object), message: (error as Error).message }))
    });
    expect(errors.length).toBe(1);
    expect(logs.length).toBeGreaterThan(0);
    expect(seen).not.toContain(ACCESS);
    expect(seen).not.toContain(REFRESH);
  });
});
