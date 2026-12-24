import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';

export class ScramAuthStrategy implements AuthStrategy {
  private mechanism: 'SCRAM-SHA-1' | 'SCRAM-SHA-256';
  constructor(mechanism: 'SCRAM-SHA-1' | 'SCRAM-SHA-256' = 'SCRAM-SHA-256') {
    this.mechanism = mechanism;
  }

  getAuthMechanism(): string {
    return this.mechanism;
  }

  buildOptions(connection: ConnectionData): MongoClientOptions {
    const options: MongoClientOptions = {
      authMechanism: this.mechanism
    };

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
      throw new Error('Username is required for SCRAM authentication');
    }
    if (!connection.password) {
      throw new Error('Password is required for SCRAM authentication');
    }
  }
}
