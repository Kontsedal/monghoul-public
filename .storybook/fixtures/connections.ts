/**
 * The connection tree every story starts from: three connections, because the sidebar looks
 * different for each. `Production` is an Atlas replica set with SCRAM, write protection and large
 * databases; `Staging` is the ordinary case; `localhost` has one tiny database, which catches
 * layouts that only work with long numbers.
 *
 * Sizes and counts are consistent (`storageSize` under `dataSize`, `avgDocumentSize` near `dataSize
 * / documentCount`, `indexCount` matching `indexes`), because the UI derives from them. The five
 * analysed collections carry `schema` here as well as in `connectionTree.getDbSchemas`: the editor
 * reads the procedure, the Analyze Schema modal the tree's copy.
 */

import type {
  CollectionSchema,
  CollectionSizeStats,
  ConnectionData,
  DbSizeStats
} from '@shared/connectionTypes';
import {
  type MongoProfileView,
  type ProfileView,
  toMongoProfileInput
} from '@shared/providers/mongodb/mongoProfileInput';
import { stripUriPassword } from '@shared/providers/mongodb/mongoUriEndpoint';
import type { PostgresqlProfileView } from '@shared/providers/postgresql/postgresqlProfile';
import type { ProviderChoice } from '@shared/providers/providerTypes';
import type { RedisProfileView } from '@shared/providers/redis/redisProfile';
import {
  CUSTOMERS_SCHEMA,
  DAILY_METRICS_SCHEMA,
  EVENTS_SCHEMA,
  ORDERS_SCHEMA,
  PRODUCTS_SCHEMA
} from './schemas';

const CALCULATED_AT = '2026-10-31T09:57:00.000Z';

/**
 * v1's nested tree, which the worlds keep for each connection. `ConnectionData` has no tree,
 * because the sidecar reads the catalog; `catalogFromTree.ts` answers the catalog routes from
 * this one.
 */
type Collection = {
  name: string;
  indexes?: {
    name: string;
    unique?: boolean;
    sparse?: boolean;
    expireAfterSeconds?: number;
    partialFilterExpression?: Record<string, unknown>;
    /** The planner uses no hidden index (the Explain view's unhide offer). */
    hidden?: boolean;
    key: Record<string, -1 | 1>;
    size?: number;
    accessOps?: number;
    accessSince?: string;
  }[];
  schema?: CollectionSchema;
  sizeStats?: CollectionSizeStats;
  validation?: { level: string; action: string };
};
type Database = { name: string; sizeStats?: DbSizeStats; collections: Collection[] };

/** A profile with its nested tree, as the worlds hold it. */
export type FixtureConnection = ConnectionData & { databases: Database[] };

/** Keeps the arithmetic between `documentCount`, `dataSize` and `avgDocumentSize` honest. */
function collection(
  name: string,
  documentCount: number,
  avgDocumentSize: number,
  indexes: NonNullable<Collection['indexes']>,
  extra: Partial<Collection> = {}
): Collection {
  const dataSize = documentCount * avgDocumentSize;
  const totalIndexSize = indexes.reduce((sum, index) => sum + (index.size ?? 0), 0);
  return {
    name,
    indexes,
    sizeStats: {
      dataSize,
      // WiredTiger's snappy compression lands most collections near a third of their logical
      // size; the ratio the UI prints comes straight out of these two numbers.
      storageSize: Math.round(dataSize * 0.36),
      documentCount,
      avgDocumentSize,
      totalIndexSize,
      indexCount: indexes.length,
      calculatedAt: CALCULATED_AT
    },
    ...extra
  };
}

const ID_INDEX = { name: '_id_', key: { _id: 1 as const }, unique: true };

/**
 * When the server started counting index use for `orders`, which is its last restart. `$indexStats`
 * reports the count with this date, and the index hover card says "since" it; without one, the
 * card would print a bare count with no start, which reads as a lifetime total.
 */
const ORDERS_STATS_SINCE = '2026-09-14T06:00:00.000Z';

const SHOP_COLLECTIONS: Collection[] = [
  collection(
    'orders',
    1_847_291,
    412,
    [
      { ...ID_INDEX, size: 27_262_976, accessOps: 4_128_400, accessSince: ORDERS_STATS_SINCE },
      {
        name: 'customerId_1_placedAt_-1',
        key: { customerId: 1, placedAt: -1 },
        size: 41_943_040,
        accessOps: 2_984_100,
        accessSince: ORDERS_STATS_SINCE
      },
      {
        name: 'status_1',
        key: { status: 1 },
        size: 9_437_184,
        accessOps: 812_400,
        accessSince: ORDERS_STATS_SINCE
      },
      {
        name: 'placedAt_-1',
        key: { placedAt: -1 },
        size: 22_020_096,
        accessOps: 1_204_800,
        accessSince: ORDERS_STATS_SINCE,
        expireAfterSeconds: 63_072_000
      }
    ],
    { schema: ORDERS_SCHEMA.schema }
  ),
  collection(
    'customers',
    284_119,
    604,
    [
      { ...ID_INDEX, size: 4_194_304, accessOps: 1_982_300 },
      { name: 'email_1', key: { email: 1 }, unique: true, size: 8_388_608, accessOps: 2_741_900 },
      {
        name: 'country_1_tier_1',
        key: { country: 1, tier: 1 },
        size: 3_145_728,
        accessOps: 184_200
      }
    ],
    { schema: CUSTOMERS_SCHEMA.schema }
  ),
  collection(
    'products',
    12_408,
    1_842,
    [
      { ...ID_INDEX, size: 262_144, accessOps: 8_412_900 },
      { name: 'sku_1', key: { sku: 1 }, unique: true, size: 393_216, accessOps: 3_128_400 },
      {
        name: 'category_1_price_1',
        key: { category: 1, price: 1 },
        size: 327_680,
        accessOps: 918_200
      }
    ],
    // The one collection with a validator, so the badge and the Validation Rules modal have
    // something real to show.
    { validation: { level: 'moderate', action: 'error' }, schema: PRODUCTS_SCHEMA.schema }
  ),
  collection('reviews', 96_482, 388, [
    { ...ID_INDEX, size: 1_572_864, accessOps: 284_100 },
    { name: 'productId_1', key: { productId: 1 }, size: 2_097_152, accessOps: 1_842_700 }
  ]),
  collection('sessions', 41_203, 196, [
    { ...ID_INDEX, size: 655_360, accessOps: 9_128_400 },
    {
      name: 'expiresAt_1',
      key: { expiresAt: 1 },
      expireAfterSeconds: 0,
      size: 786_432,
      accessOps: 41_200
    }
  ]),
  // No `sizeStats` at all: a collection the sidebar has not measured yet, which is what every
  // collection looks like before its first stats sync.
  { name: 'audit_log', indexes: [ID_INDEX] }
];

const ANALYTICS_COLLECTIONS: Collection[] = [
  collection(
    'events',
    24_918_402,
    218,
    [
      { ...ID_INDEX, size: 385_875_968, accessOps: 12_849_200 },
      { name: 'ts_-1', key: { ts: -1 }, size: 209_715_200, accessOps: 8_294_100 },
      {
        name: 'name_1_ts_-1',
        key: { name: 1, ts: -1 },
        size: 268_435_456,
        accessOps: 4_182_900
      }
    ],
    { schema: EVENTS_SCHEMA.schema }
  ),
  collection('daily_metrics', 3_650, 2_940, [{ ...ID_INDEX, size: 65_536, accessOps: 128_400 }], {
    schema: DAILY_METRICS_SCHEMA.schema
  }),
  collection('funnels', 184, 8_420, [{ ...ID_INDEX, size: 16_384, accessOps: 4_820 }])
];

function databaseSize(collections: Collection[], indexOverhead = 1): DbSizeStats {
  const dataSize = collections.reduce((sum, c) => sum + (c.sizeStats?.dataSize ?? 0), 0);
  const indexSize = collections.reduce((sum, c) => sum + (c.sizeStats?.totalIndexSize ?? 0), 0);
  return {
    dataSize,
    storageSize: Math.round(dataSize * 0.36),
    indexSize: Math.round(indexSize * indexOverhead),
    calculatedAt: CALCULATED_AT
  };
}

export const PRODUCTION: FixtureConnection = {
  id: 'conn-prod',
  name: 'Production',
  color: '#ef4444',
  uri: 'mongodb+srv://app_user:****@shop-prod.f8k2n.mongodb.net/?retryWrites=true&w=majority',
  authMethod: 'scram-sha-256',
  authSource: 'admin',
  username: 'app_user',
  savePassword: true,
  connectionType: 'replica-set',
  replicaSetName: 'atlas-shop-prod-shard-0',
  readPreference: 'primaryPreferred',
  serverVersion: '7.0.14',
  resultCap: 1000,
  autoExplain: true,
  sslConfig: { enabled: true, allowInvalidCertificates: false },
  /**
   * On, and scoped rather than blanket. A blanket rule tells you nothing about how the UI reads
   * when only PART of a connection is protected — which is the case that produces a per-row
   * badge instead of a per-connection one.
   */
  writeProtection: {
    enabled: true,
    protectedDatabases: ['analytics'],
    protectedCollections: ['shop.orders', 'shop.customers']
  },
  databases: [
    {
      name: 'shop',
      sizeStats: databaseSize(SHOP_COLLECTIONS),
      collections: SHOP_COLLECTIONS
    },
    {
      name: 'analytics',
      sizeStats: databaseSize(ANALYTICS_COLLECTIONS),
      collections: ANALYTICS_COLLECTIONS
    },
    {
      name: 'admin',
      collections: [{ name: 'system.version', indexes: [ID_INDEX] }]
    }
  ]
};

const STAGING_SHOP: Collection[] = [
  collection('orders', 8_412, 398, [
    { ...ID_INDEX, size: 131_072, accessOps: 8_420 },
    // Hidden on Staging, so an Explain there offers to unhide it.
    { name: 'status_1', key: { status: 1 }, hidden: true, size: 49_152, accessOps: 1_284 }
  ]),
  collection('customers', 1_204, 588, [{ ...ID_INDEX, size: 32_768, accessOps: 4_180 }]),
  collection('products', 842, 1_760, [{ ...ID_INDEX, size: 20_480, accessOps: 12_400 }])
];

export const STAGING: FixtureConnection = {
  id: 'conn-staging',
  name: 'Staging',
  color: '#f59e0b',
  uri: 'mongodb://qa:****@staging-a.internal:27017,staging-b.internal:27017/?replicaSet=rs-staging',
  authMethod: 'scram-sha-256',
  authSource: 'admin',
  username: 'qa',
  connectionType: 'replica-set',
  replicaSetName: 'rs-staging',
  serverVersion: '7.0.14',
  writeProtection: { enabled: false, protectedDatabases: [], protectedCollections: [] },
  databases: [
    { name: 'shop', sizeStats: databaseSize(STAGING_SHOP), collections: STAGING_SHOP },
    {
      name: 'jobs',
      collections: [
        collection('queue', 342, 512, [{ ...ID_INDEX, size: 16_384, accessOps: 92_400 }]),
        collection('dead_letter', 17, 1_204, [{ ...ID_INDEX, size: 4_096, accessOps: 84 }])
      ]
    }
  ]
};

export const LOCALHOST: FixtureConnection = {
  id: 'conn-local',
  name: 'localhost',
  color: '#22c55e',
  uri: 'mongodb://localhost:27017',
  authMethod: 'none',
  connectionMode: 'form',
  host: 'localhost',
  port: 27017,
  connectionType: 'direct',
  serverVersion: '8.0.4',
  writeProtection: { enabled: false, protectedDatabases: [], protectedCollections: [] },
  databases: [
    {
      name: 'playground',
      collections: [collection('scratch', 12, 284, [{ ...ID_INDEX, size: 4_096, accessOps: 42 }])]
    }
  ]
};

/**
 * Production, reached through a jump host.
 *
 * A separate fixture rather than SSH switched on in `PRODUCTION`, because turning it on there
 * would put a tunnel into every scene that shows a connection, and most of them are not about one.
 * This exists so the SSH guide can show the form it is describing: the dialog's General tab is the
 * one screen that does NOT contain a tunnel.
 */
export const PRODUCTION_VIA_BASTION: FixtureConnection = {
  ...PRODUCTION,
  id: 'conn-prod-ssh',
  name: 'Production via bastion',
  uri: 'mongodb://app_user:****@10.0.4.17:27017/?authSource=admin',
  connectionType: 'direct',
  sshConfig: {
    enabled: true,
    host: 'bastion.internal.example.com',
    port: 22,
    username: 'deploy',
    authMethod: 'privateKey',
    privateKeyPath: '~/.ssh/id_ed25519'
  }
};

export const CONNECTIONS: FixtureConnection[] = [PRODUCTION, STAGING, LOCALHOST];

/** Production and Staging are connected; localhost has never been opened this session. */
export const CONNECTION_STATUSES: Record<string, 'online' | 'offline'> = {
  'conn-prod': 'online',
  'conn-staging': 'online',
  'conn-local': 'offline'
};

/**
 * A fixture as `providerProfiles.get` answers it: the configuration with no
 * secret value, and each secret's presence. A fixture that names a database user, or an SSH hop
 * that signs in with a password, has its password stored, as a saved profile of that shape would.
 */
export function profileViewOf(connection: ConnectionData): MongoProfileView {
  const { secrets: _values, ...profile } = toMongoProfileInput(connection);
  const { uri, password } = stripUriPassword(connection.uri);
  const credentials = ['username-password', 'scram-sha-1', 'scram-sha-256', 'ldap'];
  const ssh = connection.sshConfig;
  return {
    id: connection.id,
    providerId: 'mongodb',
    availability: 'available',
    configRevision: connection.configRevision ?? 1,
    profile: { ...profile, native: { ...profile.native, uri } },
    secrets: {
      password:
        password !== undefined || credentials.includes(connection.authMethod ?? '')
          ? 'stored'
          : 'none',
      sshPassword: ssh?.enabled && ssh.authMethod === 'password' ? 'stored' : 'none',
      x509CertificatePassphrase: connection.x509CertificatePassphrase ? 'stored' : 'none',
      awsSecretAccessKey: connection.awsSecretAccessKey ? 'stored' : 'none',
      awsSessionToken: connection.awsSessionToken ? 'stored' : 'none'
    },
    sshHostKey: ssh?.hostKey ?? null,
    serverVersion: connection.serverVersion ?? null
  };
}

/** The connections each `profileRoutesOf` answer serves, for the catalog routes' tree. */
const servedConnections = new WeakMap<object, ConnectionData[]>();

/**
 * The two safe profile routes a world serves for these connections:
 * `providerProfiles.list` and `providerProfiles.get`. The renderer reads profiles only through
 * them; the catalog routes read the same connections' nested tree (`connectionsServedBy`).
 */
export function profileRoutesOf(connections: ConnectionData[]) {
  const get = (input: { connectionId: string }) => {
    const connection = connections.find((c) => c.id === input.connectionId);
    if (!connection) throw new Error(`Connection ${input.connectionId} not found`);
    return profileViewOf(connection);
  };
  servedConnections.set(get, connections);
  return {
    'providerProfiles.list': connections.map((connection, sortOrder) => ({
      id: connection.id,
      providerId: 'mongodb',
      name: connection.name,
      color: connection.color ?? null,
      sortOrder,
      configRevision: connection.configRevision ?? 1,
      availability: 'available' as const
    })),
    'providerProfiles.get': get
  };
}

/**
 * `profileRoutesOf`, plus saved profiles of other engines: each with its `providerProfiles.list`
 * summary and its `providerProfiles.get` view. The `get` stays registered for the MongoDB
 * connections, so the catalog routes still list their databases. A world that wraps the `get` of
 * `profileRoutesOf` in a function of its own loses that, and an expanded MongoDB connection then
 * shows no database.
 */
export function mixedProfileRoutes<Summary extends { id: string }>(
  connections: ConnectionData[],
  others: { summary: Summary; view: ProfileView }[]
) {
  const mongodb = profileRoutesOf(connections);
  const get = (input: { connectionId: string }): ProfileView =>
    others.find((other) => other.summary.id === input.connectionId)?.view ??
    mongodb['providerProfiles.get'](input);
  servedConnections.set(get, connections);
  return {
    'providerProfiles.list': [
      ...mongodb['providerProfiles.list'],
      ...others.map((other) => other.summary)
    ],
    'providerProfiles.get': get
  };
}

/** The connections a world's `providerProfiles.get` answer serves; none for another answer. */
export function connectionsServedBy(get: unknown): ConnectionData[] {
  return (typeof get === 'function' && servedConnections.get(get)) || [];
}

/**
 * The engines a build registers, as `providerProfiles.providers` answers. The
 * world answers the release build's list; a PostgreSQL scene answers both, as a development
 * build does.
 */
export const MONGODB_ONLY: ProviderChoice[] = [{ id: 'mongodb', displayName: 'MongoDB' }];
export const MONGODB_AND_POSTGRESQL: ProviderChoice[] = [
  ...MONGODB_ONLY,
  { id: 'postgresql', displayName: 'PostgreSQL' }
];
/** Every engine a development build registers: their scenes answer it. */
export const ALL_ENGINES: ProviderChoice[] = [
  ...MONGODB_AND_POSTGRESQL,
  { id: 'clickhouse', displayName: 'ClickHouse' },
  { id: 'sqlite', displayName: 'SQLite' },
  { id: 'redis', displayName: 'Redis' }
];

/**
 * A saved Redis profile as `providerProfiles.get` answers it: TLS with
 * the system CAs, the ACL user `app`, a stored password, and an SSH tunnel with a recorded key.
 */
export const SESSIONS_REDIS: RedisProfileView = {
  id: 'conn-sessions-redis',
  providerId: 'redis',
  availability: 'available',
  configRevision: 2,
  name: 'Sessions',
  color: '#ef4444',
  config: {
    version: 1,
    host: 'cache.internal',
    port: 6380,
    database: 0,
    username: 'app',
    tls: { mode: 'verify-system' },
    ssh: {
      host: 'bastion.internal',
      port: 22,
      username: 'deploy',
      authMethod: 'privateKey',
      privateKeyPath: '~/.ssh/id_ed25519',
      hostKey: {
        keyType: 'ssh-ed25519',
        sha256: 'SHA256:4Wg2Zk2tqPZ0lI1u1vM0V3g5c6YzT9bYc1n0QxQe8kQ'
      }
    },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    accessMode: 'read-write',
    keySeparator: ':',
    scanCount: 500,
    databaseFilter: 'with-keys'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};

/**
 * A saved PostgreSQL profile as `providerProfiles.get` answers it: verify-full
 * TLS with a CA file, a stored password and read-only access.
 */
export const ANALYTICS_POSTGRESQL: PostgresqlProfileView = {
  id: 'conn-analytics',
  providerId: 'postgresql',
  availability: 'available',
  configRevision: 4,
  name: 'Analytics',
  color: '#3b82f6',
  config: {
    version: 1,
    host: 'analytics.db.internal',
    port: 5432,
    database: 'warehouse',
    username: 'analyst',
    tls: { mode: 'verify-full', caPath: '/etc/ssl/analytics-ca.crt' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};
