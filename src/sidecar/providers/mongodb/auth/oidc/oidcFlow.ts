/**
 * The OpenID Connect flow of a MONGODB-OIDC sign-in, on `openid-client`: discovery on the issuer
 * the server named, the authorization code with PKCE (S256), `state` and nonce, the code exchange,
 * and the refresh grant.
 *
 * `openid-client` checks that the discovered issuer equals the one asked for, the `state`, the
 * PKCE verifier, the nonce and the ID token. This file adds the transport rule (`oidcIssuerProblem`):
 * `https`, or `http` on this computer only. It never logs, and no error it throws holds a token.
 */
import * as oidc from 'openid-client';
import { OidcRefreshRefusedError, OidcSignInError, providerText } from './oidcErrors';
import { authorizationUrlProblem, oidcIssuerProblem } from './oidcIssuer';
import { waitForRedirect } from './oidcLoopback';

/** The identity provider the server named (the driver's `idpInfo`). */
export interface OidcIdp {
  issuer: string;
  clientId: string;
  requestScopes?: string[];
}

/** A token set as the store keeps it. */
export interface OidcTokens {
  accessToken: string;
  /** Milliseconds since the epoch, or null when the provider gave no lifetime. */
  expiresAt: number | null;
  /** When the tokens arrived, for the margin of a short-lived token. */
  receivedAt: number;
  refreshToken: string | null;
}

/** What the flow tells its caller about the browser step. */
interface BrowserStep {
  /** The listener is up: the person must open `authorizationUrl`. */
  open(authorizationUrl: string): void;
  /** The redirect arrived: the person is done in the browser. */
  returned(): void;
}

export interface OidcFlow {
  signIn(
    idp: OidcIdp,
    options: { redirectUri: string; username?: string; signal: AbortSignal; browser: BrowserStep }
  ): Promise<OidcTokens>;
  refresh(idp: OidcIdp, refreshToken: string, signal: AbortSignal): Promise<OidcTokens>;
}

/** Discovery, with every request of the configuration under `signal`. */
async function discover(idp: OidcIdp, signal: AbortSignal): Promise<oidc.Configuration> {
  const problem = oidcIssuerProblem(idp.issuer);
  if (problem !== null) throw new OidcSignInError('failed', problem);
  const issuer = new URL(idp.issuer);
  const underSignal: oidc.CustomFetch = (url, init) =>
    fetch(url, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal
    } as RequestInit);
  try {
    return await oidc.discovery(issuer, idp.clientId, undefined, oidc.None(), {
      [oidc.customFetch]: underSignal,
      // An http issuer passed `oidcIssuerProblem` only on this computer.
      execute: issuer.protocol === 'http:' ? [oidc.allowInsecureRequests] : []
    });
  } catch (error) {
    signal.throwIfAborted();
    throw new OidcSignInError(
      'failed',
      `The identity provider ${idp.issuer} did not answer as an OpenID provider: ${reasonOf(error)}`
    );
  }
}

/** `openid`, `offline_access` when the provider lists it, and the server's own scopes. */
function scopesOf(config: oidc.Configuration, idp: OidcIdp): string {
  const supported = config.serverMetadata().scopes_supported ?? [];
  const scopes = new Set(['openid']);
  if (supported.includes('offline_access')) scopes.add('offline_access');
  for (const scope of idp.requestScopes ?? []) scopes.add(scope);
  return [...scopes].join(' ');
}

function tokensOf(response: oidc.TokenEndpointResponse, keepRefresh: string | null): OidcTokens {
  const receivedAt = Date.now();
  const expiresIn = response.expires_in;
  return {
    accessToken: response.access_token,
    expiresAt: typeof expiresIn === 'number' ? receivedAt + expiresIn * 1000 : null,
    receivedAt,
    refreshToken: response.refresh_token ?? keepRefresh
  };
}

/** The message of a library error, with the provider's description when it sent one. */
function reasonOf(error: unknown): string {
  const described = (error as { error_description?: unknown })?.error_description;
  const text =
    typeof described === 'string' && described
      ? described
      : error instanceof Error
        ? error.message
        : String(error);
  return providerText(text);
}

export function createOidcFlow(): OidcFlow {
  return {
    async signIn(idp, { redirectUri, username, signal, browser }) {
      const config = await discover(idp, signal);
      const verifier = oidc.randomPKCECodeVerifier();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const wait = waitForRedirect({ redirectUri, state, signal });
      try {
        const url = oidc.buildAuthorizationUrl(config, {
          redirect_uri: redirectUri,
          scope: scopesOf(config, idp),
          code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
          code_challenge_method: 'S256',
          state,
          nonce,
          ...(username ? { login_hint: username } : {})
        });
        // The address goes to the system's opener: it must be a web page (`authorizationUrlProblem`).
        const unsafe = authorizationUrlProblem(url.href);
        if (unsafe !== null) throw new OidcSignInError('failed', unsafe);
        browser.open(url.href);
        const params = await wait.result;
        browser.returned();
        // The address the provider redirected to, with its query: the exchange names it again.
        const current = new URL(redirectUri);
        current.search = params.toString();
        try {
          const response = await oidc.authorizationCodeGrant(config, current, {
            pkceCodeVerifier: verifier,
            expectedState: state,
            expectedNonce: nonce
          });
          return tokensOf(response, null);
        } catch (error) {
          signal.throwIfAborted();
          throw new OidcSignInError(
            'failed',
            `The identity provider's answer to the sign-in failed a check: ${reasonOf(error)}`
          );
        }
      } finally {
        wait.close();
      }
    },

    async refresh(idp, refreshToken, signal) {
      const config = await discover(idp, signal);
      try {
        return tokensOf(await oidc.refreshTokenGrant(config, refreshToken), refreshToken);
      } catch (error) {
        signal.throwIfAborted();
        const text = `The identity provider refused to refresh the sign-in: ${reasonOf(error)}`;
        // An OAuth error answer (400 `invalid_grant`, 401 `invalid_client`): the token is dead.
        if (
          error instanceof oidc.ResponseBodyError &&
          (error.status === 400 || error.status === 401)
        ) {
          throw new OidcRefreshRefusedError(text);
        }
        throw new OidcSignInError('failed', text);
      }
    }
  };
}
