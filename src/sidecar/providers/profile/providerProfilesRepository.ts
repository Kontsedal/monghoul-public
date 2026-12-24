/**
 * The one writer of `connections` rows. The MongoDB row codec stays `ConnectionsRepository` (its
 * serializers, secret rules and provider-filtered reads); this is the only production caller of its
 * `add`, `update` and `delete`, which a source check in the tests holds. Narrow writers of other
 * columns stay put (`server_version`, `atlas_config`, the secrets sweep). Each SQL engine has its
 * own codec (`SqlProfilesRepository`), chosen by `provider_id`, so a SQL config never reaches the
 * MongoDB codec.
 */

import type { OfferedHostKey } from '@shared/connectionTypes';
import type {
  FavoritesChoice,
  MongoSecretField,
  ProfileSummary
} from '@shared/providers/mongodb/mongoProfileInput';
import type { ConnectionData } from '../../connections/connectionsModel';
import type { ConnectionsRepository } from '../../connections/connectionsRepository';
import type { ProfileDeleteResult } from '../../connections/profileDelete';
import type { ProfileWrite } from '../../connections/profileWrite';
import type { DrizzleTransaction } from '../../platform/storage/database';
import type { PostgresqlProfilesRepository } from '../postgresql/contract/postgresqlProfilesRepository';
import type {
  CodecConfigOf,
  CodecProviderId,
  ProfileCodecInput,
  SqlProfileRead,
  SqlProfileSecrets,
  SqlProfilesRepository,
  SqlProfileWrite
} from '../sql/profile/sqlProfilesRepository';

/**
 * A row of the shared codec this build decodes, for the safe read: its engine with the codec's
 * read. A Redis row reads a Redis config.
 */
export type SqlProfileForView = {
  [P in CodecProviderId]: { availability: 'available'; providerId: P } & SqlProfileRead<
    CodecConfigOf<P>
  >;
}[CodecProviderId];

/** A SQL engine's codec, or Redis's, which shares it. */
type AnySqlCodec = SqlProfilesRepository<ProfileCodecInput>;

export class ProviderProfilesRepository {
  private readonly rows: ConnectionsRepository;
  private readonly postgresql: PostgresqlProfilesRepository;
  private readonly sql: ReadonlyMap<string, AnySqlCodec>;

  constructor(
    rows: ConnectionsRepository,
    postgresql: PostgresqlProfilesRepository,
    ...others: AnySqlCodec[]
  ) {
    this.rows = rows;
    this.postgresql = postgresql;
    this.sql = new Map(
      [postgresql as AnySqlCodec, ...others].map((codec) => [codec.providerId, codec])
    );
  }

  /** The codec of a SQL engine; undefined for MongoDB and for an engine with no codec. */
  private codecOf(providerId: string | undefined): AnySqlCodec | undefined {
    return providerId === undefined ? undefined : this.sql.get(providerId);
  }

  /** The codec of a row's engine, read by its `provider_id`. */
  private async codecOfRow(id: string): Promise<AnySqlCodec | undefined> {
    return this.codecOf(await this.rows.providerOf(id));
  }

  add(
    data: Omit<ConnectionData, 'id'> & { id?: string },
    options: {
      trustedHostKey?: OfferedHostKey;
      afterInsert?: (tx: DrizzleTransaction, id: string) => void;
    } = {}
  ): Promise<ConnectionData> {
    return this.rows.add(data, options);
  }

  update(
    data: ConnectionData,
    options: {
      expectedRevision?: number;
      bumpsRevision?: (changedColumns: readonly string[]) => boolean;
      trustedHostKey?: OfferedHostKey;
      afterWrite?: (tx: DrizzleTransaction, write: ProfileWrite) => void;
      keepSecrets?: readonly MongoSecretField[];
      clearSecrets?: readonly MongoSecretField[];
    }
  ): Promise<ProfileWrite> {
    return this.rows.update(data, options);
  }

  /**
   * A SQL row's config and opened secrets, for a connection: undefined for no row of
   * that engine this build decodes.
   */
  sqlSecretsOf<P extends CodecProviderId>(
    providerId: P,
    id: string
  ): Promise<SqlProfileSecrets<CodecConfigOf<P>> | undefined> {
    const codec = this.codecOf(providerId);
    if (!codec) return Promise.resolve(undefined);
    return codec.secretsOf(id) as Promise<SqlProfileSecrets<CodecConfigOf<P>> | undefined>;
  }

  /** A PostgreSQL row's revision now, with no await, or null. */
  postgresqlRevision(id: string): number | null {
    return this.postgresql.currentRevision(id);
  }

  /** A SQL row's revision now for its engine, with no await, or null. */
  sqlRevision(providerId: string, id: string): number | null {
    return this.codecOf(providerId)?.currentRevision(id) ?? null;
  }

  /** Adds a SQL profile through its engine's codec. */
  addSql(
    input: ProfileCodecInput,
    options: {
      trustedHostKey?: OfferedHostKey;
      afterInsert?: (tx: DrizzleTransaction, id: string) => void;
    }
  ): Promise<{ id: string; session: string | null | undefined }> {
    return this.requireCodec(input.providerId).add(input, options);
  }

  /** Replaces a SQL profile's configuration through its engine's codec. */
  updateSql<I extends ProfileCodecInput>(
    id: string,
    input: I,
    options: { expectedRevision?: number; trustedHostKey?: OfferedHostKey; held?: string }
  ): Promise<SqlProfileWrite<I['config']>> {
    return this.requireCodec(input.providerId).update(id, input, options) as Promise<
      SqlProfileWrite<I['config']>
    >;
  }

  /** The codec of an engine the input names; the input schema admits no other engine. */
  private requireCodec(providerId: CodecProviderId): AnySqlCodec {
    const codec = this.codecOf(providerId);
    if (!codec) throw new Error(`No profile codec for ${providerId}.`);
    return codec;
  }

  /** Writes the name and the color only; the revision stays. By provider. */
  async updateDisplay(
    id: string,
    display: { name?: string; color?: string | null }
  ): Promise<boolean> {
    const codec = await this.codecOfRow(id);
    if (codec) return codec.updateDisplay(id, display);
    return this.rows.updateDisplay(id, display);
  }

  /**
   * One row for the safe read: decoded configuration and each secret's presence. A SQL
   * row this build decodes is read by its engine's codec; any other row by the MongoDB
   * codec, which answers a row it cannot decode by its identity.
   */
  async profileForView(
    id: string
  ): Promise<Awaited<ReturnType<ConnectionsRepository['profileForView']>> | SqlProfileForView> {
    const codec = await this.codecOfRow(id);
    if (codec) {
      const read = await codec.profileForView(id);
      if (read) {
        return {
          availability: 'available',
          providerId: codec.providerId,
          ...read
        } as SqlProfileForView;
      }
    }
    return this.rows.profileForView(id);
  }

  /** A SQL profile's configured database, read by its engine's codec; `undefined` for any other. */
  async databaseOf(id: string): Promise<string | undefined> {
    return (await this.codecOfRow(id))?.databaseOf(id);
  }

  /**
   * Writes or removes the trusted SSH host key; the revision stays. A SQL profile keeps
   * it in its config.
   */
  async setHostKey(id: string, trusted: OfferedHostKey | null): Promise<boolean> {
    const codec = await this.codecOfRow(id);
    if (codec) return codec.setHostKey(id, trusted);
    return this.rows.setHostKey(id, trusted);
  }

  /** Throws what `delete` would throw, and writes nothing. By provider. */
  async checkDelete(id: string, favorites: FavoritesChoice): Promise<void> {
    const codec = await this.codecOfRow(id);
    if (codec) return codec.checkDelete(id, favorites);
    return this.rows.checkDelete(id, favorites);
  }

  /**
   * Deletes the row and applies the favorites choice, in one transaction, with
   * `beforeDelete` inside it.
   */
  delete(
    id: string,
    favorites: FavoritesChoice,
    beforeDelete?: (tx: DrizzleTransaction, id: string) => void
  ): Promise<ProfileDeleteResult> {
    // No await before the transaction: the service marks the profile deleted just before this
    // call and relies on reaching the transaction in the same turn.
    for (const codec of this.sql.values()) {
      if (codec.ownsRow(id)) return Promise.resolve(codec.delete(id, favorites, beforeDelete));
    }
    return this.rows.delete(id, favorites, beforeDelete);
  }

  /**
   * Every row, of any provider, as a safe summary, in the MongoDB codec's order. A SQL
   * row takes its whole summary from its own codec's read of the row, so the name, the revision
   * and the availability agree. A SQL row the second read no longer finds
   * stays as the first read gave it, `unsupported`.
   */
  async summaries(): Promise<ProfileSummary[]> {
    const rows = await this.rows.summaries();
    const sql = new Map<string, ProfileSummary>();
    for (const codec of this.sql.values()) {
      for (const [id, summary] of await codec.summaries()) sql.set(id, summary);
    }
    return rows.map((row) => (this.sql.has(row.providerId) ? (sql.get(row.id) ?? row) : row));
  }

  /** The provider a profile row names, decoding nothing. */
  providerOf(id: string): Promise<string | undefined> {
    return this.rows.providerOf(id);
  }

  /** Every row, of any provider. */
  count(): Promise<number> {
    return this.rows.count();
  }

  /** Whether any row, of any provider, has this name. */
  nameExists(name: string): Promise<boolean> {
    return this.rows.nameExists(name);
  }
}
