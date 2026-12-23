/**
 * The MongoDB native features: one compile-time map from a feature's name to its typed
 * implementation. A route or MCP tool resolves its feature through `requireFeature`
 * (`providerRegistry.ts`) before any driver, worker, tunnel or file work, so another provider's
 * profile is refused first. A feature borrows its entry's operation (`FeatureContext`) and never
 * registers one. A new feature adds its member here, its implementation in `createMongoFeatures`,
 * and its name in `MONGODB_PROVIDER`.
 */
import type { ConnectionData } from '@shared/connectionTypes';
import type { MongoClient } from 'mongodb';
import type { DatabaseMapFeature } from '../../databaseMap/databaseMapFeature';
import type { TransferFeature } from '../../dataTransfer/transferFeature';
import type { ProviderFeature } from '../providerRegistry';
import type { AtlasCredentialStore } from './atlas/atlasCredentialStore';
import type { SchemaService } from './schema/schemaService';
import type { StatsService } from './schema/statsService';
import type { PreviewFeatures } from './script/previewFeature';
import type { StreamFeature } from './script/streamFeature';
import type { UsersService } from './users/usersService';

/** `mongodb.schema`: an analysis that borrows its entry's operation. */
export type MongoSchemaFeature = Pick<SchemaService, 'analyzeSchema'>;

/** `mongodb.stats`: sizes and the replica set status on the admin role. */
export type MongoStatsFeature = Pick<
  StatsService,
  'calculateDbSize' | 'calculateCollectionStats' | 'replicaSetStatus'
>;

/**
 * `mongodb.collectionAdmin`: an admin client for the profile's current
 * configuration, bound to the operation's signal and closed on every exit.
 */
export interface MongoCollectionAdminFeature {
  withClient<T>(
    connection: ConnectionData,
    signal: AbortSignal,
    run: (client: MongoClient) => Promise<T>
  ): Promise<T>;
}

/** `mongodb.preview`: the stage preview and Explain, on the runtime's pool. */
export type MongoPreviewFeature = Pick<PreviewFeatures, 'preview'>;

/** `mongodb.generated`: a write the app generated, on the runtime's pool. */
export type MongoGeneratedFeature = Pick<PreviewFeatures, 'generated'>;

/** `mongodb.stream`: a query's documents for an export, with an idempotent close. */
export type MongoStreamFeature = Pick<StreamFeature, 'open'>;

/**
 * `mongodb.monitoring`: the profile's monitoring client, which the pool refuses for a
 * configuration an edit ended.
 */
export interface MongoMonitoringFeature {
  client(connection: ConnectionData): Promise<MongoClient>;
}

/** `mongodb.users`: user and role management on the admin role. */
export type MongoUsersFeature = UsersService;

/** `mongodb.atlas`: the profile's Atlas Admin API credentials. */
export type MongoAtlasFeature = Pick<AtlasCredentialStore, 'get' | 'set' | 'clear'>;

/**
 * `mongodb.databaseMap`: the admin clients of a scan and of an added
 * relationship's check, and the reference lookup on the runtime's pool.
 */
export type MongoDatabaseMapFeature = Pick<DatabaseMapFeature, 'openClient' | 'followReference'>;

/**
 * `mongodb.transfer`: a collection export, import, generate or copy in a worker, under
 * the entry's outer operation.
 */
export type MongoTransferFeature = Pick<
  TransferFeature,
  | 'exportCollection'
  | 'importCollection'
  | 'generate'
  | 'copyCollection'
  | 'exportDatabase'
  | 'duplicateDatabase'
  | 'importDatabase'
>;

/** The MongoDB features, by name. A feature the map does not serve has no member. */
export interface MongoFeatures
  extends Partial<Record<Exclude<ProviderFeature, 'catalog'>, unknown>> {
  schema?: MongoSchemaFeature;
  stats?: MongoStatsFeature;
  collectionAdmin?: MongoCollectionAdminFeature;
  preview?: MongoPreviewFeature;
  generated?: MongoGeneratedFeature;
  stream?: MongoStreamFeature;
  monitoring?: MongoMonitoringFeature;
  users?: MongoUsersFeature;
  atlas?: MongoAtlasFeature;
  databaseMap?: MongoDatabaseMapFeature;
  transfer?: MongoTransferFeature;
}

/** The runtime's map. */
export function createMongoFeatures(features: {
  schema: MongoSchemaFeature;
  stats: MongoStatsFeature;
  collectionAdmin: MongoCollectionAdminFeature;
  preview: MongoPreviewFeature;
  generated: MongoGeneratedFeature;
  stream: MongoStreamFeature;
  monitoring: MongoMonitoringFeature;
  users: MongoUsersFeature;
  atlas: MongoAtlasFeature;
  databaseMap: MongoDatabaseMapFeature;
  transfer: MongoTransferFeature;
}): MongoFeatures {
  return { ...features };
}
