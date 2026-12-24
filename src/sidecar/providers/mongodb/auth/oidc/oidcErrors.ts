/**
 * The errors of the MONGODB-OIDC sign-in. Each message is a sentence a person can act on, and no
 * message holds a token: the tokens never leave the store (`oidcSignIns.ts`).
 */
import {
  OIDC_SIGN_IN_REQUIRED,
  OIDC_SIGN_IN_REQUIRED_TEXT,
  type OidcSignInOutcome
} from '@shared/oidcSignIn';

/**
 * A connect needs a sign-in and may not open a browser: the monitor, the catalog and admin clients,
 * an export, an MCP call, a reconnect no person started. The renderer compares the message with
 * `OIDC_SIGN_IN_REQUIRED_TEXT` and offers "Sign in again".
 */
export class OidcSignInRequiredError extends Error {
  readonly code = OIDC_SIGN_IN_REQUIRED;

  constructor() {
    super(OIDC_SIGN_IN_REQUIRED_TEXT);
    this.name = 'OidcSignInRequiredError';
  }
}

/** A sign-in that ended without tokens: cancelled, timed out, or failed with a reason. */
export class OidcSignInError extends Error {
  readonly outcome: Exclude<OidcSignInOutcome, 'done'>;

  constructor(outcome: Exclude<OidcSignInOutcome, 'done'>, message: string) {
    super(message);
    this.name = 'OidcSignInError';
    this.outcome = outcome;
  }
}

/**
 * The provider answered the refresh grant with an error: the refresh token is dead (revoked,
 * expired, or issued to another client). A network failure is not this error, so a stored token
 * survives a provider that did not answer.
 */
export class OidcRefreshRefusedError extends OidcSignInError {
  constructor(message: string) {
    super('failed', message);
    this.name = 'OidcRefreshRefusedError';
  }
}

export const SIGN_IN_CANCELLED_TEXT = 'The sign-in was cancelled. Connect again to sign in.';

export const SIGN_IN_TIMED_OUT_TEXT =
  'The sign-in took longer than 5 minutes and was stopped. Connect again to sign in.';

export const APP_CLOSING_TEXT = 'The sign-in was stopped because the app is closing.';

/** The port of the Redirect URI is taken by another program. */
export function portInUseText(port: number): string {
  return `Port ${port} of the Redirect URI is in use by another program, such as another sign-in or MongoDB Compass. Close the other program, or change the Redirect URI.`;
}

/** Text from a provider, cut to a length a dialog can show and with no control characters. */
export function providerText(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to remove them.
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return clean.length > 300 ? `${clean.slice(0, 297)}...` : clean;
}
