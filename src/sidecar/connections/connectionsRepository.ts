import type { OfferedHostKey } from '@shared/connectionTypes';
import type {
  FavoritesChoice,
  MongoSecretField,
  ProfileSummary,
  SecretPresence
} from '@shared/providers/mongodb/mongoProfileInput';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { secretAAD } from '../platform/secrets/fieldEncryption';
import type { SecretsProvider } from '../platform/secrets/secrets';
import type { DrizzleDB, DrizzleTransaction } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import {
  forgetStoredSignInIn,
  storedSignInMayStay
} from '../providers/mongodb/auth/oidc/oidcStoredSignIns';
import { sameEndpoint } from '../providers/mongodb/auth/uriCredentials';
import {
  assertWritableSecrets,
  preserveSshPassword,
  preserveUnchangedSecrets,
  sameSshRoute,
  splitUriCredential
} from '../providers/profile/secretRules';
import {
  mongodbOnlyRefusal,
  type ProviderRegistry,
  providerRegistry
} from '../providers/providerRegistry';
import {
  ProfileConflictError,
  ProfileNotFoundError,
  ProviderUnavailableError
} from '../providers/providerUnavailable';
import {
  encryptAuthFields,
  encryptSshPassword,
  packAuthConfig,
  packFilterConfig,
  toConnectionData
} from './connectionSerialization';
import type { AtlasApiConfig, ConnectionData } from './connectionsModel';
import { checkProfileDelete, deleteProfileRows, type ProfileDeleteResult } from './profileDelete';
import { nextHostKey, withHostKey, writeHostKey } from './profileHostKey';
import {
  keepUnchangedEnvelopes,
  keepUnchangedSshEnvelope,
  type ProfileWrite,
  sameStoredValue
} from './profileWrite';

/**
 * A three-state override as a column value. `'default'` and `undefined` both mean none and become
 * `null`: Drizzle omits an `undefined`, which would keep the old override.
 */
function overrideOrNull(value: string | number | undefined): string | null {
  if (value === undefined || value === 'default') return null;
  return String(value);
}

/**
 * MongoDB connection profiles in SQLite, with auth, filter, SSH, SSL and protection fields as JSON
 * blobs. Secrets are AES-256-GCM encrypted at rest; the stored URI never holds a password. It
 * decodes MongoDB rows only: another provider's row is left out of reads and refused by `update`,
 * but `count`, `allIds` and `nameExists` count it.
 */
export class ConnectionsRepository {
  private db: DrizzleDB;
  private getSecrets: SecretsProvider;
  private registry: ProviderRegistry;
  constructor(
    db: DrizzleDB,
    getSecrets: SecretsProvider,
    registry: ProviderRegistry = providerRegistry
  ) {
    this.db = db;
    this.getSecrets = getSecrets;
    this.registry = registry;
  }

  /** The providers this reader decodes: MongoDB, when the registry registers it. */
  private decodable(): string[] {
    return this.registry.has(MONGODB_PROVIDER_ID) ? [MONGODB_PROVIDER_ID] : [];
  }

  /** Throws for a row this reader must not decode; never decodes it. */
  private assertRegistered(row: { id: string; providerId: string }): void {
    if (!this.decodable().includes(row.providerId)) {
      throw mongodbOnlyRefusal(this.registry, row.id, row.providerId);
    }
  }

  /** Throws for another provider's row, or a MongoDB row with no URI. */
  private assertDecodable(row: { id: string; providerId: string; uri: string | null }): void {
    this.assertRegistered(row);
    if (row.uri === null) throw new ProviderUnavailableError(row.id, row.providerId, 'no-uri');
  }

  /** The rows this reader decodes: its providers' rows that have a URI. */
  private registered() {
    return and(
      inArray(schema.connections.providerId, this.decodable()),
      isNotNull(schema.connections.uri)
    );
  }

  /** For a by-id read or write that decodes nothing. A missing row passes. */
  private async assertRegisteredById(id: string): Promise<void> {
    const row = await this.db
      .select({ id: schema.connections.id, providerId: schema.connections.providerId })
      .from(schema.connections)
      .where(eq(schema.connections.id, id))
      .get();
    if (row) this.assertRegistered(row);
  }

  /** Every registered profile decoded, with no database tree. The catalog reads answer the tree. */
  async getAll(): Promise<ConnectionData[]> {
    const connections = await this.db.query.connections.findMany({
      where: this.registered(),
      orderBy: [asc(schema.connections.sortOrder), asc(schema.connections.createdAt)]
    });

    return Promise.all(connections.map((c) => this.toConnectionData(c)));
  }

  /** One profile decoded, or undefined for no row. Throws for a row this reader must not decode. */
  async getConfigById(id: string): Promise<ConnectionData | undefined> {
    const connection = await this.db.query.connections.findFirst({
      where: eq(schema.connections.id, id)
    });

    if (!connection) return undefined;
    this.assertDecodable(connection);

    return await this.toConnectionData(connection);
  }

  /** Whether any row has this name, of any provider: the name check (`connections.name` is UNIQUE). */
  async nameExists(name: string): Promise<boolean> {
    const row = await this.db
      .select({ id: schema.connections.id })
      .from(schema.connections)
      .where(eq(schema.connections.name, name))
      .get();
    return row !== undefined;
  }

  /** Every row, of any provider: the first-profile telemetry counts them all. */
  async count(): Promise<number> {
    const row = await this.db.select({ n: sql<number>`COUNT(*)` }).from(schema.connections).get();
    return row?.n ?? 0;
  }

  /** Every row's id, of any provider: the sidebar sync deletes nodes of ids it does not get. */
  async allIds(): Promise<string[]> {
    const rows = await this.db
      .select({ id: schema.connections.id })
      .from(schema.connections)
      .orderBy(asc(schema.connections.sortOrder), asc(schema.connections.createdAt))
      .all();
    return rows.map((row) => row.id);
  }

  /** The provider a row names, decoding nothing; undefined for no row. */
  async providerOf(id: string): Promise<string | undefined> {
    return this.db
      .select({ providerId: schema.connections.providerId })
      .from(schema.connections)
      .where(eq(schema.connections.id, id))
      .get()?.providerId;
  }

  /**
   * Every row as a safe summary, decoding nothing, in sidebar order. Unknown providers are
   * `unsupported`.
   */
  async summaries(): Promise<ProfileSummary[]> {
    const rows = this.db
      .select({
        id: schema.connections.id,
        providerId: schema.connections.providerId,
        name: schema.connections.name,
        color: schema.connections.color,
        sortOrder: schema.connections.sortOrder,
        configRevision: schema.connections.configRevision,
        uri: schema.connections.uri
      })
      .from(schema.connections)
      .orderBy(asc(schema.connections.sortOrder), asc(schema.connections.createdAt))
      .all();
    const decodable = this.decodable();
    return rows.map(({ uri, ...row }) => ({
      ...row,
      availability: decodable.includes(row.providerId) && uri !== null ? 'available' : 'unsupported'
    }));
  }

  async list(): Promise<{ id: string; name: string; color?: string; sortOrder: number }[]> {
    const rows = await this.db
      .select({
        id: schema.connections.id,
        name: schema.connections.name,
        color: schema.connections.color,
        sortOrder: schema.connections.sortOrder
      })
      .from(schema.connections)
      .where(this.registered())
      .orderBy(asc(schema.connections.sortOrder), asc(schema.connections.createdAt))
      .all();

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color ?? undefined,
      sortOrder: r.sortOrder
    }));
  }

  /** `afterInsert` runs in the insert's transaction, for the sidebar node. */
  async add(
    data: Omit<ConnectionData, 'id'> & { id?: string },
    options: {
      trustedHostKey?: OfferedHostKey;
      afterInsert?: (tx: DrizzleTransaction, id: string) => void;
    } = {}
  ): Promise<ConnectionData> {
    const id = data.id || crypto.randomUUID();
    const now = new Date();
    const secrets = await this.getSecrets();
    const { uri, password, optionSecrets } = splitUriCredential(data);
    // A new row, so every non-empty no-prompt secret is new. Option secrets came out of the URI.
    assertWritableSecrets({ ...data, ...optionSecrets }, null, null, secrets, id);

    const authConfig = packAuthConfig({ ...data, ...optionSecrets, password });
    if (authConfig) encryptAuthFields(authConfig, secrets, id);

    this.db.transaction((tx) => {
      const maxResult = tx
        .select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
        .from(schema.connections)
        .get();
      const nextOrder = (maxResult?.max ?? -1) + 1;
      tx.insert(schema.connections)
        .values({
          id,
          name: data.name,
          uri,
          color: data.color ?? null,
          timeout: data.timeout,
          connectionMode: data.connectionMode,
          host: data.host,
          port: data.port,
          defaultDatabase: data.defaultDatabase,
          connectionType: data.connectionType,
          replicaSetName: data.replicaSetName,
          readPreference: data.readPreference,
          resultCap: data.resultCap,
          autoExplain: data.autoExplain === false ? 0 : null,
          // On by default: only an explicit off is stored, as `autoExplain`.
          autoRunOnOpen: data.autoRunOnOpen === false ? 0 : null,
          // Off by default: only an explicit on is stored.
          stageEdits: data.stageEdits === true ? 1 : null,
          // `undefined` means no override and must clear the column, as 'default' does.
          autoSchemaAnalysis: overrideOrNull(data.autoSchemaAnalysis),
          storeResultDocs: overrideOrNull(data.storeResultDocs),
          schemaSampleSize: overrideOrNull(data.schemaSampleSize),
          authConfig,
          // Only a key the user trusted for this SSH server is stored.
          sshConfig: withHostKey(
            encryptSshPassword(data.sshConfig, secrets, id),
            nextHostKey(data.sshConfig, null, options.trustedHostKey)
          ),
          sslConfig: data.sslConfig,
          filterConfig: packFilterConfig(data),
          writeProtection: data.writeProtection,
          sortOrder: nextOrder,
          createdAt: now,
          updatedAt: now
        })
        .run();
      options.afterInsert?.(tx, id);
    });

    return this.getConfigById(id) as Promise<ConnectionData>;
  }

  /**
   * Write a profile's configuration and return what changed, against the row read once. An
   * unchanged secret keeps its envelope, so an identical save writes nothing. `bumpsRevision`
   * decides
   * the revision raise; a stale `expectedRevision` throws `ProfileConflictError`.
   */
  async update(
    data: ConnectionData,
    options: {
      expectedRevision?: number;
      bumpsRevision?: (changedColumns: readonly string[]) => boolean;
      /** A host key the user trusted in the editor session of this save. */
      trustedHostKey?: OfferedHostKey;
      /** Runs in the write's transaction after a change, for the catalog's mark. */
      afterWrite?: (tx: DrizzleTransaction, write: ProfileWrite) => void;
      /** Kept secrets keep their envelope unless a removal rule applies. */
      keepSecrets?: readonly MongoSecretField[];
      /** The secrets the save removes with the `clear` intent, in every state (rule 0). */
      clearSecrets?: readonly MongoSecretField[];
    } = {}
  ): Promise<ProfileWrite> {
    const kept = options.keepSecrets ?? [];
    const cleared = options.clearSecrets ?? [];
    const secrets = await this.getSecrets();
    const { uri, password, optionSecrets } = splitUriCredential(data);

    // One synchronous transaction, so the rules and the revision check see the row being replaced.
    return this.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(schema.connections)
        .where(eq(schema.connections.id, data.id))
        .get();
      // Never rewrite another provider's row as MongoDB. `provider_id` is never in the `set` below.
      if (existing) this.assertDecodable(existing);
      if (!existing) throw new ProfileNotFoundError(data.id);
      if (
        options.expectedRevision !== undefined &&
        options.expectedRevision !== existing.configRevision
      ) {
        throw new ProfileConflictError(data.id, options.expectedRevision, existing.configRevision);
      }

      const existingAuth = existing?.authConfig as Record<string, unknown> | null;
      const existingSsh = existing?.sshConfig as Record<string, unknown> | null;
      assertWritableSecrets(
        { ...data, ...optionSecrets },
        existingAuth,
        existingSsh,
        secrets,
        data.id
      );

      let authConfig = packAuthConfig({ ...data, ...optionSecrets, password });
      // The plain values this save carries, before sealing, for the envelope comparison below.
      const plainAuth = authConfig ? { ...authConfig } : null;
      if (authConfig) encryptAuthFields(authConfig, secrets, data.id);
      const sameServer =
        sameEndpoint(String(existing?.uri ?? uri), uri) &&
        sameSshRoute(data.sshConfig, existingSsh);
      authConfig = preserveUnchangedSecrets(
        authConfig,
        existingAuth,
        secrets,
        data.id,
        data.savePassword === false,
        data.connectionMode === 'form',
        data.authMethod,
        sameServer,
        uri,
        kept,
        cleared
      );

      const sshConfig = preserveSshPassword(
        encryptSshPassword(data.sshConfig, secrets, data.id),
        existingSsh,
        secrets,
        data.id,
        // Turning SSH off, or moving it to a private key, removes the password deliberately. The
        // carry-forward must not put it back, in any state.
        data.sshConfig?.enabled === true && data.sshConfig?.authMethod === 'password',
        kept.includes('sshPassword'),
        cleared.includes('sshPassword')
      );

      authConfig = keepUnchangedEnvelopes(authConfig, existingAuth, plainAuth, secrets, data.id);
      const keptSsh = keepUnchangedSshEnvelope(
        sshConfig ?? null,
        existingSsh,
        data.sshConfig?.password,
        secrets,
        data.id
      );

      const values = {
        name: data.name,
        uri,
        color: data.color ?? null,
        timeout: data.timeout,
        connectionMode: data.connectionMode,
        host: data.host ?? null,
        port: data.port ?? null,
        defaultDatabase: data.defaultDatabase ?? null,
        connectionType: data.connectionType,
        replicaSetName: data.replicaSetName ?? null,
        readPreference: data.readPreference ?? null,
        resultCap: data.resultCap ?? null,
        autoExplain: data.autoExplain === false ? 0 : null,
        // On by default: only an explicit off is stored, as `autoExplain`.
        autoRunOnOpen: data.autoRunOnOpen === false ? 0 : null,
        stageEdits: data.stageEdits === true ? 1 : null,
        /** `overrideOrNull`: an absent field means no override and must clear. */
        autoSchemaAnalysis: overrideOrNull(data.autoSchemaAnalysis),
        storeResultDocs: overrideOrNull(data.storeResultDocs),
        schemaSampleSize: overrideOrNull(data.schemaSampleSize),
        authConfig,
        // The stored host key stays while the SSH server stays (`profileHostKey.ts`).
        sshConfig: withHostKey(
          keptSsh,
          nextHostKey(data.sshConfig, existingSsh, options.trustedHostKey)
        ),
        sslConfig: data.sslConfig ?? null,
        // The child rules stay unless the save carries them (`packFilterConfig`).
        filterConfig: packFilterConfig(data, existing.filterConfig),
        writeProtection: data.writeProtection ?? null
      };
      const stored = existing as Record<string, unknown>;
      const changedColumns = Object.keys(values).filter(
        (column) => !sameStoredValue((values as Record<string, unknown>)[column], stored[column])
      );
      if (changedColumns.length === 0) {
        return { changedColumns, revision: existing.configRevision, bumped: false };
      }
      const bumped = options.bumpsRevision?.(changedColumns) ?? false;
      tx.update(schema.connections)
        .set({
          ...values,
          ...(bumped ? { configRevision: sql`${schema.connections.configRevision} + 1` } : {}),
          updatedAt: new Date()
        })
        .where(eq(schema.connections.id, data.id))
        .run();
      // The stored OIDC sign-in goes in this transaction when the save repoints the profile, turns
      // "Stay signed in" off or leaves OIDC (`storedSignInMayStay`). A rename keeps it.
      const before = { uri: String(existing.uri ?? uri), auth: existingAuth };
      const signIn = { before, after: { uri, auth: authConfig }, sameServer };
      if (!storedSignInMayStay(signIn)) forgetStoredSignInIn(tx, data.id);
      const write = {
        changedColumns,
        revision: existing.configRevision + (bumped ? 1 : 0),
        bumped
      };
      options.afterWrite?.(tx, write);
      return write;
    });
  }

  /**
   * One read, so configuration, revision and secret presence describe the same row. The decoded
   * configuration holds secrets: the caller answers only their presence.
   */
  async profileForView(id: string): Promise<
    | {
        availability: 'available';
        data: ConnectionData;
        presence: Record<MongoSecretField, Exclude<SecretPresence, 'session'>>;
      }
    | {
        availability: 'unsupported';
        identity: Pick<ProfileSummary, 'id' | 'providerId' | 'name' | 'color' | 'configRevision'>;
      }
    | undefined
  > {
    const row = await this.db.query.connections.findFirst({
      where: eq(schema.connections.id, id)
    });
    if (!row) return undefined;
    if (!this.decodable().includes(row.providerId) || row.uri === null) {
      const { providerId, name, color, configRevision } = row;
      return {
        availability: 'unsupported',
        identity: { id, providerId, name, color, configRevision }
      };
    }
    const secrets = await this.getSecrets();
    const auth = (row.authConfig ?? {}) as Record<string, unknown>;
    const ssh = (row.sshConfig ?? {}) as Record<string, unknown>;
    const presenceOf = (stored: unknown, column: string, field: string) => {
      if (typeof stored !== 'string' || stored === '') return 'none' as const;
      return secrets.isUnreadable(stored, secretAAD('connections', column, field, id))
        ? ('unreadable' as const)
        : ('stored' as const);
    };
    const presence = {
      password: presenceOf(auth['password'], 'auth_config', 'password'),
      sshPassword: presenceOf(ssh['password'], 'ssh_config', 'password'),
      x509CertificatePassphrase: presenceOf(
        auth['x509CertificatePassphrase'],
        'auth_config',
        'x509CertificatePassphrase'
      ),
      awsSecretAccessKey: presenceOf(
        auth['awsSecretAccessKey'],
        'auth_config',
        'awsSecretAccessKey'
      ),
      awsSessionToken: presenceOf(auth['awsSessionToken'], 'auth_config', 'awsSessionToken')
    };
    // After the presence: the decoder decrypts the auth blob in place.
    const data = toConnectionData(row, secrets);
    return { availability: 'available', data, presence };
  }

  /**
   * Name and color only, with no revision change. False for no row; the caller checked the name.
   */
  async updateDisplay(
    id: string,
    display: { name?: string; color?: string | null }
  ): Promise<boolean> {
    await this.assertRegisteredById(id);
    const set: { name?: string; color?: string | null; updatedAt: Date } = {
      updatedAt: new Date()
    };
    if (display.name !== undefined) set.name = display.name;
    if (display.color !== undefined) set.color = display.color;
    const written = this.db
      .update(schema.connections)
      .set(set)
      .where(eq(schema.connections.id, id))
      .returning({ id: schema.connections.id })
      .all();
    return written.length > 0;
  }

  // The Atlas Admin API credentials live in `atlas_config`, which `toConnectionData()` never reads,
  // so they stay out of the renderer. The private key is encrypted.

  async getAtlasConfig(id: string): Promise<AtlasApiConfig | undefined> {
    const row = await this.db
      .select({
        id: schema.connections.id,
        providerId: schema.connections.providerId,
        atlasConfig: schema.connections.atlasConfig
      })
      .from(schema.connections)
      .where(eq(schema.connections.id, id))
      .get();
    if (row) this.assertRegistered(row);
    const raw = row?.atlasConfig as Record<string, unknown> | null | undefined;
    if (!raw || typeof raw !== 'object') return undefined;
    const secrets = await this.getSecrets();
    const atlasAAD = (field: string) => secretAAD('connections', 'atlas_config', field, id);
    const shared = {
      projectId: String(raw['projectId'] ?? ''),
      ...(raw['clusterName'] != null ? { clusterName: String(raw['clusterName']) } : {})
    };

    // A row written before service accounts existed has no `authType` at all -- default to the
    // key pair rather than to the discriminator's first arm by luck.
    if (raw['authType'] === 'service-account') {
      return {
        authType: 'service-account',
        clientId: String(raw['clientId'] ?? ''),
        clientSecret:
          typeof raw['clientSecret'] === 'string'
            ? (secrets.tryDecrypt(raw['clientSecret'], atlasAAD('clientSecret')) ?? '')
            : '',
        ...shared,
        ...(raw['secretExpiresAt'] != null
          ? { secretExpiresAt: String(raw['secretExpiresAt']) }
          : {})
      };
    }

    return {
      authType: 'api-key',
      publicKey: String(raw['publicKey'] ?? ''),
      privateKey:
        typeof raw['privateKey'] === 'string'
          ? (secrets.tryDecrypt(raw['privateKey'], atlasAAD('privateKey')) ?? '')
          : '',
      ...shared
    };
  }

  async setAtlasConfig(id: string, config: AtlasApiConfig): Promise<void> {
    await this.assertRegisteredById(id);
    const secrets = await this.getSecrets();
    const atlasAAD = (field: string) => secretAAD('connections', 'atlas_config', field, id);

    /**
     * Refuse rather than store an empty secret: the whole column is replaced, and an Atlas key has
     * no
     * prompt to recover it.
     */
    const hasSecret = Boolean(
      config.authType === 'service-account' ? config.clientSecret : config.privateKey
    );
    if (hasSecret && !secrets.canWriteSecrets) {
      throw new Error(
        'Atlas credentials cannot be saved while the secrets store is unavailable. Restart with your system keychain available and try again.'
      );
    }
    const packed: Record<string, unknown> = {
      authType: config.authType,
      projectId: config.projectId
    };
    // The whole column is REPLACED, not merged, so switching a connection from a key pair to a
    // service account leaves no orphaned `privateKey` ciphertext behind -- and vice versa.
    if (config.authType === 'service-account') {
      packed['clientId'] = config.clientId;
      packed['clientSecret'] = config.clientSecret
        ? secrets.encrypt(config.clientSecret, atlasAAD('clientSecret'))
        : '';
      if (config.secretExpiresAt != null) packed['secretExpiresAt'] = config.secretExpiresAt;
    } else {
      packed['publicKey'] = config.publicKey;
      packed['privateKey'] = config.privateKey
        ? secrets.encrypt(config.privateKey, atlasAAD('privateKey'))
        : '';
    }
    if (config.clusterName != null) packed['clusterName'] = config.clusterName;
    await this.db
      .update(schema.connections)
      .set({ atlasConfig: packed, updatedAt: new Date() })
      .where(eq(schema.connections.id, id))
      .run();
  }

  async clearAtlasConfig(id: string): Promise<void> {
    await this.assertRegisteredById(id);
    await this.db
      .update(schema.connections)
      .set({ atlasConfig: null, updatedAt: new Date() })
      .where(eq(schema.connections.id, id))
      .run();
  }

  /** Throws what `delete` would throw, and writes nothing. */
  async checkDelete(id: string, favorites: FavoritesChoice): Promise<void> {
    this.db.transaction((tx) => {
      checkProfileDelete(tx, id, favorites, (row) => this.assertRegistered(row));
    });
  }

  /**
   * Delete the row with its favorites choice in one transaction; foreign keys handle children.
   * Throws `ProfileNotFoundError` or `ProviderUnavailableError` and then changes nothing.
   */
  async delete(
    id: string,
    favorites: FavoritesChoice,
    beforeDelete?: (tx: DrizzleTransaction, id: string) => void
  ): Promise<ProfileDeleteResult> {
    return this.db.transaction((tx) =>
      deleteProfileRows(tx, id, favorites, (row) => this.assertRegistered(row), beforeDelete)
    );
  }

  /** Write or remove (`null`) the trusted SSH host key. The revision stays. */
  async setHostKey(id: string, trusted: OfferedHostKey | null): Promise<boolean> {
    return this.db.transaction((tx) =>
      writeHostKey(tx, id, trusted, (row) => this.assertRegistered(row))
    );
  }

  private async toConnectionData(
    conn: typeof schema.connections.$inferSelect
  ): Promise<ConnectionData> {
    return toConnectionData(conn, await this.getSecrets());
  }
}
