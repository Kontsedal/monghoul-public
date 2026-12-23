import type { ConnectionData } from '../../../connections/connectionsModel';
import type { AuthStrategy } from './authStrategy';
import type { OidcClientContext } from './oidc/oidcCallback';
import { AWSIAMAuthStrategy } from './strategies/awsiamAuthStrategy';
import { KerberosAuthStrategy } from './strategies/kerberosAuthStrategy';
import { LDAPAuthStrategy } from './strategies/ldapAuthStrategy';
import { NoAuthStrategy } from './strategies/noAuthStrategy';
import { OidcAuthStrategy } from './strategies/oidcAuthStrategy';
import { ScramAuthStrategy } from './strategies/scramAuthStrategy';
import { UsernamePasswordAuthStrategy } from './strategies/usernamePasswordAuthStrategy';
import { X509AuthStrategy } from './strategies/x509AuthStrategy';

/**
 * Pick the authentication strategy for a connection's configured auth method. `oidc` is what an
 * OIDC client may do (`oidcCallback.ts`); with none, its callback answers that a sign-in is needed.
 */
export function createAuthStrategy(
  connection: ConnectionData,
  oidc?: OidcClientContext
): AuthStrategy {
  const authMethod = connection.authMethod || 'none';

  switch (authMethod) {
    case 'none':
      return new NoAuthStrategy();
    case 'scram-sha-1':
      return new ScramAuthStrategy('SCRAM-SHA-1');
    case 'scram-sha-256':
      return new ScramAuthStrategy('SCRAM-SHA-256');
    case 'username-password':
      // Let the MongoDB driver auto-negotiate the auth mechanism
      return new UsernamePasswordAuthStrategy();
    case 'x509':
      return new X509AuthStrategy();
    case 'ldap':
      return new LDAPAuthStrategy();
    case 'kerberos':
      return new KerberosAuthStrategy();
    case 'aws-iam':
      return new AWSIAMAuthStrategy();
    case 'oidc':
      return new OidcAuthStrategy(oidc);
    default:
      throw new Error(`Unsupported authentication method: ${authMethod}`);
  }
}
