import { describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { SqliteConfig } from '@shared/providers/sqlite/sqliteConfig';
import { clickhouseConfigSchema } from '@sidecar/providers/clickhouse/clickhouseConfigSchema';
import { postgresqlConfigSchema } from '@sidecar/providers/postgresql/contract/postgresqlConfigSchema';
import { redisConfigSchema } from '@sidecar/providers/redis/redisConfigSchema';
import { REDIS_PROFILE_KEYS } from '@sidecar/providers/redis/redisProfilesRepository';
import { SQL_PROFILE_KEYS } from '@sidecar/providers/sql/profile/sqlProfileWrites';
import {
  sqliteConfigInputSchema,
  sqliteConfigSchema
} from '@sidecar/providers/sqlite/sqliteConfigSchema';

/**
 * The Stage edits setting of a connection: PostgreSQL, SQLite and Redis take an optional boolean,
 * absent means on, and ClickHouse refuses the key, because its edits always stage. The setting is
 * a `view` key of each engine, so a save that changes only it writes the row and keeps the
 * revision (the codec's cases are in `sqlProfileCodec.unit.test.ts`).
 */

const POSTGRESQL: PostgresqlConfig = {
  version: 1,
  host: 'db.example.com',
  port: 5432,
  database: 'shop',
  username: 'app',
  tls: { mode: 'verify-full' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1_000,
  accessMode: 'read-write'
};

const SQLITE: SqliteConfig = {
  version: 1,
  path: 'C:/data/shop.db',
  queryTimeoutMs: 30_000,
  resultCap: 1_000,
  accessMode: 'read-write'
};

const REDIS: RedisConfig = {
  version: 1,
  host: 'cache.example.com',
  port: 6379,
  database: 0,
  username: '',
  tls: { mode: 'disable' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  accessMode: 'read-write',
  keySeparator: ':',
  scanCount: 500,
  databaseFilter: 'with-keys'
};

const CLICKHOUSE: ClickhouseConfig = {
  version: 1,
  host: 'db.example.com',
  port: 8443,
  database: 'default',
  username: 'default',
  tls: { mode: 'verify-system' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-only'
};

const { path: _path, ...SQLITE_INPUT } = SQLITE;

const ENGINES = [
  ['PostgreSQL', postgresqlConfigSchema, POSTGRESQL],
  ['SQLite', sqliteConfigSchema, SQLITE],
  ['SQLite input', sqliteConfigInputSchema, SQLITE_INPUT],
  ['Redis', redisConfigSchema, REDIS]
] as const;

describe('the stageEdits key of the config schemas', () => {
  for (const [name, schema, config] of ENGINES) {
    it(`${name} takes it absent, true and false, and nothing else`, () => {
      expect(schema.parse(config)).toEqual(config as never);
      expect(schema.parse({ ...config, stageEdits: true })).toEqual({
        ...config,
        stageEdits: true
      } as never);
      expect(schema.parse({ ...config, stageEdits: false })).toEqual({
        ...config,
        stageEdits: false
      } as never);
      expect(schema.safeParse({ ...config, stageEdits: 'off' }).success).toBe(false);
      expect(schema.safeParse({ ...config, stageEdits: null }).success).toBe(false);
    });
  }

  it('ClickHouse refuses it, in any value: its edits always stage', () => {
    expect(clickhouseConfigSchema.safeParse(CLICKHOUSE).success).toBe(true);
    for (const stageEdits of [true, false]) {
      expect(clickhouseConfigSchema.safeParse({ ...CLICKHOUSE, stageEdits }).success).toBe(false);
    }
  });
});

describe('the stageEdits key of the profile keys', () => {
  it('is a view key by meaning, and no policy or client key, for a SQL engine', () => {
    const off = { ...POSTGRESQL, stageEdits: false };
    expect(SQL_PROFILE_KEYS.view(POSTGRESQL)).toEqual({ stageEdits: true });
    expect(SQL_PROFILE_KEYS.view({ ...POSTGRESQL, stageEdits: true })).toEqual({
      stageEdits: true
    });
    expect(SQL_PROFILE_KEYS.view(off)).toEqual({ stageEdits: false });
    expect(SQL_PROFILE_KEYS.policy(off)).toEqual(SQL_PROFILE_KEYS.policy(POSTGRESQL));
    expect(SQL_PROFILE_KEYS.client(off)).toEqual(SQL_PROFILE_KEYS.client(POSTGRESQL));
  });

  it('is a view key of Redis too', () => {
    const off = { ...REDIS, stageEdits: false };
    expect(REDIS_PROFILE_KEYS.view(REDIS)).toEqual({ stageEdits: true });
    expect(REDIS_PROFILE_KEYS.view(off)).toEqual({ stageEdits: false });
    expect(REDIS_PROFILE_KEYS.policy(off)).toEqual(REDIS_PROFILE_KEYS.policy(REDIS));
    expect(REDIS_PROFILE_KEYS.client(off)).toEqual(REDIS_PROFILE_KEYS.client(REDIS));
  });
});
