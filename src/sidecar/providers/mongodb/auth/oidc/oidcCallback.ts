/**
 * The driver's side of a MONGODB-OIDC sign-in: the `OIDC_HUMAN_CALLBACK` a client gets, and the
 * hosts the user trusts with the token.
 *
 * The callback asks the store (`oidcSignIns.ts`) and never signs in by itself, so every client of
 * a profile shares one sign-in. What a client may do comes from its `OidcClientContext`: the pool
 * asks the attempt scope, the client factory takes it from its caller (Test Connection is
 * interactive; the monitor, the catalog and the admin clients are not).
 */
import type { ConnectionData } from '@shared/connectionTypes';
import { OIDC_DEFAULT_REDIRECT_URI } from '@shared/oidcSignIn';
import { authorityEnd, splitUri } from '@shared/providers/mongodb/mongoUriEndpoint';
import type { MongoClientOptions, OIDCCallbackFunction } from 'mongodb';
import { OidcSignInError, OidcSignInRequiredError, SIGN_IN_TIMED_OUT_TEXT } from './oidcErrors';
import type { OidcSignIns } from './oidcSignIns';

/** What one client's callback may do, read at each call. */
export interface OidcClientContext {
  signIns: Pick<OidcSignIns, 'tokenFor'>;
  /** Whose sign-in the tokens are: the saved profile's ID, or a test's own. */
  profileId: string;
  /** May this call open a browser? */
  interactive(): boolean;
  /** The operation that waits for the token, for the waiting text; null for none. */
  operationId(): string | null;
  /** The caller's cancel: the connect attempt's or the test's. */
  signal?: AbortSignal;
  /** Pauses a deadline while the person is in the browser (Test Connection). */
  onBrowserWait?: (waiting: boolean) => void;
}

/** How a caller of the client factory says what its clients may do. */
export interface OidcUse {
  interactive: boolean;
  operationId?: string;
  /** The profile ID the tokens belong to, when it is not the connection's own ID. */
  profileId?: string;
  onBrowserWait?: (waiting: boolean) => void;
}

/** The context of a client the factory builds: fixed for the client's life. */
export function fixedOidcContext(
  signIns: Pick<OidcSignIns, 'tokenFor'>,
  connection: Pick<ConnectionData, 'id'>,
  use: OidcUse | undefined,
  signal: AbortSignal | undefined
): OidcClientContext {
  return {
    signIns,
    profileId: use?.profileId ?? connection.id,
    interactive: () => use?.interactive === true,
    operationId: () => use?.operationId ?? null,
    ...(signal ? { signal } : {}),
    ...(use?.onBrowserWait ? { onBrowserWait: use.onBrowserWait } : {})
  };
}

/** The caller's signal and the driver's own limit, as one signal whose reason says which ended. */
function callSignal(driver: AbortSignal | undefined, caller: AbortSignal | undefined) {
  const controller = new AbortController();
  const fromDriver = () =>
    controller.abort(new OidcSignInError('timed-out', SIGN_IN_TIMED_OUT_TEXT));
  const fromCaller = () => controller.abort(caller?.reason);
  if (driver?.aborted) fromDriver();
  else driver?.addEventListener('abort', fromDriver, { once: true });
  if (caller?.aborted) fromCaller();
  else caller?.addEventListener('abort', fromCaller, { once: true });
  const release = () => {
    driver?.removeEventListener('abort', fromDriver);
    caller?.removeEventListener('abort', fromCaller);
  };
  return { signal: controller.signal, release };
}

/**
 * The callback of one client. With no context (a unit test, a path that built none) it answers
 * that a sign-in is needed, and never signs in.
 */
export function oidcHumanCallback(
  connection: Pick<ConnectionData, 'username' | 'oidcRedirectUri'>,
  context: OidcClientContext | undefined
): OIDCCallbackFunction {
  /** The token this client got last: a later call means the server refused or expired it. */
  let held: string | undefined;
  return async (params) => {
    if (!context) throw new OidcSignInRequiredError();
    const idp = params.idpInfo;
    if (!idp?.issuer) {
      throw new OidcSignInError(
        'failed',
        'The server named no identity provider for MONGODB-OIDC.'
      );
    }
    if (!idp.clientId) {
      throw new OidcSignInError(
        'failed',
        `The identity provider ${idp.issuer} that the server names allows no sign-in through the browser: the server gives no client ID for it.`
      );
    }
    const username = params.username || connection.username || undefined;
    const { signal, release } = callSignal(params.timeoutContext, context.signal);
    try {
      const tokens = await context.signIns.tokenFor(
        {
          profileId: context.profileId,
          issuer: idp.issuer,
          clientId: idp.clientId,
          username: username ?? null
        },
        {
          issuer: idp.issuer,
          clientId: idp.clientId,
          ...(idp.requestScopes ? { requestScopes: idp.requestScopes } : {})
        },
        {
          connectionId: context.profileId,
          interactive: context.interactive(),
          redirectUri: connection.oidcRedirectUri || OIDC_DEFAULT_REDIRECT_URI,
          ...(username ? { username } : {}),
          signal,
          operationId: context.operationId(),
          ...(held ? { refused: held } : {}),
          ...(context.onBrowserWait ? { onBrowserWait: context.onBrowserWait } : {})
        }
      );
      held = tokens.accessToken;
      const seconds =
        tokens.expiresAt === null
          ? undefined
          : Math.max(0, Math.floor((tokens.expiresAt - Date.now()) / 1000));
      return {
        accessToken: tokens.accessToken,
        ...(seconds === undefined ? {} : { expiresInSeconds: seconds })
      };
    } finally {
      release();
    }
  };
}

/** The host names of a URI's authority, with no port and no IPv6 brackets. */
function uriHosts(uri: string): string[] {
  const parts = splitUri(uri);
  if (!parts) return [];
  const tail = parts.tail.startsWith('@') ? parts.tail.slice(1) : parts.tail;
  return tail
    .slice(0, authorityEnd(tail))
    .split(',')
    .map((host) => {
      const bracketed = /^\[([^\]]+)\]/.exec(host);
      return (bracketed ? (bracketed[1] as string) : host.replace(/:\d*$/, '')).toLowerCase();
    })
    .filter((host) => host !== '');
}

/**
 * `ALLOWED_HOSTS` for a server the user trusts: exactly the connection's own hosts. The driver
 * checks the hosts it dials, so an SSH tunnel adds its local end, `127.0.0.1`. An SRV address is
 * the one case that needs a pattern: the driver checks the hosts the SRV record names, and the SRV
 * rules hold those to the address's own parent domain, so the list is the address and that domain.
 */
export function trustedHosts(connection: Pick<ConnectionData, 'uri' | 'sshConfig'>): string[] {
  const hosts = uriHosts(connection.uri);
  if (connection.uri.startsWith('mongodb+srv://')) {
    const [host] = hosts;
    const labels = host?.split('.') ?? [];
    if (host && labels.length >= 3) hosts.push(`*.${labels.slice(1).join('.')}`);
  }
  if (connection.sshConfig?.enabled) hosts.push('127.0.0.1');
  return [...new Set(hosts)];
}

/** The mechanism properties of an OIDC client: the callback, and the trusted hosts when given. */
export function oidcMechanismProperties(
  connection: Pick<
    ConnectionData,
    'uri' | 'sshConfig' | 'username' | 'oidcRedirectUri' | 'oidcTrustServer'
  >,
  context: OidcClientContext | undefined
): NonNullable<MongoClientOptions['authMechanismProperties']> {
  return {
    OIDC_HUMAN_CALLBACK: oidcHumanCallback(connection, context),
    ...(connection.oidcTrustServer ? { ALLOWED_HOSTS: trustedHosts(connection) } : {})
  };
}
