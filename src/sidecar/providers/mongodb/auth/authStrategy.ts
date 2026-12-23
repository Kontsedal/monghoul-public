import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../connections/connectionsModel';

/** Contract every authentication method implements (see `auth/strategies/`). */
export interface AuthStrategy {
  /** The auth mechanism name, or undefined when no auth is used. */
  getAuthMechanism(): string | undefined;

  /** Build the MongoDB client options that apply this auth method. */
  buildOptions(connection: ConnectionData): MongoClientOptions;

  /** Throw if the connection's auth configuration is invalid. */
  validate(connection: ConnectionData): void;
}
