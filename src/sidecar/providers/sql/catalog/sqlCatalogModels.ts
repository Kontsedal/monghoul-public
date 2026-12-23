/**
 * The SQL engines' catalog caches and ClickHouse's and SQLite's pins over one store, and Redis's database cache, as the
 * app and the test app build them for the runtime. PostgreSQL's pins are built apart: the sidebar
 * services read them too.
 */
import type { DrizzleDB } from '../../../platform/storage/database';
import { ClickhouseCatalogCache } from '../../clickhouse/catalog/clickhouseCatalogCache';
import { ClickhousePinsRepository } from '../../clickhouse/catalog/clickhousePinsRepository';
import { PostgresqlCatalogCache } from '../../postgresql/contract/postgresqlCatalogCache';
import { RedisCatalogCache } from '../../redis/catalog/redisCatalogCache';
import { RedisPinsRepository } from '../../redis/catalog/redisPinsRepository';
import { SqliteCatalogCache } from '../../sqlite/catalog/sqliteCatalogCache';
import { SqlitePinsRepository } from '../../sqlite/catalog/sqlitePinsRepository';
import { SqlDescriptionStore } from './sqlDescriptionStore';

export function sqlCatalogModels(db: DrizzleDB): {
  postgresqlCatalogCache: PostgresqlCatalogCache;
  clickhouseCatalogCache: ClickhouseCatalogCache;
  clickhousePins: ClickhousePinsRepository;
  sqliteCatalogCache: SqliteCatalogCache;
  sqlitePins: SqlitePinsRepository;
  redisCatalogCache: RedisCatalogCache;
  redisPins: RedisPinsRepository;
  descriptions: SqlDescriptionStore;
} {
  return {
    postgresqlCatalogCache: new PostgresqlCatalogCache(db),
    clickhouseCatalogCache: new ClickhouseCatalogCache(db),
    clickhousePins: new ClickhousePinsRepository(db),
    sqliteCatalogCache: new SqliteCatalogCache(db),
    sqlitePins: new SqlitePinsRepository(db),
    redisCatalogCache: new RedisCatalogCache(db),
    redisPins: new RedisPinsRepository(db),
    descriptions: new SqlDescriptionStore(db)
  };
}
