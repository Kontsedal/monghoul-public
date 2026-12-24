import { describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import {
  OidcRefreshRefusedError,
  OidcSignInError,
  OidcSignInRequiredError
} from '@sidecar/providers/mongodb/auth/oidc/oidcErrors';
import type { OidcFlow, OidcIdp, OidcTokens } from '@sidecar/providers/mongodb/auth/oidc/oidcFlow';
import {
  type OidcKey,
  OidcSignIns,
  type OidcSignInsDeps,
  type TokenRequest
} from '@sidecar/providers/mongodb/auth/oidc/oidcSignIns';
import type { StoredOidcSignIn } from '@sidecar/providers/mongodb/auth/oidc/oidcStoredSignIns';
import { rejection } from '@tests/helpers/rejection';

/**
 * The MONGODB-OIDC token store over a stored sign-in: a restart refreshes with no browser, for a
 * person and for a background client; another issuer, client or user is not sent the token; a
 * refused refresh removes it and a failed network does not; sign-out removes it; the callers of
 * one key share one read, one refresh and one write; and no token reaches a log line.
 */

const IDP: OidcIdp = { issuer: 'https://idp.example.com/realm', clientId: 'monghoul' };
const KEY: OidcKey = { profileId: 'p1', issuer: IDP.issuer, clientId: 'monghoul', username: null };
const ACCESS = 'SECRET-ACCESS';
const REFRESH = 'SECRET-REFRESH';

/** The stored sign-ins as a map, standing in for `OidcStoredSignIns` (tested on its own). */
function fakeStored() {
  const rows = new Map<string, StoredOidcSignIn>();
  const calls = { read: 0, save: 0, remove: 0 };
  const stored: NonNullable<OidcSignInsDeps['stored']> = {
    async read(profileId) {
      calls.read++;
      await Bun.sleep(1);
      return rows.get(profileId) ?? null;
    },
    async save(profileId, signIn) {
      calls.save++;
      rows.set(profileId, signIn);
    },
    async remove(profileId) {
      calls.remove++;
      rows.delete(profileId);
    },
    async idle() {}
  };
  return { stored, rows, calls };
}

type RefreshOutcome = 'ok' | 'refused' | 'network' | 'rotate';

function fakeFlow(refresh: RefreshOutcome = 'ok') {
  let issued = 0;
  const calls = { signIn: 0, refresh: 0, refreshedWith: [] as string[] };
  const tokens = (refreshToken: string | null): OidcTokens => {
    issued++;
    const receivedAt = Date.now();
    return {
      accessToken: `${ACCESS}-${issued}`,
      expiresAt: receivedAt + 3_600_000,
      receivedAt,
      refreshToken
    };
  };
  const flow: OidcFlow = {
    async signIn(_idp, { browser }) {
      calls.signIn++;
      await Bun.sleep(1);
      browser.open('https://idp.example.com/realm/authorize');
      browser.returned();
      return tokens(`${REFRESH}-${issued + 1}`);
    },
    async refresh(_idp, refreshToken) {
      calls.refresh++;
      calls.refreshedWith.push(refreshToken);
      await Bun.sleep(1);
      if (refresh === 'refused') throw new OidcRefreshRefusedError('refused: invalid_grant');
      if (refresh === 'network') throw new OidcSignInError('failed', 'did not answer');
      return tokens(refresh === 'rotate' ? `${REFRESH}-rotated-${issued + 1}` : refreshToken);
    }
  };
  return { flow, calls };
}

function makeStore(stored: OidcSignInsDeps['stored'], flow: OidcFlow) {
  const events: AtomicEvent[] = [];
  const logs: unknown[] = [];
  const record = (...args: unknown[]) => {
    logs.push(args);
  };
  const store = new OidcSignIns({
    flow,
    broadcast: (event) => events.push(event),
    log: { info: record, warn: record } as never,
    ...(stored ? { stored } : {})
  });
  return { store, events, logs };
}

const request = (interactive: boolean): TokenRequest => ({
  connectionId: 'p1',
  interactive,
  redirectUri: 'http://localhost:27097/redirect'
});

const saved = (refreshToken = `${REFRESH}-stored`): StoredOidcSignIn => ({
  issuer: IDP.issuer,
  clientId: IDP.clientId,
  username: null,
  redirectUri: 'http://localhost:27097/redirect',
  refreshToken
});

describe('the OIDC token store with a stored sign-in', () => {
  it('stores the sign-in, and the next start refreshes with it and opens no browser', async () => {
    const disk = fakeStored();
    const first = makeStore(disk.stored, fakeFlow().flow);
    await first.store.tokenFor(KEY, IDP, request(true));
    expect(disk.rows.get('p1')).toMatchObject({ issuer: IDP.issuer, clientId: 'monghoul' });

    await first.store.dispose();
    const flow = fakeFlow();
    const second = makeStore(disk.stored, flow.flow);
    const tokens = await second.store.tokenFor(KEY, IDP, request(true));

    expect(tokens.accessToken).toStartWith(ACCESS);
    expect(flow.calls).toMatchObject({ signIn: 0, refresh: 1 });
    expect(second.events).toEqual([]);
  });

  it('a background client refreshes with the stored token after a start', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', saved());
    const flow = fakeFlow();
    const { store } = makeStore(disk.stored, flow.flow);

    await store.tokenFor(KEY, IDP, request(false));

    expect(flow.calls.refreshedWith).toEqual([`${REFRESH}-stored`]);
  });

  it('a background client with nothing stored gets the typed error', async () => {
    const { store } = makeStore(fakeStored().stored, fakeFlow().flow);

    expect(await rejection(store.tokenFor(KEY, IDP, request(false)))).toBeInstanceOf(
      OidcSignInRequiredError
    );
  });

  it('a rotated refresh token replaces the stored one', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', saved());
    const { store } = makeStore(disk.stored, fakeFlow('rotate').flow);

    await store.tokenFor(KEY, IDP, request(false));
    await Bun.sleep(5);

    expect(disk.rows.get('p1')?.refreshToken).toStartWith(`${REFRESH}-rotated`);
  });

  it('a stored token for another issuer, client or user is never sent: the person signs in', async () => {
    for (const other of [
      { issuer: 'https://other.example.com' },
      { clientId: 'another-client' },
      { username: 'bob' }
    ]) {
      const disk = fakeStored();
      disk.rows.set('p1', { ...saved(), ...other });
      const flow = fakeFlow();
      const { store } = makeStore(disk.stored, flow.flow);

      await store.tokenFor(KEY, IDP, request(true));

      expect(flow.calls.refresh).toBe(0);
      expect(flow.calls.signIn).toBe(1);
    }
  });

  it('a refused refresh removes the stored token, and the person signs in once with no error', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', saved());
    const flow = fakeFlow('refused');
    const { store, events } = makeStore(disk.stored, flow.flow);

    const tokens = await store.tokenFor(KEY, IDP, request(true));

    expect(tokens.accessToken).toStartWith(ACCESS);
    expect(flow.calls).toMatchObject({ refresh: 1, signIn: 1 });
    expect(events.map((event) => event.type)).toEqual(['oidcSignIn:started', 'oidcSignIn:ended']);
    // The new sign-in's token is stored, not the dead one.
    expect(disk.rows.get('p1')?.refreshToken).not.toBe(`${REFRESH}-stored`);
  });

  it('a refused refresh for a background client removes the token and says to sign in', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', saved());
    const { store } = makeStore(disk.stored, fakeFlow('refused').flow);

    expect(await rejection(store.tokenFor(KEY, IDP, request(false)))).toBeInstanceOf(
      OidcSignInRequiredError
    );
    await Bun.sleep(5);
    expect(disk.rows.has('p1')).toBe(false);
  });

  it('a provider that did not answer keeps the stored token for the next try', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', saved());
    const { store } = makeStore(disk.stored, fakeFlow('network').flow);

    await rejection(store.tokenFor(KEY, IDP, request(false)));

    expect(disk.rows.get('p1')?.refreshToken).toBe(`${REFRESH}-stored`);
  });

  it('sign-out removes the stored sign-in before its promise resolves', async () => {
    const disk = fakeStored();
    const { store } = makeStore(disk.stored, fakeFlow().flow);
    await store.tokenFor(KEY, IDP, request(true));

    await store.signOut('p1');

    expect(disk.rows.has('p1')).toBe(false);
    expect(await rejection(store.tokenFor(KEY, IDP, request(false)))).toBeInstanceOf(
      OidcSignInRequiredError
    );
  });

  it('the callers of one key share one read, one refresh and one write', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', saved());
    const flow = fakeFlow();
    const { store } = makeStore(disk.stored, flow.flow);

    await Promise.all([
      store.tokenFor(KEY, IDP, request(false)),
      store.tokenFor(KEY, IDP, request(true)),
      store.tokenFor(KEY, IDP, request(false))
    ]);

    expect(disk.calls).toMatchObject({ read: 1, save: 1 });
    expect(flow.calls.refresh).toBe(1);
  });

  it("a job after a start takes the stored sign-in's key and refreshes", async () => {
    const disk = fakeStored();
    disk.rows.set('p1', saved());
    const flow = fakeFlow();
    const { store } = makeStore(disk.stored, flow.flow);

    const job = await store.tokenForJob('p1', 60_000);

    expect(job.accessToken).toStartWith(ACCESS);
    expect(flow.calls).toMatchObject({ refresh: 1, signIn: 0 });
  });

  it('a sign-in with no refresh token removes an older stored one', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', { ...saved(), issuer: 'https://old.example.com' });
    const flow = fakeFlow();
    flow.flow.signIn = async (_idp, { browser }) => {
      browser.open('https://idp.example.com/realm/authorize');
      browser.returned();
      return { accessToken: ACCESS, expiresAt: null, receivedAt: Date.now(), refreshToken: null };
    };
    const { store } = makeStore(disk.stored, flow.flow);

    await store.tokenFor(KEY, IDP, request(true));
    await Bun.sleep(5);

    expect(disk.rows.has('p1')).toBe(false);
  });

  it('no token appears in a log line or an error', async () => {
    const disk = fakeStored();
    disk.rows.set('p1', { ...saved(), clientId: 'other' });
    const first = makeStore(disk.stored, fakeFlow('refused').flow);
    await first.store.tokenFor(KEY, IDP, request(true));
    const second = makeStore(disk.stored, fakeFlow('refused').flow);
    const error = await rejection(second.store.tokenFor(KEY, IDP, request(false)));

    const seen = JSON.stringify({
      logs: [...first.logs, ...second.logs],
      error: { ...(error as object), message: error.message }
    });
    expect(first.logs.length).toBeGreaterThan(0);
    expect(seen).not.toContain(ACCESS);
    expect(seen).not.toContain(REFRESH);
  });
});
