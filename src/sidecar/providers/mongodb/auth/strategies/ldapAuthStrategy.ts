import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';

export class LDAPAuthStrategy implements AuthStrategy {
  getAuthMechanism(): string {
    return 'PLAIN';
  }

  buildOptions(connection: ConnectionData): MongoClientOptions {
    const options: MongoClientOptions = {
      authMechanism: 'PLAIN',
      authSource: '$external'
    };

    // LDAP username (can be in format user@example.com)
    const ldapUsername = connection.ldapUsername || connection.username;
    // Only when there is a password to send. `auth` REPLACES the URI's credential rather than
    // adding to it — `MongoCredentials.merge` keeps `options.password` even when it is `''` — so
    // emitting an empty one here silently overrides a password the URI carried, and the server
    // answers `AuthenticationFailed` for a connection whose credential was right all along.
    if (ldapUsername && connection.password) {
      options.auth = {
        username: ldapUsername,
        password: connection.password
      };
    }

    return options;
  }

  validate(connection: ConnectionData): void {
    const ldapUsername = connection.ldapUsername || connection.username;
    if (!ldapUsername) {
      throw new Error('LDAP username is required for LDAP authentication');
    }
    if (!connection.password) {
      throw new Error('Password is required for LDAP authentication');
    }
  }
}
