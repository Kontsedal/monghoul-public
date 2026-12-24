import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';

/** Forces no SCRAM mechanism: the driver negotiates one with the server. */
export class UsernamePasswordAuthStrategy implements AuthStrategy {
  getAuthMechanism(): string | undefined {
    return undefined;
  }

  buildOptions(connection: ConnectionData): MongoClientOptions {
    const options: MongoClientOptions = {};

    // Only when there is a password to send. `auth` REPLACES the URI's credential rather than
    // adding to it — `MongoCredentials.merge` keeps `options.password` even when it is `''` — so
    // emitting an empty one here silently overrides a password the URI carried, and the server
    // answers `AuthenticationFailed` for a connection whose credential was right all along.
    if (connection.username && connection.password) {
      options.auth = {
        username: connection.username,
        password: connection.password
      };
    }

    if (connection.authSource) {
      options.authSource = connection.authSource;
    }

    return options;
  }

  validate(connection: ConnectionData): void {
    if (!connection.username) {
      throw new Error('Username is required for Username/Password authentication');
    }
  }
}
