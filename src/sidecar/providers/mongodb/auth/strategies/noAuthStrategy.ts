import type { MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../../connections/connectionsModel';
import type { AuthStrategy } from '../authStrategy';

export class NoAuthStrategy implements AuthStrategy {
  getAuthMechanism(): string | undefined {
    return undefined;
  }

  buildOptions(_connection: ConnectionData): MongoClientOptions {
    return {};
  }

  validate(_connection: ConnectionData): void {
    // No validation needed for no auth
  }
}
