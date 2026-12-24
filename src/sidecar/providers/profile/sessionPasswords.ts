/**
 * Passwords typed at connect time for `savePassword: false` connections, held for the process's
 * life. Both client paths, `ConnectionPool` and `MongoClientFactory`, read them through
 * `applyStoredPassword`; `withSessionPassword` feeds the driver options.
 */

import type { ConnectionData } from '../../connections/connectionsModel';
import { logger } from '../../platform/logger';
import {
  injectUriOptionSecrets,
  injectUriPassword,
  stripUriUserInfo,
  uriUsesAwsMechanism,
  uriUsesOidcHumanFlow
} from '../mongodb/auth/uriCredentials';

/** An OIDC profile, or a URI that asks for the OIDC browser sign-in: neither has a password. */
const usesOidc = (connection: Pick<ConnectionData, 'authMethod' | 'uri'>) =>
  connection.authMethod === 'oidc' || uriUsesOidcHumanFlow(connection.uri);

/** A code, not prose, so the renderer can match it to show the prompt. */
export const PASSWORD_REQUIRED = 'PASSWORD_REQUIRED';

const sessionPasswords = new Map<string, string>();

/** No password was supplied, or the server refused it (`refused` holds its first line). */
export class PasswordRequiredError extends Error {
  readonly connectionId: string;
  readonly refused: string | undefined;

  constructor(connectionId: string, refused?: string) {
    super(
      refused === undefined
        ? 'This connection does not store its password. Enter it to connect.'
        : `The server refused the password: ${refused}`
    );
    this.name = 'PasswordRequiredError';
    this.connectionId = connectionId;
    this.refused = refused;
  }
}

export function setSessionPassword(connectionId: string, password: string): void {
  sessionPasswords.set(connectionId, password);
  logger.debug({ connectionId }, 'Session password held for connection');
}

export function clearSessionPassword(connectionId: string): void {
  sessionPasswords.delete(connectionId);
}

/**
 * Forgets every held password, between test cases. No production code calls it: a password goes
 * with its own profile's delete, disconnect or edit (`clearSessionPassword`).
 */
export function __clearSessionPasswordsForTests(): void {
  sessionPasswords.clear();
}

export function hasSessionPassword(connectionId: string): boolean {
  return sessionPasswords.has(connectionId);
}

/** The password held for this connection, if any. A read: a saved test uses it. */
export function getSessionPassword(connectionId: string): string | undefined {
  return sessionPasswords.get(connectionId);
}

/** The URI names a user with no credential: `mongodb://user@host`. */
export function uriNeedsPassword(uri: string): boolean {
  const schemeEnd = uri.indexOf('://');
  if (schemeEnd === -1) return false;
  const rest = uri.slice(schemeEnd + 3);
  const at = rest.indexOf('@');
  if (at === -1) return false;
  // Only the authority section counts: a '@' after the first '/' is in the database or the options.
  const firstSlash = rest.indexOf('/');
  if (firstSlash !== -1 && firstSlash < at) return false;
  const userInfo = rest.slice(0, at);
  return userInfo.length > 0 && !userInfo.includes(':');
}

/**
 * The credential was rejected, so ask again; a network failure keeps the answer. Matches code 18,
 * Atlas's 8000, or the text, since either can be lost on the way.
 */
export function isAuthenticationFailure(err: unknown): boolean {
  const e = err as { message?: unknown; code?: unknown; codeName?: unknown } | undefined;
  const message = typeof e?.message === 'string' ? e.message : '';
  const code = typeof e?.code === 'number' ? e.code : undefined;
  const codeName = typeof e?.codeName === 'string' ? e.codeName : '';

  if (code === 18 || codeName === 'AuthenticationFailed') return true;
  return /authentication failed/i.test(message);
}

/** Throws `PasswordRequiredError` when a password is needed and none was given. */
export function applySessionPassword(connectionId: string, uri: string): string {
  if (!uriNeedsPassword(uri)) return uri;

  const password = sessionPasswords.get(connectionId);
  if (password === undefined) throw new PasswordRequiredError(connectionId);

  return injectUriPassword(uri, password);
}

/**
 * Put back the password the stored URI lacks: the row's first, then the session's, and the option
 * passwords. Every client path uses it; workers have no prompt.
 */
export function applyStoredPassword(connection: ConnectionData): string {
  // The option-borne passwords go back FIRST, and outside every branch below. They are not the
  // userinfo credential and `uriNeedsPassword` cannot see them, so putting them back inside that
  // test would have skipped them for every connection that names no user.
  const uri = injectUriOptionSecrets(connection.uri, connection);

  /*
   * MONGODB-AWS: the driver refuses a username in the URI, so the credential comes out and reaches
   * it through `AWS_CREDENTIAL_PROVIDER`. A key with no secret asks for one: without the credential
   * the driver would sign in with the AWS identity of this computer.
   */
  if (uriUsesAwsMechanism(uri)) {
    if (needsPassword({ ...connection, uri })) throw new PasswordRequiredError(connection.id);
    return stripUriUserInfo(uri);
  }
  // MONGODB-OIDC has no password: its user is a hint, and the token comes from the sign-in.
  if (usesOidc(connection)) return uri;

  if (!uriNeedsPassword(uri)) return uri;
  if (connection.password) return injectUriPassword(uri, connection.password);
  return applySessionPassword(connection.id, uri);
}

/** No client can open until someone gives a password: row, session or neither. */
export function needsPassword(connection: ConnectionData): boolean {
  if (usesOidc(connection) || !uriNeedsPassword(connection.uri)) return false;
  if (connection.password) return false;
  return !hasSessionPassword(connection.id);
}

/**
 * Fill the password into driver options too: `auth` replaces the URI's credential, and an empty one
 * would be sent. See `.wiki/pitfalls/two-paths-open-a-mongo-client.md`.
 */
export function withSessionPassword(connection: ConnectionData): ConnectionData {
  if (connection.password) return connection;
  const password = sessionPasswords.get(connection.id);
  return password === undefined ? connection : { ...connection, password };
}
