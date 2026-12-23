/**
 * The one owner of profile writes and session passwords for tRPC and MCP. Writes run one at a time,
 * so a check and its write never interleave with another save.
 */

import type { OfferedHostKey } from '@shared/connectionTypes';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import {
  type FavoritesChoice,
  type MongoSecretField,
  type ProfileSummary,
  type ProfileView,
  type SecretPresence,
  toMongoProfileInput
} from '@shared/providers/mongodb/mongoProfileInput';
import {
  CLICKHOUSE_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  REDIS_PROVIDER_ID,
  SQLITE_PROVIDER_ID
} from '@shared/providers/providerTypes';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import { sshOf } from '@shared/providers/sql/sqlProfile';
import { isFileConfig, type SqliteConfig } from '@shared/providers/sqlite/sqliteConfig';
import { protectsMore } from '@shared/writeProtection';
import type { AtomicEvent } from '../../../shared/events';
import type { ConnectionData } from '../../connections/connectionsModel';
import type { ProfileDeleteResult } from '../../connections/profileDelete';
import { nextHostKey } from '../../connections/profileHostKey';
import type { ProfileWrite } from '../../connections/profileWrite';
import type { AttemptSteps } from '../../operations/connectionAttempts';
import { logger, serializeError } from '../../platform/logger';
import type { ClickhouseRunProfile } from '../clickhouse/run/clickhouseExecutor';
import type {
  ConnectionInput,
  ConnectionService,
  TestIdentity
} from '../mongodb/catalog/connectionService';
import type { PostgresqlTarget } from '../postgresql/client/postgresqlContexts';
import {
  forgetSessionSecret,
  forgetSessionSecrets,
  holdSessionSecret,
  moveSessionSecrets,
  sessionSecret
} from '../postgresql/contract/postgresqlSessionSecrets';
import type { PostgresqlRunProfile } from '../postgresql/run/postgresqlExecutor';
import {
  ProfileConflictError,
  ProfileNotFoundError,
  StaleProfileRevisionError
} from '../providerUnavailable';
import type { RedisTarget } from '../redis/client/redisEndpoint';
import type { RedisRunProfile } from '../redis/run/redisConsoleRun';
import { sqlView } from '../sql/profile/sqlProfileView';
import { sameDatabaseIdentity, sameSshIdentity } from '../sql/profile/sqlProfileWrites';
import type { SqlTarget } from '../sql/profile/sqlTarget';
import type { SqliteRunProfile } from '../sqlite/run/sqliteExecutor';
import type { ProfileDeleteEffects } from './profileDeleteEffects';
import type { ProfileResources } from './profileResources';
import { changesServerIdentity, obsoletesSessionPassword } from './profileResources';
import { changesMongoClient } from './profileRevision';
import type {
  CodecConfigOf,
  CodecProviderId,
  ProfileCodecInput,
  ProviderProfilesModel,
  SqlProfileWrite
} from './providerProfilesModel';
import { splitUriCredential } from './secretRules';
import {
  clearSessionPassword,
  hasSessionPassword,
  PasswordRequiredError,
  setSessionPassword
} from './sessionPasswords';

export { ProfileNotFoundError };

/** A save's input, or its name and a `prepare` step that runs only after the checks pass. */
export type SqlSaveInput<I extends ProfileCodecInput> = I | { name: string; prepare(): Promise<I> };

const readyOf = <I extends ProfileCodecInput>(input: SqlSaveInput<I>): Promise<I> | I =>
  'prepare' in input ? input.prepare() : input;

/** The name a create or a rename asked for is taken by another profile, of any provider. */
export class ProfileNameTakenError extends Error {
  readonly profileName: string;
  constructor(profileName: string) {
    super(`A connection named ${profileName} already exists`);
    this.name = 'ProfileNameTakenError';
    this.profileName = profileName;
  }
}

/** Sent to every window on delete; the renderer refreshes the tree, favorites and pins. */
const DELETE_EVENTS: readonly AtomicEvent[] = [
  // `deleted`: only a delete changes the favorites and the pins.
  { type: 'providerProfiles:invalidate', payload: { deleted: true } }
];

/** Sent on create, edit and display save, so every window re-reads the profiles. */
const SAVE_EVENT: AtomicEvent = { type: 'providerProfiles:invalidate' };

/** What a save does with the session password (`sessionPasswordOf`): hold, forget, or leave. */
type SessionPasswordUpdate = string | null | undefined;

/** What an edit is told besides the configuration. */
interface EditOptions {
  expectedConfigRevision?: number;
  trustedHostKey?: OfferedHostKey;
  /** The secrets the save keeps with the `keep` intent. */
  keepSecrets?: readonly MongoSecretField[];
  /** The secrets the save removes with the `clear` intent, in every key state. */
  clearSecrets?: readonly MongoSecretField[];
  sessionPassword?: SessionPasswordUpdate;
}

/** A SQL client-key edit names no MongoDB run-policy column, so every old client closes. */
const POSTGRESQL_CLIENT_EDIT = ['postgresqlClientKey'];

/** A stored SSH password this launch cannot read. */
export const UNREADABLE_SSH_PASSWORD =
  'The saved SSH password cannot be read on this computer. Enter it again in the connection.';

export class ProviderProfilesService {
  /** Every profile write and the counts the rules read. */
  private readonly profiles: ProviderProfilesModel;
  /** The decoded reads and the connection test. */
  private readonly connectionService: ConnectionService;
  /** Closes a profile's clients and tunnels when its generation ends. */
  private readonly resources: ProfileResources;
  private readonly deleteEffects: ProfileDeleteEffects;
  /** The tail of the mutation critical section: each write starts after the one before it. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    profiles: ProviderProfilesModel,
    connectionService: ConnectionService,
    resources: ProfileResources,
    deleteEffects: ProfileDeleteEffects
  ) {
    this.profiles = profiles;
    this.connectionService = connectionService;
    this.resources = resources;
    this.deleteEffects = deleteEffects;
  }

  /** Runs `write` after every profile write started before it, whether that one failed or not. */
  private serialize<T>(write: () => Promise<T>): Promise<T> {
    // Both handlers, so the tail never holds an unawaited rejection.
    const run = this.tail.then(write, write);
    this.tail = run.catch(() => {});
    return run;
  }

  /** Check the name and write. `sessionPassword` is held for the session only. */
  async create(
    input: ConnectionInput,
    options: { trustedHostKey?: OfferedHostKey; sessionPassword?: SessionPasswordUpdate } = {}
  ): Promise<{ profile: ConnectionData; countBefore: number }> {
    return this.serialize(async () => {
      const countBefore = await this.profiles.count();
      if (await this.profiles.nameExists(input.name)) {
        throw new ProfileNameTakenError(input.name);
      }
      // The profile's sidebar node commits with the row, at the end of the connections section.
      const profile = await this.profiles.create(input, options.trustedHostKey, (tx, id) =>
        this.deleteEffects.addSidebarNode(tx, id)
      );
      this.applySessionPassword(profile.id, options.sessionPassword);
      return { profile, countBefore };
    }).then((result) => {
      this.deleteEffects.broadcast(SAVE_EVENT);
      return result;
    });
  }

  /**
   * A display change keeps the revision, others raise it once, an identical save writes nothing.
   * A stale revision throws; an identity change forgets the held password.
   */
  async edit(
    input: ConnectionData,
    options: EditOptions = {}
  ): Promise<{ previous: ConnectionData; write: ProfileWrite }> {
    const result = await this.editAndDispose(input, options);
    this.deleteEffects.broadcast(SAVE_EVENT);
    return result;
  }

  /** The name check, then the row and its sidebar node in one transaction. */
  async createSql(
    input: SqlSaveInput<ProfileCodecInput>,
    options: { trustedHostKey?: OfferedHostKey } = {}
  ): Promise<{ id: string; countBefore: number }> {
    return this.serialize(async () => {
      const countBefore = await this.profiles.count();
      if (await this.profiles.nameExists(input.name)) throw new ProfileNameTakenError(input.name);
      const { id, session } = await this.profiles.createSql(
        await readyOf(input),
        options.trustedHostKey,
        (tx, newId) => this.deleteEffects.addSidebarNode(tx, newId)
      );
      if (typeof session === 'string') holdSessionSecret(id, 1, 'database', session);
      return { id, countBefore };
    }).then((result) => {
      this.deleteEffects.broadcast(SAVE_EVENT);
      return result;
    });
  }

  /** Like `edit`; a client-key change also ends old work and closes its resources. */
  async editSql<I extends ProfileCodecInput>(
    id: string,
    input: SqlSaveInput<I>,
    options: { expectedConfigRevision?: number; trustedHostKey?: OfferedHostKey } = {}
  ): Promise<SqlProfileWrite<I['config']>> {
    const write = await this.serialize(async () => {
      const current = (await this.profiles.summaries()).find((row) => row.id === id);
      if (!current) throw new ProfileNotFoundError(id);
      if (input.name !== current.name && (await this.profiles.nameExists(input.name))) {
        throw new ProfileNameTakenError(input.name);
      }
      const expected = options.expectedConfigRevision;
      // Checked before a prepared input writes its file, and again in the transaction.
      if (expected !== undefined && 'prepare' in input && current.configRevision !== expected) {
        throw new ProfileConflictError(id, expected, current.configRevision);
      }
      const written = await this.profiles.editSql(
        id,
        await readyOf(input),
        options.expectedConfigRevision,
        options.trustedHostKey,
        sessionSecret(id, current.configRevision, 'database')
      );
      if (written.bumped) {
        moveSessionSecrets(id, written.previousRevision, written.revision, (purpose) =>
          purpose === 'database'
            ? sameDatabaseIdentity(written.previous, written.next)
            : sameSshIdentity(written.previous, written.next)
        );
      }
      if (typeof written.session === 'string') {
        holdSessionSecret(id, written.revision, 'database', written.session);
      } else if (written.session === null) {
        forgetSessionSecret(id, 'database');
      }
      if (written.bumped && written.changes.has('client')) {
        this.deleteEffects.endConfiguration(id, written.revision);
      } else if (
        protectsMore(
          written.writeProtection.before ?? undefined,
          written.writeProtection.after ?? undefined
        )
      ) {
        this.deleteEffects.stopQueries(id, written.revision);
      }
      return written;
    });
    if (write.bumped && write.changes.has('client')) {
      await this.resources.dispose(id, 'edit', {
        changedColumns: POSTGRESQL_CLIENT_EDIT,
        revision: write.revision
      });
    }
    if (write.changes.size > 0) this.deleteEffects.broadcast(SAVE_EVENT);
    return write;
  }

  /** A PostgreSQL profile's current revision, read with no secret check. */
  async postgresqlRevision(id: string): Promise<number> {
    const read = await this.profiles.sqlSecretsOf(POSTGRESQL_PROVIDER_ID, id);
    if (!read) throw new ProfileNotFoundError(id);
    return read.revision;
  }

  /** A ClickHouse profile's current revision, read with no secret check. */
  async clickhouseRevision(id: string): Promise<number> {
    const read = await this.profiles.sqlSecretsOf(CLICKHOUSE_PROVIDER_ID, id);
    if (!read) throw new ProfileNotFoundError(id);
    return read.revision;
  }

  /** The connection target of a saved PostgreSQL profile: see `sqlTarget`. */
  postgresqlTarget(id: string): Promise<PostgresqlTarget> {
    return this.sqlTarget(POSTGRESQL_PROVIDER_ID, id);
  }

  /** The connection target of a saved ClickHouse profile: see `sqlTarget`. */
  clickhouseTarget(id: string): Promise<SqlTarget<ClickhouseConfig>> {
    return this.sqlTarget(CLICKHOUSE_PROVIDER_ID, id);
  }

  /** The target of a saved SQLite profile: its file and run settings. */
  sqliteTarget(id: string): Promise<SqlTarget<SqliteConfig>> {
    return this.sqlTarget(SQLITE_PROVIDER_ID, id);
  }

  /** The connection target of a saved Redis profile: see `sqlTarget`. */
  redisTarget(id: string): Promise<RedisTarget> {
    return this.sqlTarget(REDIS_PROVIDER_ID, id);
  }

  /** A Redis profile's run profile: its target and its settings. */
  redisRunProfile(id: string): Promise<RedisRunProfile> {
    return this.sqlRunProfile(REDIS_PROVIDER_ID, id);
  }

  /** A Redis run profile with no password check, for storing a refusal. It never connects. */
  redisRunProfileForRefusal(id: string): Promise<RedisRunProfile> {
    return this.sqlRunProfile(REDIS_PROVIDER_ID, id, { passwordOptional: true });
  }

  /** A Redis profile's revision and config, read with no secret check. */
  async redisProfileOf(id: string): Promise<{ revision: number; config: RedisConfig }> {
    const read = await this.profiles.sqlSecretsOf(REDIS_PROVIDER_ID, id);
    if (!read) throw new ProfileNotFoundError(id);
    return { revision: read.revision, config: read.config };
  }

  /** A Redis profile's current revision, read with no secret check. */
  async redisRevision(id: string): Promise<number> {
    const read = await this.profiles.sqlSecretsOf(REDIS_PROVIDER_ID, id);
    if (!read) throw new ProfileNotFoundError(id);
    return read.revision;
  }

  /** The stored password if readable, else the session one, else `PasswordRequiredError`. */
  async sqlTarget<P extends CodecProviderId>(
    providerId: P,
    id: string,
    /** No password check: a run that never connects, such as a refused text's. */
    options: { passwordOptional?: boolean } = {}
  ): Promise<SqlTarget<CodecConfigOf<P>>> {
    const read = await this.profiles.sqlSecretsOf(providerId, id);
    if (!read) throw new ProfileNotFoundError(id);
    const stored = read.password === 'unreadable' ? undefined : read.password;
    const password = stored ?? sessionSecret(id, read.revision, 'database');
    // A SQLite file has no password, so it never asks for one.
    if (
      !options.passwordOptional &&
      password === undefined &&
      !isFileConfig(read.config) &&
      (!read.savePassword || read.password === 'unreadable')
    ) {
      throw new PasswordRequiredError(id);
    }
    // The SSH password always persists: an unreadable one is named.
    if (read.sshPassword === 'unreadable') throw new Error(UNREADABLE_SSH_PASSWORD);
    return {
      connectionId: id,
      revision: read.revision,
      name: read.name,
      config: read.config,
      password,
      ...(stored === undefined && password !== undefined ? { passwordTyped: true as const } : {}),
      sshPassword: read.sshPassword
    };
  }

  /** Two reads, so a revision that changed between them is stale and the run does not start. */
  postgresqlRunProfile(id: string): Promise<PostgresqlRunProfile> {
    return this.sqlRunProfile(POSTGRESQL_PROVIDER_ID, id);
  }

  /** What a ClickHouse run reads of its profile: see `postgresqlRunProfile`. */
  clickhouseRunProfile(id: string): Promise<ClickhouseRunProfile> {
    return this.sqlRunProfile(CLICKHOUSE_PROVIDER_ID, id);
  }

  /** A SQLite profile's run profile: its file target and its settings. */
  sqliteRunProfile(id: string): Promise<SqliteRunProfile> {
    return this.sqlRunProfile(SQLITE_PROVIDER_ID, id);
  }

  private async sqlRunProfile<P extends CodecProviderId>(
    providerId: P,
    id: string,
    options: { passwordOptional?: boolean } = {}
  ) {
    const target = await this.sqlTarget(providerId, id, options);
    const view = await this.get(id);
    // A SQL view of this engine, with the revision the target read.
    if (
      (view.providerId !== 'postgresql' &&
        view.providerId !== 'clickhouse' &&
        view.providerId !== 'sqlite' &&
        view.providerId !== 'redis') ||
      view.providerId !== providerId ||
      view.availability !== 'available' ||
      view.configRevision !== target.revision
    ) {
      throw new StaleProfileRevisionError(id);
    }
    const { settings } = view;
    return {
      id,
      providerId,
      name: view.name,
      target,
      storeResultDocs: settings.storeResultDocs,
      writeProtection: settings.writeProtection
    };
  }

  /**
   * With `savedId`, kept secrets come from that profile while its identity stays. Writes nothing.
   */
  async sqlTestTarget<I extends ProfileCodecInput>(
    input: I,
    savedId: string | null,
    trustedHostKey: OfferedHostKey | undefined
  ): Promise<SqlTarget<I['config']>> {
    const saved =
      savedId === null ? undefined : await this.profiles.sqlSecretsOf(input.providerId, savedId);
    if (savedId !== null && !saved) throw new ProfileNotFoundError(savedId);
    const { password, sshPassword } = input.secrets;
    const keptPassword = () => {
      if (!saved || !sameDatabaseIdentity(saved.config, input.config)) return undefined;
      const stored = saved.password === 'unreadable' ? undefined : saved.password;
      return stored ?? sessionSecret(savedId as string, saved.revision, 'database');
    };
    const keptSsh = () =>
      saved && sameSshIdentity(saved.config, input.config) && saved.sshPassword !== 'unreadable'
        ? saved.sshPassword
        : undefined;
    const ssh = sshOf(input.config);
    const hostKey = ssh
      ? nextHostKey(ssh, saved ? (sshOf(saved.config) ?? null) : null, trustedHostKey)
      : undefined;
    return {
      connectionId: savedId ?? 'unsaved',
      revision: saved?.revision ?? 0,
      config: ssh
        ? { ...input.config, ssh: { ...ssh, ...(hostKey ? { hostKey } : {}) } }
        : input.config,
      password:
        password.action === 'set'
          ? password.value
          : password.action === 'keep'
            ? keptPassword()
            : undefined,
      sshPassword:
        sshPassword.action === 'set'
          ? sshPassword.value
          : sshPassword.action === 'keep'
            ? keptSsh()
            : undefined
    };
  }

  /** Save name and color only, with no revision change, so running work goes on. */
  async updateDisplay(
    id: string,
    display: { name?: string; color?: string | null }
  ): Promise<void> {
    await this.serialize(async () => {
      const current = (await this.profiles.summaries()).find((row) => row.id === id);
      if (!current) throw new ProfileNotFoundError(id);
      const { name } = display;
      if (name !== undefined && name !== current.name && (await this.profiles.nameExists(name))) {
        throw new ProfileNameTakenError(name);
      }
      if (!(await this.profiles.updateDisplay(id, display))) throw new ProfileNotFoundError(id);
    });
    this.deleteEffects.broadcast(SAVE_EVENT);
  }

  /** Secrets as presence only; `session` when only a typed password is readable. */
  async get(id: string): Promise<ProfileView> {
    const read = await this.profiles.profileForView(id);
    if (!read) throw new ProfileNotFoundError(id);
    if (read.availability === 'unsupported') {
      return { ...read.identity, availability: 'unsupported' };
    }
    if ('providerId' in read) return sqlView(read);
    const { data } = read;
    const { secrets: _values, ...profile } = toMongoProfileInput(data);
    // An unswept row's old URI may hold secrets; the view never carries one.
    profile.native = {
      ...profile.native,
      uri: splitUriCredential({ uri: profile.native.uri }).uri
    };
    const secrets: Record<MongoSecretField, SecretPresence> = { ...read.presence };
    if (secrets.password !== 'stored' && hasSessionPassword(id)) secrets.password = 'session';
    return {
      id,
      providerId: 'mongodb',
      availability: 'available',
      configRevision: data.configRevision ?? 1,
      profile,
      secrets,
      sshHostKey: data.sshConfig?.hostKey ?? null,
      serverVersion: data.serverVersion ?? null
    };
  }

  /** Hold a password typed to connect, for this run only. Never stored. */
  holdSessionPassword(id: string, password: string): void {
    setSessionPassword(id, password);
  }

  /**
   * Hold a password for this run in the store its engine reads: MongoDB's by profile, a SQL
   * engine's by profile and revision. An empty one holds nothing.
   */
  holdTypedPassword(held: {
    connectionId: string;
    providerId: string;
    revision: number;
    password: string;
  }): void {
    if (held.password === '') return;
    if (held.providerId === 'mongodb') setSessionPassword(held.connectionId, held.password);
    else holdSessionSecret(held.connectionId, held.revision, 'database', held.password);
  }

  /** Hold a typed password only at the prompt's revision; `false` when the profile changed. */
  async holdSessionPasswordAt(
    id: string,
    password: string,
    expectedConfigRevision: number
  ): Promise<boolean> {
    return this.serialize(async () => {
      const current = await this.connectionService.getById(id);
      if (!current || (current.configRevision ?? 1) !== expectedConfigRevision) return false;
      setSessionPassword(id, password);
      return true;
    });
  }

  /** Forgets a held password: the server refused it, so the next connect asks again. */
  forgetSessionPassword(id: string): void {
    clearSessionPassword(id);
  }

  private applySessionPassword(id: string, update: SessionPasswordUpdate): void {
    if (typeof update === 'string') setSessionPassword(id, update);
    else if (update === null) clearSessionPassword(id);
  }

  /** Write in the section, then close the old generation's resources outside it (network waits). */
  private async editAndDispose(
    input: ConnectionData,
    options: EditOptions
  ): Promise<{ previous: ConnectionData; write: ProfileWrite }> {
    let unverified = false;
    const result = await this.serialize(async () => {
      const existing = await this.connectionService.getById(input.id);
      if (!existing) throw new ProfileNotFoundError(input.id);
      if (existing.name !== input.name && (await this.profiles.nameExists(input.name))) {
        throw new ProfileNameTakenError(input.name);
      }
      const write = await this.profiles.edit(
        input,
        options.expectedConfigRevision,
        options.trustedHostKey,
        (tx, written) => {
          if (changesServerIdentity(written.changedColumns)) {
            this.deleteEffects.markListingsUnverified(tx, input.id);
            unverified = true;
          }
        },
        { keepSecrets: options.keepSecrets, clearSecrets: options.clearSecrets }
      );
      // In the section. An endpoint, SSH, credential or TLS change obsoletes a typed password.
      if (write.bumped && obsoletesSessionPassword(write.changedColumns)) {
        clearSessionPassword(input.id);
      }
      this.applySessionPassword(input.id, options.sessionPassword);
      // In the section, so old-client work stops before the next write or run.
      if (write.bumped && changesMongoClient(write.changedColumns)) {
        this.deleteEffects.endConfiguration(input.id, write.revision);
      } else if (protectsMore(existing.writeProtection, input.writeProtection)) {
        // A query that started under the old setting could write where the new one forbids.
        this.deleteEffects.stopQueries(input.id, write.revision);
      }
      return { previous: existing, write };
    });
    // After the commit, so windows reload trees from the new server.
    if (unverified) this.deleteEffects.broadcast({ type: 'connectionTree:invalidate' });
    if (result.write.bumped) {
      await this.resources.dispose(input.id, 'edit', result.write);
    }
    return result;
  }

  /** The provider a profile row names; undefined for no row. A read. */
  providerOf(connectionId: string): Promise<string | undefined> {
    return this.profiles.providerOf(connectionId);
  }

  /** A SQL profile's configured database, for the palette's read. */
  databaseOf(connectionId: string): Promise<string | undefined> {
    return this.profiles.databaseOf(connectionId);
  }

  /** Every profile, of any provider, as a safe summary. A read: outside the critical section. */
  list(): Promise<ProfileSummary[]> {
    return this.profiles.summaries();
  }

  /**
   * Mark deleted (its operations stop), remove row, favorites and sidebar state in one transaction,
   * then close tabs. Clients, tunnels and the session password go after.
   */
  async delete(id: string, favorites: FavoritesChoice): Promise<ProfileDeleteResult> {
    const result = await this.serialize(async () => {
      await this.profiles.checkDelete(id, favorites);
      // No await between the mark and the synchronous transaction.
      this.deleteEffects.closeProfile(id);
      let deleted: ProfileDeleteResult;
      try {
        deleted = await this.profiles.delete(id, favorites, (tx) =>
          this.deleteEffects.removeSidebarState(tx, id)
        );
      } catch (error) {
        this.deleteEffects.reopenProfile(id);
        throw error;
      }
      // A failed tab close is logged; the delete goes on.
      try {
        await this.deleteEffects.closeTabs(id);
      } catch (error) {
        logger.error({ err: serializeError(error), id }, 'Closing the deleted profile tabs failed');
      }
      await this.deleteEffects.rejectApprovals(id);
      this.deleteEffects.forgetResults(id);
      return deleted;
    });
    forgetSessionSecrets(id);
    await this.resources.dispose(id, 'delete');
    for (const event of DELETE_EVENTS) this.deleteEffects.broadcast(event);
    return result;
  }

  /** Close clients and tunnels and forget the session password, so a reconnect can fix a typo. */
  disconnect(id: string): Promise<void> {
    // The profile's running work stops first, with the user's reason.
    this.deleteEffects.stopWork(id);
    // A PostgreSQL value typed for this run goes too, as a MongoDB one does.
    forgetSessionSecrets(id);
    return this.resources.dispose(id, 'disconnect');
  }

  /** A trust for a server the profile no longer uses throws `HostKeyServerChangedError`. */
  trustHostKey(id: string, trusted: OfferedHostKey): Promise<boolean> {
    return this.serialize(() => this.profiles.setHostKey(id, trusted));
  }

  /** The next connect asks again; open tunnels stay, checked when they opened. */
  forgetHostKey(id: string): Promise<boolean> {
    return this.serialize(() => this.profiles.setHostKey(id, null));
  }

  /** Outside the section. `identity` allows a browser OIDC sign-in. */
  test(
    input: ConnectionInput,
    signal?: AbortSignal,
    steps?: AttemptSteps,
    identity?: TestIdentity
  ): Promise<void> {
    return this.connectionService.testConnection(input, signal, steps, identity);
  }
}
