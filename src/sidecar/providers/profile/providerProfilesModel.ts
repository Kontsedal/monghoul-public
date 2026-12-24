/**
 * Profile persistence rules and the configuration revision. The service holds the business rules
 * and the critical section; this model holds how a write touches the revision, over the one row
 * writer.
 */

import type { OfferedHostKey } from '@shared/connectionTypes';
import type {
  FavoritesChoice,
  MongoSecretField,
  ProfileSummary
} from '@shared/providers/mongodb/mongoProfileInput';
import { type ConnectionData, SYSTEM_DATABASES } from '../../connections/connectionsModel';
import type { ProfileDeleteResult } from '../../connections/profileDelete';
import type { ProfileWrite } from '../../connections/profileWrite';
import type { DrizzleTransaction } from '../../platform/storage/database';
import {
  type CodecConfigOf,
  type CodecProviderId,
  isCodecProvider,
  type ProfileCodecInput,
  type SqlProfileSecrets,
  type SqlProfileWrite
} from '../sql/profile/sqlProfilesRepository';
import { bumpsMongoRevision } from './profileRevision';
import type { ProviderProfilesRepository, SqlProfileForView } from './providerProfilesRepository';

export type {
  CodecConfigOf,
  CodecProviderId,
  ProfileCodecInput,
  SqlProfileForView,
  SqlProfileWrite
};
// A route or a service reads the codec's engines through the model, never the repository.
export { isCodecProvider };

export class ProviderProfilesModel {
  private readonly repository: ProviderProfilesRepository;

  constructor(repository: ProviderProfilesRepository) {
    this.repository = repository;
  }

  /**
   * A new profile, at revision 1 (the column's default). The ignored databases default to the
   * system ones when the creator says NOTHING about them: absent, not empty. An empty list is a
   * choice, and treating "show only these databases" with no entries as "hide admin, config and
   * local" is the inverse of what was asked. The connection modal seeds the list itself, so this
   * covers a creator that omits the field (MCP, a deep link, an import).
   */
  create(
    input: Omit<ConnectionData, 'id'>,
    trustedHostKey?: OfferedHostKey,
    afterInsert?: (tx: DrizzleTransaction, id: string) => void
  ): Promise<ConnectionData> {
    const data = { ...input };
    if (data.filteredDatabases === undefined) {
      data.filteredDatabases = [...SYSTEM_DATABASES];
      data.dbFilterMode ??= 'ignore';
    }
    return this.repository.add(data, { trustedHostKey, afterInsert });
  }

  /**
   * Writes a profile's configuration. A display or view change keeps the revision; any other
   * change raises it once; an identical save writes nothing. With `expectedRevision`, a profile
   * that moved on throws `ProfileConflictError` and nothing is written. `intents` names the
   * secrets the save keeps and the ones it clears.
   */
  edit(
    input: ConnectionData,
    expectedRevision?: number,
    trustedHostKey?: OfferedHostKey,
    afterWrite?: (tx: DrizzleTransaction, write: ProfileWrite) => void,
    intents: {
      keepSecrets?: readonly MongoSecretField[];
      clearSecrets?: readonly MongoSecretField[];
    } = {}
  ): Promise<ProfileWrite> {
    return this.repository.update(input, {
      expectedRevision,
      bumpsRevision: bumpsMongoRevision,
      trustedHostKey,
      afterWrite,
      ...intents
    });
  }

  /** A SQL or Redis row's config and opened secrets, for a connection. */
  sqlSecretsOf<P extends CodecProviderId>(
    providerId: P,
    id: string
  ): Promise<SqlProfileSecrets<CodecConfigOf<P>> | undefined> {
    return this.repository.sqlSecretsOf(providerId, id);
  }

  /** A PostgreSQL row's revision now, with no await, or null. */
  postgresqlRevision(id: string): number | null {
    return this.repository.postgresqlRevision(id);
  }

  /** A ClickHouse row's revision now, with no await, or null. */
  clickhouseRevision(id: string): number | null {
    return this.repository.sqlRevision('clickhouse', id);
  }

  /** A SQLite row's revision now, with no await, or null. */
  sqliteRevision(id: string): number | null {
    return this.repository.sqlRevision('sqlite', id);
  }

  /** A Redis row's revision now, with no await, or null. */
  redisRevision(id: string): number | null {
    return this.repository.sqlRevision('redis', id);
  }

  /** Creates a SQL or Redis profile. */
  createSql(
    input: ProfileCodecInput,
    trustedHostKey?: OfferedHostKey,
    afterInsert?: (tx: DrizzleTransaction, id: string) => void
  ): Promise<{ id: string; session: string | null | undefined }> {
    return this.repository.addSql(input, { trustedHostKey, afterInsert });
  }

  /** Replaces a SQL or Redis profile's configuration. */
  editSql<I extends ProfileCodecInput>(
    id: string,
    input: I,
    expectedRevision?: number,
    trustedHostKey?: OfferedHostKey,
    held?: string
  ): Promise<SqlProfileWrite<I['config']>> {
    return this.repository.updateSql(id, input, { expectedRevision, trustedHostKey, held });
  }

  /**
   * Writes a profile's name and color. Both are display columns, so the revision stays,
   * as an edit of them alone keeps it (`bumpsMongoRevision`). Returns false for no row.
   */
  updateDisplay(id: string, display: { name?: string; color?: string | null }): Promise<boolean> {
    return this.repository.updateDisplay(id, display);
  }

  profileForView(id: string): ReturnType<ProviderProfilesRepository['profileForView']> {
    return this.repository.profileForView(id);
  }

  /** A SQL profile's configured database; no secret is read. */
  databaseOf(id: string): Promise<string | undefined> {
    return this.repository.databaseOf(id);
  }

  /**
   * Writes the SSH host key the user trusted, or removes it with `null`. The
   * revision stays: a save never writes the key from its input, so a stale save cannot undo it.
   */
  setHostKey(id: string, trusted: OfferedHostKey | null): Promise<boolean> {
    return this.repository.setHostKey(id, trusted);
  }

  checkDelete(id: string, favorites: FavoritesChoice): Promise<void> {
    return this.repository.checkDelete(id, favorites);
  }

  /**
   * Deletes the profile with its favorites choice: kept with the profile's name as their
   * former connection name, or moved to another profile of the same provider.
   * `beforeDelete` runs in the delete's transaction, before the row goes.
   */
  delete(
    id: string,
    favorites: FavoritesChoice,
    beforeDelete?: (tx: DrizzleTransaction, id: string) => void
  ): Promise<ProfileDeleteResult> {
    return this.repository.delete(id, favorites, beforeDelete);
  }

  summaries(): Promise<ProfileSummary[]> {
    return this.repository.summaries();
  }

  /** The provider a profile row names, of any provider; undefined for no row. */
  providerOf(id: string): Promise<string | undefined> {
    return this.repository.providerOf(id);
  }

  count(): Promise<number> {
    return this.repository.count();
  }

  nameExists(name: string): Promise<boolean> {
    return this.repository.nameExists(name);
  }
}
