import { MongoClient, type MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../connections/connectionsModel';
import { logger } from '../../../platform/logger';
import type { SSHTunnel } from '../../../platform/sshTunnelService';
import { applyStoredPassword } from '../../profile/sessionPasswords';
import { fixedOidcContext, type OidcUse } from '../auth/oidc/oidcCallback';
import type { OidcSignIns } from '../auth/oidc/oidcSignIns';
import { buildMongoClientOptions } from './mongoClientOptions';
import { modifyUriForTunnel, parseUri } from './mongoUri';

/** What a MongoDB client factory provides; implemented by `MongoClientFactory`. */
export interface ClientFactory {
  createClient(
    connection: ConnectionData,
    optionsOverride?: Partial<MongoClientOptions>,
    /** Cancels the SSH handshake and the client build; the returned client is NOT yet connected. */
    signal?: AbortSignal,
    /**
     * What a MONGODB-OIDC client may do. Absent: it never opens a browser, as the monitor, the
     * catalog and the admin clients must not. Test Connection passes an interactive use.
     */
    oidc?: OidcUse
  ): Promise<MongoClient>;
  closeClient(client: MongoClient): Promise<void>;
  resolveUri(
    connection: ConnectionData,
    signal?: AbortSignal
  ): Promise<{ uri: string; close: () => Promise<void> }>;
}

export class MongoClientFactory implements ClientFactory {
  private sshTunnelManager: SSHTunnel;
  /** The runtime's MONGODB-OIDC token store; a test that builds none gets the typed error. */
  private readonly oidcSignIns: OidcSignIns | undefined;
  constructor(sshTunnelManager: SSHTunnel, oidcSignIns?: OidcSignIns) {
    this.sshTunnelManager = sshTunnelManager;
    this.oidcSignIns = oidcSignIns;
  }

  async createClient(
    connection: ConnectionData,
    optionsOverride?: Partial<MongoClientOptions>,
    signal?: AbortSignal,
    oidc?: OidcUse
  ): Promise<MongoClient> {
    // A connection saved with `savePassword: false` stores a URI with a username and no
    // credential, so the password has to come back from the session cache here — before the SSH
    // tunnel rewrite, which only changes the host and port. Throws `PasswordRequiredError` when
    // nothing has supplied one, which is what lets the renderer prompt instead of the user
    // watching an auth failure they cannot act on.
    let uri = applyStoredPassword(connection);
    let tunnelId: string | undefined;

    if (connection.sshConfig?.enabled && connection.sshConfig.host) {
      const { host, port } = parseUri(connection.uri);

      try {
        const tunnel = await this.sshTunnelManager.createTunnel(
          connection.sshConfig,
          host,
          port,
          signal
        );

        tunnelId = tunnel.id;

        // An abort that lands between the tunnel resolving and the listener being detached leaves
        // an established tunnel nobody will ever close — close it here and stop.
        if (signal?.aborted) {
          await tunnel.close().catch(() => {});
          throw signal.reason;
        }

        uri = modifyUriForTunnel(uri, tunnel.localPort);
      } catch (error) {
        if (signal?.aborted) throw error;
        logger.error(
          { connectionId: connection.id, error: (error as Error).message },
          'SSH tunnel creation failed'
        );
        // The cause keeps a host-key refusal's code and keys for the tRPC error.
        throw new Error(`SSH tunnel creation failed: ${(error as Error).message}`, {
          cause: error
        });
      }
    }

    const context = this.oidcSignIns
      ? fixedOidcContext(this.oidcSignIns, connection, oidc, signal)
      : undefined;
    const options = { ...buildMongoClientOptions(connection, context), ...optionsOverride };
    const client = new MongoClient(uri, options);

    // Store tunnel ID in client metadata for cleanup
    if (tunnelId) {
      (client as unknown as { _tunnelId?: string })._tunnelId = tunnelId;
    }

    return client;
  }

  /**
   * The address to dial for `connection`, and the call that releases what opening it cost. A worker
   * thread builds its own `MongoClient` from a URI, so it needs the two apart (`createClient` hides
   * the tunnel id on its client). The tunnel listens in this process, so `127.0.0.1:<localPort>`
   * reaches a worker, where the stored URI would point at the unreachable remote host. With no SSH
   * config this is `applyStoredPassword` and a no-op close.
   */
  async resolveUri(
    connection: ConnectionData,
    signal?: AbortSignal
  ): Promise<{ uri: string; close: () => Promise<void> }> {
    const uri = applyStoredPassword(connection);
    if (!connection.sshConfig?.enabled || !connection.sshConfig.host) {
      return { uri, close: async () => {} };
    }

    const { host, port } = parseUri(connection.uri);
    const tunnel = await this.sshTunnelManager.createTunnel(
      connection.sshConfig,
      host,
      port,
      signal
    );

    if (signal?.aborted) {
      await tunnel.close().catch(() => {});
      throw signal.reason;
    }

    return {
      uri: modifyUriForTunnel(uri, tunnel.localPort),
      close: () => this.sshTunnelManager.closeTunnel(tunnel.id)
    };
  }

  /**
   * Close a client and its associated SSH tunnel (if any).
   * Use this instead of raw client.close() when the client was created via createClient().
   */
  async closeClient(client: MongoClient): Promise<void> {
    const tunnelId = (client as unknown as { _tunnelId?: string })._tunnelId;
    await client.close();
    if (tunnelId) {
      await this.sshTunnelManager.closeTunnel(tunnelId);
    }
  }
}
