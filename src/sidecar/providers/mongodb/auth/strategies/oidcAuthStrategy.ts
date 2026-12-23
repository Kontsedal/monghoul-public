import { OIDC_NO_PASSWORD_TEXT, oidcRedirectUriProblem } from '@shared/oidcSignIn';
import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';
import { type OidcClientContext, oidcMechanismProperties } from '../oidc/oidcCallback';

/**
 * MONGODB-OIDC with the browser sign-in (Workforce Identity Federation).
 *
 * The driver asks `OIDC_HUMAN_CALLBACK` for a token, and the callback asks the runtime's store,
 * which shares one sign-in between every client of the profile. The context says what a client
 * may do: open a browser or not, and under which operation.
 *
 * - `authSource` is `$external`: the driver refuses any other source for this mechanism, and the
 *   form's URI can still carry `admin` from another method.
 * - The username, when given, is a hint: the server uses it to pick the identity provider, and
 *   the provider gets it as `login_hint`. There is never a password.
 * - `ALLOWED_HOSTS` goes in only when the user trusts the server (`oidcTrustServer`), and then
 *   with exactly the connection's hosts. Without it the driver keeps its own list, which covers
 *   Atlas and this computer. The driver refuses the property inside a URI, so it is code only.
 */
export class OidcAuthStrategy implements AuthStrategy {
  private readonly context: OidcClientContext | undefined;

  constructor(context?: OidcClientContext) {
    this.context = context;
  }

  getAuthMechanism(): string {
    return 'MONGODB-OIDC';
  }

  buildOptions(connection: ConnectionData): MongoClientOptions {
    return {
      authMechanism: 'MONGODB-OIDC',
      authSource: '$external',
      // The driver wants both keys in `auth`; an empty password is no password for OIDC.
      ...(connection.username ? { auth: { username: connection.username, password: '' } } : {}),
      authMechanismProperties: oidcMechanismProperties(connection, this.context)
    };
  }

  validate(connection: ConnectionData): void {
    if (connection.password) throw new Error(OIDC_NO_PASSWORD_TEXT);
    const problem = connection.oidcRedirectUri
      ? oidcRedirectUriProblem(connection.oidcRedirectUri)
      : null;
    if (problem !== null) throw new Error(problem);
  }
}
