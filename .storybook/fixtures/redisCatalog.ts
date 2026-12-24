/**
 * The Redis sidebar's mock world: the `Sessions`
 * profile's summary, and its databases as `providerCatalog.redisListDatabases` answers them, with
 * variants for counts nobody read, a cut list and a database count the server refused.
 */
import type {
  RedisCountSource,
  RedisDatabaseItem,
  RedisDatabasePage,
  RedisPin,
  RedisServerInfo
} from '../../src/shared/providers/redis/redisCatalog';
import type { RedisDatabaseLocator } from '../../src/shared/providers/redis/redisLocator';
import { redisPinId, redisResourceRowId } from '../../src/shared/providers/redis/redisNavigation';
import { SESSIONS_REDIS } from './connections';

export const SESSIONS_REDIS_ID = SESSIONS_REDIS.id;

/**
 * `providerCatalog.redisServerInfo`: Valkey's sections, Clients refused and Modules
 * failed, as a user with `-info|clients` and a server with no modules list would answer.
 */
export const REDIS_SERVER_INFO: RedisServerInfo = {
  providerId: 'redis',
  sections: [
    {
      name: 'server',
      rows: [
        ['valkey_version', '8.0.2'],
        ['redis_mode', 'standalone'],
        ['os', 'Linux 6.8.0-49-generic x86_64'],
        ['tcp_port', '6379'],
        ['uptime_in_days', '12'],
        ['executable', '/usr/local/bin/valkey-server'],
        ['config_file', '/etc/valkey/valkey.conf']
      ],
      cut: false
    },
    {
      name: 'memory',
      rows: [
        ['used_memory_human', '3.21M'],
        ['used_memory_peak_human', '4.02M'],
        ['maxmemory_human', '0B'],
        ['maxmemory_policy', 'noeviction'],
        ['mem_fragmentation_ratio', '1.84']
      ],
      cut: false
    },
    {
      name: 'keyspace',
      rows: [
        ['db0', 'keys=24,expires=3,avg_ttl=1792000'],
        ['db1', 'keys=200000,expires=0,avg_ttl=0'],
        ['db15', 'keys=1,expires=0,avg_ttl=0']
      ],
      cut: false
    }
  ],
  denied: ['clients'],
  failed: [{ name: 'modules', error: 'ERR unknown section' }],
  observedAt: Date.UTC(2026, 9, 31, 14, 2, 11)
};

/** A user that may not run INFO at all: every section refused. */
export const REDIS_SERVER_INFO_REFUSED: RedisServerInfo = {
  providerId: 'redis',
  sections: [],
  denied: [
    'server',
    'clients',
    'memory',
    'persistence',
    'stats',
    'replication',
    'keyspace',
    'modules'
  ],
  failed: [],
  observedAt: Date.UTC(2026, 9, 31, 14, 2, 11)
};

/** The profile summary, as `providerProfiles.list` answers it. */
export const SESSIONS_REDIS_SUMMARY = {
  id: SESSIONS_REDIS_ID,
  providerId: 'redis',
  name: SESSIONS_REDIS.name,
  color: SESSIONS_REDIS.color,
  sortOrder: 12,
  configRevision: SESSIONS_REDIS.configRevision,
  availability: 'available' as const
};

const locatorOf = (database: number): RedisDatabaseLocator => ({
  version: 1,
  providerId: 'redis',
  kind: 'database',
  database
});

/** A database row's ID, which a scene opens or points at. */
export const sessionsDatabaseRow = (database: number) =>
  redisResourceRowId(SESSIONS_REDIS_ID, locatorOf(database));

function redisDatabase(
  database: number,
  keys: number,
  expires: number,
  source: RedisCountSource = 'info'
): RedisDatabaseItem {
  return {
    id: sessionsDatabaseRow(database),
    locator: locatorOf(database),
    kind: 'database',
    name: String(database),
    parentKey: 'root',
    hasChildren: true,
    metadata: { keys, expires, source }
  };
}

const AT = Date.parse('2026-10-31T09:00:00.000Z');

/** `providerCatalog.redisListDatabases`: db0 (24 keys, 3 expiring), db1 and db15, from INFO. */
export function redisListingFrom(patch: Partial<RedisDatabasePage> = {}): RedisDatabasePage {
  return {
    providerId: 'redis',
    items: [redisDatabase(0, 24, 3), redisDatabase(1, 200_000, 0), redisDatabase(15, 1, 0)],
    databases: 16,
    databasesAssumed: false,
    own: 0,
    counts: 'info',
    counted: 16,
    cut: false,
    factsKnown: true,
    observedAt: AT,
    complete: true,
    coverage: 'complete',
    listedAt: AT,
    ...patch
  };
}

/** The user may run neither INFO nor DBSIZE: the own database, with no count. */
export const REDIS_COUNTS_REFUSED = redisListingFrom({
  items: [redisDatabase(0, 0, 0, 'none')],
  counts: 'none',
  counted: 0
});

/** CONFIG is refused and the list stopped at 1,024 rows; the profile's own database is 2,000. */
export const REDIS_MANY_DATABASES = redisListingFrom({
  items: [
    ...Array.from({ length: 6 }, (_, i) => redisDatabase(i, 1_000 * (i + 1), i, 'info')),
    redisDatabase(2_000, 12, 0, 'info')
  ],
  databases: 4_096,
  databasesAssumed: true,
  own: 2_000,
  cut: true
});

const keyPin = (database: number, base64: string, displayName: string): RedisPin => {
  const locator = {
    version: 1 as const,
    providerId: 'redis' as const,
    kind: 'key' as const,
    database,
    key: { base64 }
  };
  return {
    id: redisPinId(SESSIONS_REDIS_ID, locator),
    connectionId: SESSIONS_REDIS_ID,
    providerId: 'redis',
    locator,
    displayName,
    pinnedAt: '2026-10-31T09:00:00.000Z',
    state: 'unknown'
  };
};

/** A pinned key, `session:42` in db0, as the sidecar names it. */
export const SESSIONS_REDIS_PIN = keyPin(0, 'c2Vzc2lvbjo0Mg==', 'db0 session:42');

/** A binary key in db1: `cache:` and the bytes ff fe, shown as `\xNN`. */
export const SESSIONS_REDIS_BINARY_PIN = keyPin(1, 'Y2FjaGU6//4=', 'db1 cache:\\xff\\xfe');
