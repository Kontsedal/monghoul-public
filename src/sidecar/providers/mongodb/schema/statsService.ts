import type { MongoClient } from 'mongodb';
import type {
  CollectionSizeStats,
  ConnectionData,
  DbSizeStats
} from '../../../connections/connectionsModel';
import { logger } from '../../../platform/logger';
import { StaleProfileRevisionError } from '../../providerUnavailable';
import type { MongoCatalogModel } from '../catalog/mongoCatalogModel';
import { type AdminClients, withAdminClient } from '../client/adminClients';
import { collectionSizeStats } from '../client/driverResponse';

type ReplicaSetMember = {
  name: string;
  health: number;
  state: number;
  stateStr: string;
  self?: boolean;
};

export type ReplicaSetStatus = { setName: string; members: ReplicaSetMember[] } | null;

/**
 * The `stats` feature: the database and collection sizes and the
 * replica set status. Each read opens its own client through the admin role, for the configuration
 * the caller read. It takes the caller's signal, so a Cancel, a disconnect, a delete or an edit of
 * the client stops it. Some driver calls take no `signal` option (`db.stats()`). For those, the
 * admin role closes the client on the abort, and the command in flight rejects.
 */
export class StatsService {
  private readonly catalogModel: MongoCatalogModel;
  private readonly adminClients: AdminClients;

  constructor(catalogModel: MongoCatalogModel, adminClients: AdminClients) {
    this.catalogModel = catalogModel;
    this.adminClients = adminClients;
  }

  private withClient<T>(
    connection: ConnectionData,
    signal: AbortSignal,
    run: (client: MongoClient) => Promise<T>
  ): Promise<T> {
    return withAdminClient(this.adminClients, connection, signal, run);
  }

  async calculateDbSize(
    connection: ConnectionData,
    dbName: string,
    signal: AbortSignal
  ): Promise<DbSizeStats> {
    logger.debug({ connectionId: connection.id, dbName }, 'Calculating database size');
    return this.withClient(connection, signal, async (client) => {
      const stats = await client.db(dbName).stats();
      const sizeStats: DbSizeStats = {
        dataSize: stats['dataSize'] || 0,
        storageSize: stats['storageSize'] || 0,
        indexSize: stats['indexSize'] || 0,
        calculatedAt: new Date().toISOString()
      };
      signal.throwIfAborted();
      await this.catalogModel.setDbSizeStats({ connectionId: connection.id, dbName, sizeStats });
      return sizeStats;
    });
  }

  async calculateCollectionStats(
    connection: ConnectionData,
    dbName: string,
    collectionName: string,
    signal: AbortSignal
  ): Promise<CollectionSizeStats> {
    logger.debug(
      { connectionId: connection.id, dbName, collectionName },
      'Calculating collection stats'
    );
    return this.withClient(connection, signal, async (client) => {
      const db = client.db(dbName);
      const collections = await db.listCollections({ name: collectionName }, { signal }).toArray();
      if (collections.length === 0) {
        // A collection that does not exist has empty stats.
        return {
          dataSize: 0,
          storageSize: 0,
          documentCount: 0,
          avgDocumentSize: 0,
          totalIndexSize: 0,
          indexCount: 0,
          calculatedAt: new Date().toISOString()
        };
      }

      // The collStats command returns single-node logical sizes. $collStats can report the
      // combined replica sizes on some deployments.
      const reply = await db.command({ collStats: collectionName }, { signal });

      // collStats is deprecated from MongoDB 6.2 and its reply is not identical across versions
      // or Atlas tiers. `collectionSizeStats` logs each missing field, so a zero in the size
      // column is not silent.
      const sizeStats = collectionSizeStats(reply, collectionName);
      signal.throwIfAborted();
      await this.catalogModel.setCollectionSizeStats({
        connectionId: connection.id,
        dbName,
        collectionName,
        sizeStats
      });
      return sizeStats;
    });
  }

  /**
   * The replica set's name and members, or null when the server is not a replica set or the user
   * may not read the status.
   */
  async replicaSetStatus(
    connection: ConnectionData,
    signal: AbortSignal
  ): Promise<ReplicaSetStatus> {
    try {
      return await this.withClient(connection, signal, async (client) => {
        const status = await client.db('admin').command({ replSetGetStatus: 1 }, { signal });
        if (!status?.['set'] || !status['members']) return null;
        return {
          setName: status['set'],
          members: status['members'].map((member: ReplicaSetMember) => ({
            name: member.name,
            health: member.health,
            state: member.state,
            stateStr: member.stateStr,
            self: member.self
          }))
        };
      });
    } catch (error) {
      // A stop and a configuration an edit ended are the caller's to hear; anything else (not a
      // replica set, no permission to read the status, a server that does not answer) reads as
      // no replica set.
      if (signal.aborted || error instanceof StaleProfileRevisionError) throw error;
      return null;
    }
  }
}
