import type { KerberosCanonicalization } from '@shared/connectionTypes';
import { GSSAPICanonicalizationValue, type MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';

/**
 * The three choices, in the driver's own values.
 *
 * `forwardAndReverse` rather than `on`: they take the same branch in the driver and one of them
 * says what it does. `off` is `false`, which the driver reads the same way as `'none'`.
 */
const CANONICALIZATION: Record<KerberosCanonicalization, GSSAPICanonicalizationValue> = {
  off: GSSAPICanonicalizationValue.off,
  forward: GSSAPICanonicalizationValue.forward,
  forwardAndReverse: GSSAPICanonicalizationValue.forwardAndReverse
};

export class KerberosAuthStrategy implements AuthStrategy {
  getAuthMechanism(): string {
    return 'GSSAPI';
  }

  buildOptions(connection: ConnectionData): MongoClientOptions {
    const options: MongoClientOptions = {
      authMechanism: 'GSSAPI',
      authSource: '$external'
    };

    // Kerberos service principal name (default: mongodb)
    const serviceName = connection.kerberosServiceName || 'mongodb';
    // Typed as the driver's own shape rather than `Record<string, string>`, so the string `'true'`
    // cannot get into CANONICALIZE_HOST_NAME, a `GSSAPICanonicalizationValue`
    // (`true | false | 'none' | 'forward' | 'forwardAndReverse'`). The driver's own check falls
    // through an unrecognised value into the `forward` arm, so the string would quietly buy
    // CNAME-only canonicalization instead of forward-and-reverse.
    const authMechanismProperties: NonNullable<MongoClientOptions['authMechanismProperties']> = {
      SERVICE_NAME: serviceName
    };

    /*
     * Host canonicalization has its own setting. With no setting, a credential-cache path turns it
     * on: an older connection carries no setting and may carry a path, and dropping it to the
     * driver default (`none`) would be a silent connection failure in the one auth mode this repo
     * has no way to test.
     *
     * The path itself never reaches the driver or the environment. `authMechanismProperties`
     * accepts only SERVICE_NAME, SERVICE_REALM, SERVICE_HOST and CANONICALIZE_HOST_NAME, and the
     * `kerberos` module reads the cache from the process-global `KRB5CCNAME`.
     */
    const canonicalize = connection.kerberosCanonicalizeHostName;
    if (canonicalize) {
      authMechanismProperties.CANONICALIZE_HOST_NAME = CANONICALIZATION[canonicalize];
    } else if (connection.kerberosCredentialCache) {
      authMechanismProperties.CANONICALIZE_HOST_NAME = GSSAPICanonicalizationValue.on;
    }

    options.authMechanismProperties = authMechanismProperties;

    // Kerberos uses the system's tickets, so the password is optional: the driver gets an empty
    // string when there is none.
    if (connection.username) {
      options.auth = {
        username: connection.username,
        password: connection.password || ''
      };
    }

    return options;
  }

  validate(connection: ConnectionData): void {
    if (!connection.username) {
      throw new Error('Username (Kerberos principal) is required for Kerberos authentication');
    }
    // Note: Kerberos authentication requires system-level configuration
    // The actual authentication happens through the system's Kerberos ticket cache
  }
}
