import type { AtlasApiConfig, ConnectionsModel } from '../../../connections/connectionsModel';
import { forgetAtlasTokens } from './atlasApiClient';

/** The service account a stored config names, whose tokens the cache holds. */
function clientIdOf(config: AtlasApiConfig | undefined): string | undefined {
  return config?.authType === 'service-account' ? config.clientId : undefined;
}

/**
 * The single main-process choke point for reading and writing a connection's Atlas
 * Admin API credentials. Secrets are decrypted only inside `get()` and
 * never cross the tRPC boundary.
 *
 * As the one writer, it forgets the cached tokens of a service account whose credentials it
 * replaces or clears.
 */
export class AtlasCredentialStore {
  private readonly connections: ConnectionsModel;
  constructor(connections: ConnectionsModel) {
    this.connections = connections;
  }

  get(connectionId: string): Promise<AtlasApiConfig | undefined> {
    return this.connections.getAtlasConfig(connectionId);
  }

  async set(connectionId: string, config: AtlasApiConfig): Promise<void> {
    const before = clientIdOf(await this.connections.getAtlasConfig(connectionId));
    await this.connections.setAtlasConfig(connectionId, config);
    if (before) forgetAtlasTokens(before);
    const after = clientIdOf(config);
    if (after) forgetAtlasTokens(after);
  }

  async clear(connectionId: string): Promise<void> {
    const before = clientIdOf(await this.connections.getAtlasConfig(connectionId));
    await this.connections.clearAtlasConfig(connectionId);
    if (before) forgetAtlasTokens(before);
  }
}
