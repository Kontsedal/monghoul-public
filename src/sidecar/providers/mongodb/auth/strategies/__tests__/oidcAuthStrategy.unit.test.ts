import { describe, expect, it } from 'bun:test';
import { OIDC_DEFAULT_REDIRECT_URI, OIDC_NO_PASSWORD_TEXT } from '@shared/oidcSignIn';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { createAuthStrategy } from '@sidecar/providers/mongodb/auth/createAuthStrategy';
import {
  fixedOidcContext,
  type OidcClientContext,
  oidcHumanCallback,
  trustedHosts
} from '@sidecar/providers/mongodb/auth/oidc/oidcCallback';
import {
  type OidcSignInError,
  OidcSignInRequiredError
} from '@sidecar/providers/mongodb/auth/oidc/oidcErrors';
import type { OidcTokens } from '@sidecar/providers/mongodb/auth/oidc/oidcFlow';
import type { TokenRequest } from '@sidecar/providers/mongodb/auth/oidc/oidcSignIns';
import { OidcAuthStrategy } from '@sidecar/providers/mongodb/auth/strategies/oidcAuthStrategy';
import { buildMongoClientOptions } from '@sidecar/providers/mongodb/client/mongoClientOptions';
import { applyStoredPassword, needsPassword } from '@sidecar/providers/profile/sessionPasswords';
import { rejection } from '@tests/helpers/rejection';
import { MongoClient, type OIDCCallbackParams } from 'mongodb';

/** The MONGODB-OIDC strategy: its driver options, its rules and the callback it gives a client. */

function makeConnection(overrides: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'p1',
    name: 'OIDC',
    uri: 'mongodb://db.example.com:27017',
    authMethod: 'oidc',
    ...overrides
  } as ConnectionData;
}

const IDP = { issuer: 'https://idp.example.com', clientId: 'monghoul', requestScopes: ['x'] };

function params(overrides: Partial<OIDCCallbackParams> = {}): OIDCCallbackParams {
  return {
    idpInfo: IDP,
    timeoutContext: new AbortController().signal,
    version: 1,
    ...overrides
  } as OIDCCallbackParams;
}

/** A store that records each request and answers a numbered token. */
function fakeStore() {
  const requests: { key: unknown; request: TokenRequest }[] = [];
  let n = 0;
  return {
    requests,
    signIns: {
      async tokenFor(key: unknown, _idp: unknown, request: TokenRequest): Promise<OidcTokens> {
        requests.push({ key, request });
        n++;
        return {
          accessToken: `token-${n}`,
          expiresAt: Date.now() + 600_000,
          receivedAt: Date.now(),
          refreshToken: null
        };
      }
    } as OidcClientContext['signIns']
  };
}

describe('OidcAuthStrategy options', () => {
  it('names the mechanism, $external and the callback, and the driver accepts them', () => {
    const options = new OidcAuthStrategy().buildOptions(makeConnection());

    expect(options.authMechanism).toBe('MONGODB-OIDC');
    expect(options.authSource).toBe('$external');
    expect(options.auth).toBeUndefined();
    expect(typeof options.authMechanismProperties?.OIDC_HUMAN_CALLBACK).toBe('function');
    expect(options.authMechanismProperties?.ALLOWED_HOSTS).toBeUndefined();
    // `new MongoClient` runs the driver's own checks of the credential, with no network.
    expect(
      () => new MongoClient('mongodb://db.example.com:27017/?authSource=admin', options)
    ).not.toThrow();
  });

  it('passes the username hint with no password', () => {
    const options = new OidcAuthStrategy().buildOptions(makeConnection({ username: 'alice' }));

    expect(options.auth).toEqual({ username: 'alice', password: '' });
    expect(() => new MongoClient('mongodb://db.example.com', options)).not.toThrow();
  });

  it('trusts exactly the connection hosts when the user trusts the server', () => {
    const options = new OidcAuthStrategy().buildOptions(
      makeConnection({
        uri: 'mongodb://a.corp:27017,b.corp:27018/?replicaSet=rs',
        oidcTrustServer: true
      })
    );

    expect(options.authMechanismProperties?.ALLOWED_HOSTS).toEqual(['a.corp', 'b.corp']);
    expect(() => new MongoClient('mongodb://a.corp,b.corp', options)).not.toThrow();
  });

  it('createAuthStrategy picks it for the oidc method', () => {
    expect(createAuthStrategy(makeConnection()).getAuthMechanism()).toBe('MONGODB-OIDC');
  });
});

describe('the trusted hosts', () => {
  it('drop the user, the ports and the IPv6 brackets', () => {
    expect(trustedHosts({ uri: 'mongodb://alice@[fe80::1]:27017,Host.Corp/db?x=1' })).toEqual([
      'fe80::1',
      'host.corp'
    ]);
  });

  it("add the SRV address's parent domain, and the tunnel's local end", () => {
    expect(trustedHosts({ uri: 'mongodb+srv://cluster0.corp.example.com/?tls=true' })).toEqual([
      'cluster0.corp.example.com',
      '*.corp.example.com'
    ]);
    expect(
      trustedHosts({
        uri: 'mongodb://db.internal:27017',
        sshConfig: { enabled: true } as ConnectionData['sshConfig']
      })
    ).toEqual(['db.internal', '127.0.0.1']);
  });
});

describe('OidcAuthStrategy validation', () => {
  const strategy = new OidcAuthStrategy();

  it('takes no settings at all: the default Redirect URI and no hint', () => {
    expect(() => strategy.validate(makeConnection())).not.toThrow();
  });

  it('refuses a password with a sentence that says OIDC takes none', () => {
    expect(() => strategy.validate(makeConnection({ password: 'x' }))).toThrow(
      OIDC_NO_PASSWORD_TEXT
    );
  });

  it('refuses a Redirect URI that is not a loopback http address', () => {
    expect(() =>
      strategy.validate(makeConnection({ oidcRedirectUri: 'http://example.com:27097/redirect' }))
    ).toThrow('loopback http address');
    expect(() =>
      strategy.validate(makeConnection({ oidcRedirectUri: 'http://127.0.0.1:27100/cb' }))
    ).not.toThrow();
  });
});

describe('the OIDC callback', () => {
  it('asks the store with the key, the Redirect URI and what the context allows', async () => {
    const store = fakeStore();
    const callback = oidcHumanCallback(
      makeConnection({ username: 'alice' }),
      fixedOidcContext(
        store.signIns,
        { id: 'p1' },
        { interactive: true, operationId: 'op1' },
        undefined
      )
    );

    const answer = await callback(params());

    expect(answer.accessToken).toBe('token-1');
    expect(answer.expiresInSeconds).toBeGreaterThan(590);
    expect(store.requests[0]?.key).toEqual({
      profileId: 'p1',
      issuer: IDP.issuer,
      clientId: 'monghoul',
      username: 'alice'
    });
    expect(store.requests[0]?.request).toMatchObject({
      interactive: true,
      operationId: 'op1',
      redirectUri: OIDC_DEFAULT_REDIRECT_URI,
      username: 'alice'
    });
    expect(store.requests[0]?.request.refused).toBeUndefined();
  });

  it('a later call names the token the server refused, so the store never answers it again', async () => {
    const store = fakeStore();
    const callback = oidcHumanCallback(
      makeConnection(),
      fixedOidcContext(store.signIns, { id: 'p1' }, undefined, undefined)
    );

    await callback(params());
    await callback(params({ refreshToken: 'ignored' }));

    expect(store.requests[1]?.request.refused).toBe('token-1');
    expect(store.requests[1]?.request.interactive).toBe(false);
  });

  it('with no context it answers that a sign-in is needed', async () => {
    const error = await rejection(oidcHumanCallback(makeConnection(), undefined)(params()));

    expect(error).toBeInstanceOf(OidcSignInRequiredError);
  });

  it('a provider with no client ID allows no browser sign-in, and the sentence says so', async () => {
    const store = fakeStore();
    const callback = oidcHumanCallback(
      makeConnection(),
      fixedOidcContext(store.signIns, { id: 'p1' }, { interactive: true }, undefined)
    );

    const error = await rejection<OidcSignInError>(
      callback(params({ idpInfo: { issuer: IDP.issuer } as never }))
    );

    expect(error.message).toContain('allows no sign-in through the browser');
    expect(store.requests).toEqual([]);
  });

  it("the driver's own limit reaches the store as a timed-out sign-in", async () => {
    let seen: AbortSignal | undefined;
    const signIns = {
      tokenFor: (_key: unknown, _idp: unknown, request: TokenRequest) => {
        seen = request.signal;
        return new Promise<OidcTokens>(() => {});
      }
    } as OidcClientContext['signIns'];
    const driver = new AbortController();
    void oidcHumanCallback(
      makeConnection(),
      fixedOidcContext(signIns, { id: 'p1' }, { interactive: true }, undefined)
    )(params({ timeoutContext: driver.signal }));

    driver.abort();

    expect((seen?.reason as OidcSignInError | undefined)?.outcome).toBe('timed-out');
  });
});

describe('a URI that names MONGODB-OIDC', () => {
  it('in URI mode gets the callback, though the method is none', () => {
    const options = buildMongoClientOptions(
      makeConnection({
        authMethod: 'none',
        uri: 'mongodb://db.example.com/?authMechanism=MONGODB-OIDC'
      })
    );

    expect(typeof options.authMechanismProperties?.OIDC_HUMAN_CALLBACK).toBe('function');
  });

  it('with a machine ENVIRONMENT is left to the driver', () => {
    const options = buildMongoClientOptions(
      makeConnection({
        authMethod: 'none',
        uri: 'mongodb://db.example.com/?authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:azure,TOKEN_RESOURCE:x'
      })
    );

    expect(options.authMechanismProperties?.OIDC_HUMAN_CALLBACK).toBeUndefined();
  });

  it('keeps its user and asks for no password', () => {
    const uriMode = makeConnection({
      authMethod: 'none',
      uri: 'mongodb://alice@db.example.com/?authMechanism=MONGODB-OIDC'
    });
    const form = makeConnection({ uri: 'mongodb://alice@db.example.com/' });

    expect(applyStoredPassword(uriMode)).toBe(uriMode.uri);
    expect(applyStoredPassword(form)).toBe(form.uri);
    expect(needsPassword(uriMode)).toBe(false);
    expect(needsPassword(form)).toBe(false);
  });
});
