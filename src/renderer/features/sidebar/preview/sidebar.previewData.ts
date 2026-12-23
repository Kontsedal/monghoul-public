import type { DbSchemas } from '@renderer/data/queries/connections/connectionTree';
import { decodeTreeId } from '@renderer/utils/treeIds';
import type { CollectionSizeStats, DbSizeStats } from '@shared/connectionTypes';
import type {
  MongoCatalogIndex,
  MongoDescriptionsPage
} from '@shared/providers/mongodb/mongoCatalog';
import { countSinceAnalysis } from '@shared/schemaSummary';
import { isCollectionId, parseCollectionChildId } from '@shared/tree/treeChildIds';
import type { TreeCollection } from '../providerTrees/mongodb/sidebar.catalog';
import type { PreviewData } from './sidebar.previewTypes';

/**
 * What the hover card over a sidebar row shows, derived from the tree's rows and their catalog
 * details. A visible row sits in an open list, so its details are the
 * list's descriptions. Two cards need a read of their own, which the caller passes in
 * (`PreviewReads`): a connection's totals come from its databases' descriptions, and a schema
 * row's fields from `getDbSchemas`.
 *
 * `isPreviewableNode` and `buildPreviewData` answer the same question at two moments — whether a
 * row has a card, and what is on it — so they are one module: a row the bridge starts a hover
 * timer for and then finds no data for is a card that flashes empty.
 */

type PreviewConnectionData = {
  id: string;
  name: string;
  uri: string;
  databases: {
    name: string;
    collections?: {
      name: string;
      schema?: TreeCollection['schema'];
      indexes?: MongoCatalogIndex[];
      validation?: TreeCollection['validation'];
      sizeStats?: CollectionSizeStats | undefined;
    }[];
    sizeStats?: DbSizeStats | undefined;
    /** How many collections the cache holds for the database (its description). */
    collectionCount?: number;
  }[];
  serverVersion?: string;
  authMethod?: string;
  connectionType?: string;
  replicaSetName?: string;
  readPreference?: string;
  sshConfig?: { enabled?: boolean };
  sslConfig?: { enabled?: boolean };
  resultCap?: number;
  timeout?: number;
  /** The timeout row's label when the form names it otherwise; `Timeout` by default. */
  timeoutLabel?: string;
  autoExplain?: boolean;
  writeProtection?: {
    enabled: boolean;
    protectedDatabases?: string[];
    protectedCollections?: string[];
  };
};

/** The hover card's own reads: the hovered connection's databases and the schema row's fields. */
export interface PreviewReads {
  connectionDetails?: MongoDescriptionsPage;
  dbSchemas?: DbSchemas;
}

export type HoveredNode = {
  itemId: string;
  rect: DOMRect;
} | null;

export type { PreviewData } from './sidebar.previewTypes';

export function isPreviewableNode(itemId: string): boolean {
  if (itemId.startsWith('connection:')) return true;
  // A PostgreSQL, ClickHouse, SQLite or Redis catalog row: `sidebar.postgresqlPreview.ts`,
  // `sidebar.clickhousePreview.ts`, `sidebar.sqlitePreview.ts`, `sidebar.redisPreview.ts`.
  if (itemId.startsWith('pr:')) return true;
  if (itemId.startsWith('db:')) return true;
  if (isCollectionId(itemId)) return true;
  const child = parseCollectionChildId(itemId);
  return child !== undefined && child.kind !== 'validation';
}

/**
 * The hover card's payload for whichever node the pointer is on. Note the `|| undefined` on the two
 * connection totals: a zero total renders as "unknown", not as "0 B".
 */
export function buildPreviewData(
  hoveredNode: HoveredNode,
  connections: PreviewConnectionData[],
  connectionStatuses: Record<string, 'online' | 'offline'> = {},
  reads: PreviewReads = {}
): PreviewData {
  if (!hoveredNode) return null;
  const { itemId } = hoveredNode;
  const child = parseCollectionChildId(itemId);

  if (child?.kind === 'indexes') {
    const [connectionId, dbName, collectionName] = decodeTreeId(child.collectionId, 'collection');
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    const collection = database?.collections?.find((c) => c.name === collectionName);
    if (!collection) return null;
    return {
      type: 'indexes',
      data: {
        collectionName: collectionName!,
        dbName: dbName!,
        connectionName: connection?.name || '',
        indexes: collection.indexes || [],
        totalIndexSize: collection.sizeStats?.totalIndexSize
      }
    };
  }

  if (child?.kind === 'schema') {
    const [connectionId, dbName, collectionName] = decodeTreeId(child.collectionId, 'collection');
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    const collection = database?.collections?.find((c) => c.name === collectionName);
    // The fields are not in the tree's details: they come from `getDbSchemas`, and the card
    // waits for that read.
    const stored = reads.dbSchemas?.find(
      (entry) => entry.collectionName === collectionName
    )?.schema;
    if (!collection?.schema || !stored) return null;
    return {
      type: 'schema',
      data: {
        collectionName: collectionName!,
        dbName: dbName!,
        connectionName: connection?.name || '',
        sampleSize: stored.sampleSize,
        analyzedAt: stored.analyzedAt,
        fields: stored.fields || [],
        documentCount: stored.documentCount,
        changedAt: stored.changedAt,
        indexes: collection.indexes?.map((index) => ({ keys: index.key })),
        currentDocumentCount: countSinceAnalysis(stored, collection.sizeStats)
      }
    };
  }

  if (child?.kind === 'index') {
    const [connectionId, dbName, collectionName] = decodeTreeId(child.collectionId, 'collection');
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    const collection = database?.collections?.find((c) => c.name === collectionName);
    const index = collection?.indexes?.find((i) => (i.name || '') === child.indexName);
    if (!index) return null;
    return {
      type: 'index',
      data: {
        indexName: index.name || '',
        collectionName: collectionName!,
        dbName: dbName!,
        connectionName: connection?.name || '',
        key: index.key,
        unique: index.unique,
        sparse: index.sparse,
        partialFilterExpression: index.partialFilterExpression,
        expireAfterSeconds: index.expireAfterSeconds,
        size: index.size,
        accessOps: index.accessOps,
        accessSince: index.accessSince
      }
    };
  }

  if (isCollectionId(itemId)) {
    const decoded = decodeTreeId(itemId, 'collection');
    if (decoded.length < 3) return null;
    const [connectionId, dbName, collectionName] = decoded;
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    const collection = database?.collections?.find((c) => c.name === collectionName);
    if (!collection) return null;
    const wp = connection?.writeProtection;
    const wpEnabled = wp?.enabled === true;
    const wpDbs = wp?.protectedDatabases;
    const wpColls = wp?.protectedCollections;
    const wpAll = wpEnabled && !wpDbs?.length && !wpColls?.length;
    return {
      type: 'collection',
      data: {
        collectionName: collectionName!,
        connectionName: connection?.name || '',
        dbName: dbName!,
        documentCount: collection.sizeStats?.documentCount,
        dataSize: collection.sizeStats?.dataSize,
        storageSize: collection.sizeStats?.storageSize,
        avgDocumentSize: collection.sizeStats?.avgDocumentSize,
        totalIndexSize: collection.sizeStats?.totalIndexSize,
        schema: collection.schema,
        indexCount: collection.indexes?.length,
        validation: collection.validation,
        writeProtected:
          wpAll ||
          (wpEnabled && wpDbs?.includes(dbName!)) ||
          (wpEnabled && wpColls?.includes(collectionName!)) ||
          false
      }
    };
  }

  if (itemId.startsWith('db:')) {
    const [connectionId, dbName] = decodeTreeId(itemId, 'db');
    const connection = connections.find((c) => c.id === connectionId);
    const database = connection?.databases.find((db) => db.name === dbName);
    if (!database) return null;
    const wp = connection?.writeProtection;
    const wpEnabled = wp?.enabled === true;
    const wpDbs = wp?.protectedDatabases;
    const wpColls = wp?.protectedCollections;
    const wpAll = wpEnabled && !wpDbs?.length && !wpColls?.length;
    return {
      type: 'database',
      data: {
        dbName: dbName!,
        connectionName: connection?.name || '',
        collectionCount: database.collectionCount ?? database.collections?.length ?? 0,
        dataSize: database.sizeStats?.dataSize,
        storageSize: database.sizeStats?.storageSize,
        indexSize: database.sizeStats?.indexSize,
        calculatedAt: database.sizeStats?.calculatedAt,
        writeProtected: wpAll || (wpEnabled && wpDbs?.includes(dbName!)) || false
      }
    };
  }

  if (itemId.startsWith('connection:')) {
    const connectionId = itemId.replace('connection:', '');
    const connection = connections.find((c) => c.id === connectionId);
    if (!connection) return null;
    const host = connection.uri
      .replace(/^mongodb(\+srv)?:\/\//, '')
      .replace(/^[^@]*@/, '')
      .replace(/\/.*$/, '');
    // The connection's databases as their descriptions give them, also for a closed row; the
    // tree's rows until that read lands.
    const databases = reads.connectionDetails
      ? reads.connectionDetails.items.flatMap((d) =>
          d.kind === 'database'
            ? [{ collectionCount: d.collectionCount, sizeStats: d.stats ?? undefined }]
            : []
        )
      : connection.databases.map((db) => ({
          collectionCount: db.collectionCount ?? db.collections?.length ?? 0,
          sizeStats: db.sizeStats
        }));
    const totalCollections = databases.reduce((sum, db) => sum + db.collectionCount, 0);
    const totalDataSize = databases.reduce((sum, db) => sum + (db.sizeStats?.dataSize ?? 0), 0);
    const totalStorageSize = databases.reduce(
      (sum, db) => sum + (db.sizeStats?.storageSize ?? 0),
      0
    );
    return {
      type: 'connection',
      data: {
        connectionName: connection.name,
        engine: 'MongoDB',
        host,
        databaseCount: databases.length,
        totalCollections,
        totalDataSize: totalDataSize || undefined,
        totalStorageSize: totalStorageSize || undefined,
        serverVersion: connection.serverVersion,
        authMethod: connection.authMethod,
        connectionType: connection.connectionType,
        replicaSetName: connection.replicaSetName,
        readPreference: connection.readPreference,
        sshEnabled: connection.sshConfig?.enabled,
        sslEnabled: connection.sslConfig?.enabled,
        resultCap: connection.resultCap,
        timeout: connection.timeout,
        autoExplain: connection.autoExplain,
        writeProtection: connection.writeProtection,
        isOnline: connectionStatuses[connectionId] === 'online'
      }
    };
  }

  return null;
}

/**
 * The profile rows every non-MongoDB connection card draws, in one order, so the cards look the
 * same on every engine: the access mode, the user where the engine has users, and Write
 * protection when it is on, as MongoDB's card shows it.
 */
export function profileCardRows(
  config: { accessMode: 'read-only' | 'read-write'; username?: string },
  settings: { writeProtection: boolean },
  /** The user an empty name means, such as Redis's `default`; none shows no row. */
  defaultUser?: string
): {
  extraRows: { label: string; value: string }[];
  writeProtection?: { enabled: true };
} {
  const user = config.username === undefined ? undefined : config.username || defaultUser;
  return {
    extraRows: [
      { label: 'Access', value: config.accessMode === 'read-only' ? 'Read-only' : 'Read/write' },
      ...(user ? [{ label: 'User', value: user }] : [])
    ],
    ...(settings.writeProtection ? { writeProtection: { enabled: true as const } } : {})
  };
}
