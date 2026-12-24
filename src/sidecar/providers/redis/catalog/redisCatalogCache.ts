/**
 * The Redis catalog cache: the SQL catalog cache
 * (`sql/catalog/sqlCatalogCache.ts`) with Redis's provider and its databases. It holds databases only,
 * never keys: a key list is a scan's, and the client keeps it. A database's parent is the
 * server (`root`). Redis has no OID, so each row keeps `0` and the cached order is the name's
 * bytes; the page sorts by index.
 */
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import type {
  RedisCountSource,
  RedisDatabaseItem,
  RedisDatabaseMetadata
} from '@shared/providers/redis/redisCatalog';
import type { DrizzleDB } from '../../../platform/storage/database';
import { SqlCatalogCache, type SqlCatalogEngine } from '../../sql/catalog/sqlCatalogCache';
import { redisLocatorSchema } from './redisLocator';

const COUNT_SOURCES: readonly RedisCountSource[] = ['info', 'dbsize', 'none'];

/**
 * A stored database's counts. The catalog wrote them, so each field is there; a row an older or a
 * damaged store holds reads as no count, which the tree shows as 0 keys that nobody read.
 */
export function redisMetadataOf(stored: unknown): RedisDatabaseMetadata {
  const fields: Readonly<Record<string, unknown>> =
    stored !== null && typeof stored === 'object' ? { ...stored } : {};
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const source = COUNT_SOURCES.find((name) => name === fields['source']);
  return source === undefined
    ? { keys: 0, expires: 0, source: 'none' }
    : { keys: count(fields['keys']), expires: count(fields['expires']), source };
}

const REDIS_CATALOG: SqlCatalogEngine<RedisDatabaseItem> = {
  providerId: REDIS_PROVIDER_ID,
  itemOf: (row) => {
    const locator = redisLocatorSchema.parse(row.locator);
    if (locator.kind !== 'database') throw new Error('A Redis cache row is a database');
    return {
      id: row.id,
      locator,
      kind: 'database',
      name: row.name,
      parentKey: 'root',
      hasChildren: true,
      metadata: redisMetadataOf(row.metadata)
    };
  }
};

export class RedisCatalogCache extends SqlCatalogCache<RedisDatabaseItem> {
  constructor(db: DrizzleDB, now: () => number = Date.now) {
    super(REDIS_CATALOG, db, now);
  }
}
