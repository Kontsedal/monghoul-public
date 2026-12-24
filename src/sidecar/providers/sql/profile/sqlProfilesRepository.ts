/**
 * The row codec of every SQL engine's profiles. Safe configuration is in `provider_config`;
 * passwords stay in the `auth_config` and `ssh_config` envelopes under MongoDB's AAD labels. A row
 * this build cannot decode is `unsupported`, and nothing of it is decoded.
 */

import type { OfferedHostKey } from '@shared/connectionTypes';
import type { FavoritesChoice, ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import { REDIS_PROVIDER_ID, type SecretPresence } from '@shared/providers/providerTypes';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import {
  isSqlProfileProvider,
  type SqlProfileInput,
  sshOf
} from '@shared/providers/sql/sqlProfile';
import { isFileConfig } from '@shared/providers/sqlite/sqliteConfig';
import { and, eq, sql } from 'drizzle-orm';
import type z from 'zod';
import {
  checkProfileDelete,
  deleteProfileRows,
  type ProfileDeleteResult
} from '../../../connections/profileDelete';
import { HostKeyServerChangedError, nextHostKey } from '../../../connections/profileHostKey';
import { authAAD, sshPasswordAAD } from '../../../connections/profileSecretAAD';
import type { SecretsProvider } from '../../../platform/secrets/secrets';
import type { DrizzleDB, DrizzleTransaction } from '../../../platform/storage/database';
import * as schema from '../../../platform/storage/schema';
import { databasePasswordState } from '../../postgresql/contract/postgresqlSessionSecrets';
import { type ProviderRegistry, providerRegistry } from '../../providerRegistry';
import {
  ProfileConflictError,
  ProfileNotFoundError,
  ProviderUnavailableError
} from '../../providerUnavailable';
import {
  changesOf,
  type ProfileKeys,
  type SqlProfileChange,
  type SqlRowColumns,
  sealSecrets
} from './sqlProfileWrites';

/** A SQL engine's input, or Redis's. */
export type ProfileCodecInput = SqlProfileInput | RedisProfileInput;

/** The engines whose rows this codec reads. */
export type CodecProviderId = ProfileCodecInput['providerId'];

/** The config of an engine this codec reads. */
export type CodecConfigOf<P extends CodecProviderId> = Extract<
  ProfileCodecInput,
  { providerId: P }
>['config'];

/** Whether a row's engine is one this codec reads: a SQL engine or Redis. */
export function isCodecProvider(providerId: string): providerId is CodecProviderId {
  return isSqlProfileProvider(providerId) || providerId === REDIS_PROVIDER_ID;
}

/** An engine's provider, config version, schema, and any non-SQL policy and client keys. */
export interface SqlProfileEngine<Input extends ProfileCodecInput> {
  providerId: Input['providerId'];
  configVersion: number;
  configSchema: z.ZodType<Input['config']>;
  keys?: ProfileKeys<Input['config']>;
}

/** A decoded row for the safe read: the secrets' presence, never their values. */
export interface SqlProfileRead<Config> {
  identity: Pick<ProfileSummary, 'id' | 'name' | 'color' | 'configRevision'>;
  config: Config;
  settings: { storeResultDocs: 'on' | 'off'; writeProtection: boolean };
  presence: Record<'password' | 'sshPassword', Exclude<SecretPresence, 'session'>>;
  /** `auth_config.savePassword`: absent reads as true, as a MongoDB row reads it. */
  savePassword: boolean;
}

/** A row's config and its secrets opened in memory, for a connection. Never logged. */
export interface SqlProfileSecrets<Config> {
  revision: number;
  name: string;
  config: Config;
  savePassword: boolean;
  password: string | 'unreadable' | undefined;
  sshPassword: string | 'unreadable' | undefined;
}

/** What an update did. */
export interface SqlProfileWrite<Config> {
  changes: Set<SqlProfileChange>;
  bumped: boolean;
  previousRevision: number;
  revision: number;
  previous: Config;
  next: Config;
  writeProtection: { before: { enabled: boolean } | null; after: { enabled: boolean } | null };
  /** The session value of the database password: hold a string, forget on `null`. */
  session: string | null | undefined;
}

type ConfigColumns = { providerConfigVersion: number; providerConfig: string | null };

/** The config with the trusted SSH host key, else the stored key while the server stays. */
function withTrustedKey<Config extends ProfileCodecInput['config']>(
  config: Config,
  stored: Config | undefined,
  trusted: OfferedHostKey | undefined
): Config {
  const hop = sshOf(config);
  if (!hop) return config;
  const { hostKey: _input, ...ssh } = hop;
  const hostKey = nextHostKey(ssh, stored ? (sshOf(stored) ?? null) : null, trusted);
  return { ...config, ssh: hostKey ? { ...ssh, hostKey } : ssh };
}

export class SqlProfilesRepository<Input extends ProfileCodecInput> {
  readonly providerId: Input['providerId'];
  private readonly engine: SqlProfileEngine<Input>;
  private readonly db: DrizzleDB;
  private readonly getSecrets: SecretsProvider;
  private readonly registry: ProviderRegistry;

  constructor(
    engine: SqlProfileEngine<Input>,
    db: DrizzleDB,
    getSecrets: SecretsProvider,
    registry = providerRegistry
  ) {
    this.engine = engine;
    this.providerId = engine.providerId;
    this.db = db;
    this.getSecrets = getSecrets;
    this.registry = registry;
  }

  /** The stored config when this build can read it; `undefined` for any other row. */
  private decodeConfig(row: ConfigColumns): Input['config'] | undefined {
    if (row.providerConfigVersion !== this.engine.configVersion || row.providerConfig === null) {
      return undefined;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(row.providerConfig);
    } catch {
      return undefined;
    }
    const parsed = this.engine.configSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  }

  /**
   * Every row as a safe summary from one read: `unsupported`, `credentials-required` or
   * `available`.
   */
  async summaries(): Promise<Map<string, ProfileSummary>> {
    const providerId = this.providerId;
    const registered = this.registry.has(providerId);
    const rows = this.db
      .select({
        id: schema.connections.id,
        name: schema.connections.name,
        color: schema.connections.color,
        sortOrder: schema.connections.sortOrder,
        configRevision: schema.connections.configRevision,
        providerConfigVersion: schema.connections.providerConfigVersion,
        providerConfig: schema.connections.providerConfig,
        authConfig: schema.connections.authConfig
      })
      .from(schema.connections)
      .where(eq(schema.connections.providerId, providerId))
      .all();
    const secrets = rows.length > 0 ? await this.getSecrets() : undefined;
    const availabilityOf = (row: (typeof rows)[number]): ProfileSummary['availability'] => {
      const { providerConfigVersion, providerConfig } = row;
      const decoded = registered
        ? this.decodeConfig({ providerConfigVersion, providerConfig })
        : undefined;
      if (decoded === undefined) return 'unsupported';
      // A SQLite file has no password, so it never waits for one.
      if (isFileConfig(decoded)) return 'available';
      const auth = (row.authConfig ?? {}) as Record<string, unknown>;
      const stored = auth['password'];
      const presence =
        typeof stored !== 'string' || stored === ''
          ? 'none'
          : secrets?.isUnreadable(stored, authAAD('password', row.id))
            ? 'unreadable'
            : 'stored';
      const { credentialsRequired } = databasePasswordState(
        row.id,
        row.configRevision,
        presence,
        auth['savePassword'] !== false
      );
      return credentialsRequired ? 'credentials-required' : 'available';
    };
    return new Map(
      rows.map((row) => {
        const { providerConfigVersion: _v, providerConfig: _c, authConfig: _a, ...summary } = row;
        return [row.id, { ...summary, providerId, availability: availabilityOf(row) }];
      })
    );
  }

  /** The engine's row with this ID, when this build registers the engine. */
  private async rowOf(id: string) {
    if (!this.registry.has(this.providerId)) return undefined;
    return this.db.query.connections.findFirst({
      where: and(eq(schema.connections.id, id), eq(schema.connections.providerId, this.providerId))
    });
  }

  /** The stored database, read with no secret; `undefined` for no row, no decode or no database. */
  async databaseOf(id: string): Promise<string | undefined> {
    const row = await this.rowOf(id);
    const config = row ? (this.decodeConfig(row) as { database?: unknown } | undefined) : undefined;
    return typeof config?.database === 'string' ? config.database : undefined;
  }

  /** `undefined` for no row, another provider, or no decode. */
  async profileForView(id: string): Promise<SqlProfileRead<Input['config']> | undefined> {
    const row = await this.rowOf(id);
    if (!row) return undefined;
    const config = this.decodeConfig(row);
    if (!config) return undefined;
    const secrets = await this.getSecrets();
    const auth = (row.authConfig ?? {}) as Record<string, unknown>;
    const ssh = (row.sshConfig ?? {}) as Record<string, unknown>;
    const presenceOf = (stored: unknown, aad: string) => {
      if (typeof stored !== 'string' || stored === '') return 'none' as const;
      return secrets.isUnreadable(stored, aad) ? ('unreadable' as const) : ('stored' as const);
    };
    const protection = (row.writeProtection ?? {}) as { enabled?: unknown };
    return {
      identity: { id, name: row.name, color: row.color, configRevision: row.configRevision },
      config,
      settings: {
        storeResultDocs: row.storeResultDocs === 'off' ? 'off' : 'on',
        writeProtection: protection.enabled === true
      },
      presence: {
        password: presenceOf(auth['password'], authAAD('password', id)),
        // Only the password method has an SSH password.
        sshPassword:
          sshOf(config)?.authMethod === 'password'
            ? presenceOf(ssh['password'], sshPasswordAAD(id))
            : 'none'
      },
      savePassword: auth['savePassword'] !== false
    };
  }

  /**
   * Config and opened secrets; `password` is `unreadable` when this launch cannot open it. Never
   * logged.
   */
  async secretsOf(id: string): Promise<SqlProfileSecrets<Input['config']> | undefined> {
    const row = await this.rowOf(id);
    if (!row) return undefined;
    const config = this.decodeConfig(row);
    if (!config) return undefined;
    const secrets = await this.getSecrets();
    const auth = (row.authConfig ?? {}) as Record<string, unknown>;
    const ssh = (row.sshConfig ?? {}) as Record<string, unknown>;
    const open = (stored: unknown, aad: string): string | 'unreadable' | undefined => {
      if (typeof stored !== 'string' || stored === '') return undefined;
      return secrets.tryDecrypt(stored, aad) ?? 'unreadable';
    };
    const sshPassword =
      sshOf(config)?.authMethod === 'password'
        ? open(ssh['password'], sshPasswordAAD(id))
        : undefined;
    return {
      revision: row.configRevision,
      name: row.name,
      config,
      savePassword: auth['savePassword'] !== false,
      password: open(auth['password'], authAAD('password', id)),
      sshPassword
    };
  }

  /** The stored columns of a row of the engine this build decodes, in one read of `tx`. */
  private storedIn(tx: DrizzleTransaction, id: string) {
    const row = tx.select().from(schema.connections).where(eq(schema.connections.id, id)).get();
    // Only this engine's rows reach this codec.
    if (!row || row.providerId !== this.providerId) throw new ProfileNotFoundError(id);
    const config = this.decodeConfig(row);
    // A config this build cannot read is kept as it is: no save rewrites it.
    if (!config) throw new ProviderUnavailableError(id, row.providerId, 'unknown-config');
    const protection = row.writeProtection as { enabled?: unknown } | null;
    const columns: SqlRowColumns<Input['config']> = {
      name: row.name,
      color: row.color,
      config,
      authConfig: (row.authConfig ?? {}) as Record<string, unknown>,
      sshConfig: (row.sshConfig ?? null) as Record<string, unknown> | null,
      storeResultDocs:
        row.storeResultDocs === 'on' || row.storeResultDocs === 'off' ? row.storeResultDocs : null,
      writeProtection: protection ? { enabled: protection.enabled === true } : null
    };
    return { columns, revision: row.configRevision };
  }

  /** The engine's rows are written only by a build that registers the engine. */
  private assertRegistered(id: string): void {
    if (!this.registry.has(this.providerId)) {
      throw new ProviderUnavailableError(id, this.providerId, 'unregistered');
    }
  }

  /** Insert the profile with sealed secrets and `afterInsert` in one transaction. */
  async add(
    input: Input,
    options: {
      trustedHostKey?: OfferedHostKey;
      afterInsert?: (tx: DrizzleTransaction, id: string) => void;
    } = {}
  ): Promise<{ id: string; session: string | null | undefined }> {
    const id = crypto.randomUUID();
    this.assertRegistered(id);
    const secrets = await this.getSecrets();
    const config = withTrustedKey(input.config, undefined, options.trustedHostKey);
    const sealed = sealSecrets(id, { ...input, config }, undefined, secrets);
    const now = new Date();
    this.db.transaction((tx) => {
      const max = tx
        .select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
        .from(schema.connections)
        .get();
      tx.insert(schema.connections)
        .values({
          id,
          providerId: this.providerId,
          providerConfigVersion: this.engine.configVersion,
          providerConfig: JSON.stringify(config),
          uri: null,
          name: input.name,
          color: input.color,
          storeResultDocs: input.storeResultDocs,
          writeProtection: input.writeProtection,
          authConfig: sealed.authConfig,
          sshConfig: sealed.sshConfig,
          configRevision: 1,
          sortOrder: (max?.max ?? -1) + 1,
          createdAt: now,
          updatedAt: now
        })
        .run();
      options.afterInsert?.(tx, id);
    });
    return { id, session: sealed.session };
  }

  /**
   * A stale `expectedRevision` throws `ProfileConflictError`. Display changes keep the revision,
   * policy or client changes raise it once, an identical save writes nothing.
   */
  async update(
    id: string,
    input: Input,
    options: { expectedRevision?: number; trustedHostKey?: OfferedHostKey; held?: string } = {}
  ): Promise<SqlProfileWrite<Input['config']>> {
    this.assertRegistered(id);
    const secrets = await this.getSecrets();
    return this.db.transaction((tx) => {
      const { columns: previous, revision } = this.storedIn(tx, id);
      if (options.expectedRevision !== undefined && options.expectedRevision !== revision) {
        throw new ProfileConflictError(id, options.expectedRevision, revision);
      }
      const config = withTrustedKey(input.config, previous.config, options.trustedHostKey);
      const sealed = sealSecrets(id, { ...input, config }, previous, secrets, options.held);
      const next: SqlRowColumns<Input['config']> = {
        name: input.name,
        color: input.color,
        config,
        authConfig: sealed.authConfig,
        sshConfig: sealed.sshConfig,
        storeResultDocs: input.storeResultDocs,
        writeProtection: input.writeProtection
      };
      const changes = changesOf(previous, next, sealed.sessionChanged, this.engine.keys);
      const bumped = changes.has('policy') || changes.has('client');
      const nextRevision = bumped ? revision + 1 : revision;
      if (changes.size > 0) {
        tx.update(schema.connections)
          .set({
            name: next.name,
            color: next.color,
            providerConfig: JSON.stringify(next.config),
            authConfig: next.authConfig,
            sshConfig: next.sshConfig,
            storeResultDocs: next.storeResultDocs,
            writeProtection: next.writeProtection,
            configRevision: nextRevision,
            updatedAt: new Date()
          })
          .where(eq(schema.connections.id, id))
          .run();
      }
      return {
        changes,
        bumped,
        previousRevision: revision,
        revision: nextRevision,
        previous: previous.config,
        next: next.config,
        writeProtection: { before: previous.writeProtection, after: next.writeProtection },
        session: sealed.session
      };
    });
  }

  /** Throws what `delete` would, writing nothing (`profileDelete.ts`). */
  checkDelete(id: string, favorites: FavoritesChoice): void {
    this.assertRegistered(id);
    this.db.transaction((tx) => {
      checkProfileDelete(tx, id, favorites, (row) => this.assertOwn(row));
    });
  }

  /** One transaction; foreign keys remove pins, catalog rows and scopes. */
  delete(
    id: string,
    favorites: FavoritesChoice,
    beforeDelete?: (tx: DrizzleTransaction, id: string) => void
  ): ProfileDeleteResult {
    this.assertRegistered(id);
    return this.db.transaction((tx) =>
      deleteProfileRows(tx, id, favorites, (row) => this.assertOwn(row), beforeDelete)
    );
  }

  /** Read synchronously; an unregistered engine's row is MongoDB's to refuse. */
  ownsRow(id: string): boolean {
    if (!this.registry.has(this.providerId)) return false;
    const row = this.db
      .select({ providerId: schema.connections.providerId })
      .from(schema.connections)
      .where(eq(schema.connections.id, id))
      .get();
    return row?.providerId === this.providerId;
  }

  /** Read synchronously, for a write's final recheck before COMMIT. */
  currentRevision(id: string): number | null {
    const row = this.db
      .select({
        providerId: schema.connections.providerId,
        revision: schema.connections.configRevision
      })
      .from(schema.connections)
      .where(eq(schema.connections.id, id))
      .get();
    return row?.providerId === this.providerId ? row.revision : null;
  }

  /** A row of another provider is not this codec's profile. */
  private assertOwn(row: { id: string; providerId: string }): void {
    if (row.providerId !== this.providerId) throw new ProfileNotFoundError(row.id);
  }

  /** Writes the name and the color only; the revision stays. False for no row of the engine. */
  updateDisplay(id: string, display: { name?: string; color?: string | null }): boolean {
    this.assertRegistered(id);
    const set: { name?: string; color?: string | null; updatedAt: Date } = {
      updatedAt: new Date()
    };
    if (display.name !== undefined) set.name = display.name;
    if (display.color !== undefined) set.color = display.color;
    const written = this.db
      .update(schema.connections)
      .set(set)
      .where(and(eq(schema.connections.id, id), eq(schema.connections.providerId, this.providerId)))
      .returning({ id: schema.connections.id })
      .all();
    return written.length > 0;
  }

  /** Set or clear the trusted host key, keeping the revision; a changed server throws. */
  setHostKey(id: string, trusted: OfferedHostKey | null): boolean {
    this.assertRegistered(id);
    return this.db.transaction((tx) => {
      const { columns } = this.storedIn(tx, id);
      const ssh = sshOf(columns.config);
      if (!ssh) {
        if (trusted) throw new HostKeyServerChangedError();
        return false;
      }
      if (trusted && (trusted.host !== ssh.host || trusted.port !== ssh.port)) {
        throw new HostKeyServerChangedError();
      }
      const { hostKey: current, ...rest } = ssh;
      // The key the profile already has, or no key to forget: nothing to write.
      if (
        trusted
          ? current?.keyType === trusted.keyType && current?.sha256 === trusted.sha256
          : current === undefined
      ) {
        return false;
      }
      const nextSsh = trusted
        ? { ...rest, hostKey: { keyType: trusted.keyType, sha256: trusted.sha256 } }
        : rest;
      tx.update(schema.connections)
        .set({
          providerConfig: JSON.stringify({ ...columns.config, ssh: nextSsh }),
          updatedAt: new Date()
        })
        .where(eq(schema.connections.id, id))
        .run();
      return true;
    });
  }
}
