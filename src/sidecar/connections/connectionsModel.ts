import type {
  CollectionSchema,
  CollectionSizeStats,
  ConnectionData,
  DbSizeStats,
  SchemaField,
  SSHConfig
} from '../../shared/connectionTypes';
import type { ConnectionsRepository } from './connectionsRepository';

// Connection domain types live in shared/ (connectionTypes.ts) so the renderer and the
// sidecar share one definition; re-exported here for the server call sites that import them
// from this model.
export type {
  CollectionSchema,
  CollectionSizeStats,
  ConnectionData,
  DbSizeStats,
  SchemaField,
  SSHConfig
};

/** The databases a new profile ignores when its creator says nothing about the filter. */
export const SYSTEM_DATABASES = ['admin', 'config', 'local'];

export const DEFAULT_TIMEOUT_MS = 30000; // 30 seconds default

/**
 * A connection's stored Atlas Admin API credentials, in one of two kinds. MAIN-PROCESS ONLY:
 * this is deliberately NOT a field on ConnectionData, so it can never leak to the renderer through
 * a profile read. Read only through AtlasCredentialStore and the repository's own accessors.
 *
 * Discriminated on `authType`. The two arms share `projectId` and `clusterName`; what differs is
 * the credential pair and, for a service account, the fact that the secret EXPIRES.
 */
type AtlasApiKeyConfig = {
  authType: 'api-key';
  /** Public key (username-equivalent; stored in clear). */
  publicKey: string;
  /** Private key (password-equivalent; encrypted at rest). */
  privateKey: string;
  /** Atlas Project ID (groupId). */
  projectId: string;
  /** Resolved cluster name for this connection, if known. */
  clusterName?: string;
};

type AtlasServiceAccountConfig = {
  authType: 'service-account';
  /** Client ID (username-equivalent; stored in clear). */
  clientId: string;
  /** Client secret (password-equivalent; encrypted at rest). */
  clientSecret: string;
  /** Atlas Project ID (groupId). */
  projectId: string;
  /** Resolved cluster name for this connection, if known. */
  clusterName?: string;
  /**
   * ISO date the SECRET expires, when Atlas told us -- best-effort, and absent for a project the
   * account cannot list service accounts in. This is the operational difference from an API key:
   * a key pair works until revoked, a service account stops on a date, so the app warns when the
   * date is close rather than letting user management simply start failing one morning.
   */
  secretExpiresAt?: string;
};

export type AtlasApiConfig = AtlasApiKeyConfig | AtlasServiceAccountConfig;
/**
 * What the connections model may call on the row codec: its reads and the Atlas credentials, and
 * no profile write. The codec's `add`, `update`, `updateDisplay`, `setHostKey`, `checkDelete` and
 * `delete` are reachable only through the profile owner (`ProviderProfilesRepository`).
 */
export type ConnectionRows = Pick<
  ConnectionsRepository,
  | 'getConfigById'
  | 'getAtlasConfig'
  | 'setAtlasConfig'
  | 'clearAtlasConfig'
  | 'list'
  | 'count'
  | 'allIds'
>;

export class ConnectionsModel {
  private repository: ConnectionRows;
  /** The catalog cache and the schema store are MongoCatalogModel's. */
  constructor(repository: ConnectionRows) {
    this.repository = repository;
  }

  /**
   * Get connection config only (no database tree). Use for operations
   * that just need the connection settings (MongoClient creation, etc.)
   */
  async getConnectionConfigById(id: string): Promise<ConnectionData | undefined> {
    return this.repository.getConfigById(id);
  }

  async getAtlasConfig(id: string): Promise<AtlasApiConfig | undefined> {
    return this.repository.getAtlasConfig(id);
  }

  async setAtlasConfig(id: string, config: AtlasApiConfig): Promise<void> {
    await this.repository.setAtlasConfig(id, config);
  }

  async clearAtlasConfig(id: string): Promise<void> {
    await this.repository.clearAtlasConfig(id);
  }

  async list(): Promise<{ id: string; name: string; color?: string; sortOrder: number }[]> {
    return this.repository.list();
  }

  /** Every saved connection, of any provider. */
  async count(): Promise<number> {
    return this.repository.count();
  }

  async allIds(): Promise<string[]> {
    return this.repository.allIds();
  }
}
