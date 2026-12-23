/**
 * The shared contract of the MONGODB-OIDC sign-in: the constants, the two events, and the rule for
 * the Redirect URI. The sidecar runs the sign-in (`sidecar/providers/mongodb/auth/oidc/`); the renderer opens
 * the authorization URL in the browser and shows the wait.
 *
 * No token is ever in this file's types. A token stays in the sidecar: the access token in memory,
 * and the refresh token of a profile with "Stay signed in" in the store, encrypted.
 */

/** The label of the auth method, in the dialog and in every list of methods. */
export const OIDC_AUTH_LABEL = 'OIDC';

/** The redirect address when a profile names none: the one MongoDB's own tools use. */
export const OIDC_DEFAULT_REDIRECT_URI = 'http://localhost:27097/redirect';

/** The progress text of the operation that waits for the person in the browser. */
export const OIDC_WAITING_TEXT = 'Waiting for sign-in in your browser…';

/** A sign-in ends after this time at most. It is the driver's own limit for the callback. */
export const OIDC_SIGN_IN_TIMEOUT_MS = 300_000;

/** The `code` of the error a connect gets when it needs a sign-in and may not open a browser. */
export const OIDC_SIGN_IN_REQUIRED = 'OIDC_SIGN_IN_REQUIRED';

/**
 * The message of that error. It is the same text on every path (a query, the monitor, an export),
 * so the renderer can compare a failure's message with it and offer "Sign in again".
 */
export const OIDC_SIGN_IN_REQUIRED_TEXT =
  'You are not signed in to this connection, or the sign-in expired. Connect to sign in again in your browser.';

export type OidcSignInOutcome = 'done' | 'cancelled' | 'failed' | 'timed-out';

/** The payload of `oidcSignIn:started`: the renderer opens `authorizationUrl` in the browser. */
export interface OidcSignInStarted {
  /** The ID that `connectionTree.cancelOidcSignIn` takes. */
  signInId: string;
  connectionId: string;
  /** The operation that waits for the sign-in (a connect, a test, a query), or null. */
  operationId: string | null;
  authorizationUrl: string;
  /** The identity provider's host, for display: "Sign in at login.example.com". */
  providerHost: string;
}

/** The payload of `oidcSignIn:ended`. `message` says what happened, for every outcome but `done`. */
export interface OidcSignInEnded {
  signInId: string;
  connectionId: string;
  operationId: string | null;
  outcome: OidcSignInOutcome;
  message: string | null;
}

/** The loopback host names a desktop app can listen on for the redirect. */
const LOOPBACK_REDIRECT_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const REDIRECT_URI_RULE =
  'The Redirect URI must be a loopback http address with a port from 1024 to 65535, such as http://localhost:27097/redirect.';

/**
 * Why `value` cannot be a Redirect URI, or null when it can. The app listens on the address
 * itself, so it must be `http` on `localhost`, `127.0.0.1` or `[::1]`, with an explicit port from
 * 1024 to 65535, and no user, query or fragment.
 */
export function oidcRedirectUriProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return REDIRECT_URI_RULE;
  }
  if (url.protocol !== 'http:' || !LOOPBACK_REDIRECT_HOSTS.has(url.hostname)) {
    return REDIRECT_URI_RULE;
  }
  const port = Number(url.port);
  if (url.port === '' || port < 1024 || port > 65535) return REDIRECT_URI_RULE;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return REDIRECT_URI_RULE;
  }
  // `new URL` drops an empty query or fragment mark; the raw text must not carry one either.
  if (value.includes('?') || value.includes('#')) return REDIRECT_URI_RULE;
  return null;
}

/** The sentence for a password on an OIDC profile. */
export const OIDC_NO_PASSWORD_TEXT =
  'OIDC takes no password: you sign in through your browser. Clear the password.';
