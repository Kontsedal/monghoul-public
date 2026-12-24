import { describe, expect, it } from 'bun:test';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { providerColumns, providerFieldsOf } from '@sidecar/sidebar/favoriteProviderFields';

/**
 * A SQL favorite's columns and their read: the row names the request's engine, and the read decodes
 * the request by that engine's schema, so a ClickHouse draft saved as a favorite reads back as
 * itself and not as an unavailable PostgreSQL one.
 */

const CLICKHOUSE: SqlRequest = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'sql',
  database: 'events',
  schema: null,
  text: 'SELECT * FROM `events`.`hits` LIMIT 100',
  parameters: []
};
const POSTGRESQL: SqlRequest = {
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: 'sales',
  text: 'SELECT 1',
  parameters: []
};

const rowOf = (columns: ReturnType<typeof providerColumns>) => ({
  id: 'f1',
  type: 'query',
  providerId: columns.providerId,
  providerRequest: columns.providerRequest,
  providerViewState: null
});

describe('the SQL fields of a favorite', () => {
  it('each engine writes its own provider and reads its request back', () => {
    for (const request of [CLICKHOUSE, POSTGRESQL]) {
      const columns = providerColumns(request, undefined);
      expect(columns.providerId).toBe(request.providerId);
      expect(columns).toMatchObject({ code: request.text, dbName: request.database });
      expect(providerFieldsOf(rowOf(columns))).toEqual({ request });
    }
  });

  it("a request of another engine than the row's is unavailable, and an unknown engine too", () => {
    const columns = providerColumns(CLICKHOUSE, undefined);
    expect(providerFieldsOf({ ...rowOf(columns), providerId: 'postgresql' })).toEqual({
      unavailable: 'request'
    });
    // A Redis row reads Redis's schema: a SQL request there is no Redis request.
    expect(providerFieldsOf({ ...rowOf(columns), providerId: 'redis' })).toEqual({
      unavailable: 'request'
    });
    expect(providerFieldsOf({ ...rowOf(columns), providerId: 'cassandra' })).toEqual({
      unavailable: 'provider'
    });
  });
});

describe('the Redis fields of a favorite', () => {
  const REDIS = {
    version: 1 as const,
    providerId: 'redis' as const,
    kind: 'command' as const,
    database: '3',
    text: 'HGETALL "user:42"'
  };
  const redisRow = (request: unknown) => ({
    id: 'f2',
    type: 'query',
    providerId: 'redis',
    providerRequest: JSON.stringify(request),
    providerViewState: null
  });

  it('writes the mirrors and reads back the request, with no view', () => {
    const columns = providerColumns(REDIS, undefined);
    expect(columns).toEqual({
      providerId: 'redis',
      providerRequest: JSON.stringify(REDIS),
      code: 'HGETALL "user:42"',
      dbName: '3'
    });
    expect(providerFieldsOf(rowOf(columns))).toEqual({ request: REDIS });
  });

  it('a bad index, another command engine and a newer version are unavailable', () => {
    expect(providerFieldsOf(redisRow({ ...REDIS, database: '01' }))).toEqual({
      unavailable: 'request'
    });
    expect(providerFieldsOf(redisRow({ ...REDIS, providerId: 'kv-test' }))).toEqual({
      unavailable: 'request'
    });
    expect(providerFieldsOf(redisRow({ ...REDIS, version: 2 }))).toEqual({
      unavailable: 'version'
    });
  });
});
