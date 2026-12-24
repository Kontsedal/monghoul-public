/**
 * The pin procedures of the providerCatalog router: pin, unpin and the list of pins.
 * `providerCatalog.ts` merges them in.
 */
import type { ClickhousePin } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { PostgresqlPin } from '@shared/providers/postgresql/postgresqlPin';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { RedisPin } from '@shared/providers/redis/redisCatalog';
import type { SqlitePin } from '@shared/providers/sqlite/sqliteCatalog';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { broadcastEvent } from '../../platform/eventBus';
import { procedure } from '../../trpc';
import { clickhouseLocatorSchema } from '../clickhouse/catalog/clickhouseLocator';
import { postgresqlLocatorSchema } from '../postgresql/contract/postgresqlLocator';
import { mongoLocatorSchema } from './catalogSchema';
import type { ProviderPin, ProviderPinsModel } from './providerPinsModel';

const pinInput = z.union([
  z.strictObject({ connectionId: z.string().min(1), locator: mongoLocatorSchema }),
  // A PostgreSQL pin names a locator: a group or a status row has none, so it cannot be pinned.
  z.strictObject({ connectionId: z.string().min(1), locator: postgresqlLocatorSchema }),
  // A ClickHouse pin names its database or object.
  z.strictObject({ connectionId: z.string().min(1), locator: clickhouseLocatorSchema })
]);

export interface ProviderCatalogPinsDeps {
  pinsModel: ProviderPinsModel;
}

/** The router's checks a pin runs first: the profile's provider, and each engine's own check. */
export interface PinChecks {
  catalogProvider(connectionId: string): Promise<string>;
  /** A MongoDB profile with its catalog; throws for another engine. */
  catalogProfile(connectionId: string): Promise<unknown>;
  assertClickhousePinnable(connectionId: string): Promise<void>;
}

export function providerCatalogPinProcedures(deps: ProviderCatalogPinsDeps, checks: PinChecks) {
  const { catalogProvider, catalogProfile } = checks;
  const clickhouse = { assertPinnable: checks.assertClickhousePinnable };
  return {
    /**
     * Pins a MongoDB collection or a PostgreSQL or ClickHouse object: the pin and its sidebar
     * node in one transaction. A pin that exists is returned as it is.
     */
    pin: procedure.input(pinInput).mutation(async (req) => {
      const { connectionId, locator } = req.input;
      if (locator.providerId === 'clickhouse') {
        await clickhouse.assertPinnable(connectionId);
        const pinned = deps.pinsModel.pinClickhouse(connectionId, locator);
        if (pinned.created) {
          broadcastEvent({ type: 'providerPins:changed', payload: { connectionId } });
        }
        return pinned;
      }
      if (locator.providerId === POSTGRESQL_PROVIDER_ID) {
        const providerId = await catalogProvider(connectionId);
        if (providerId !== POSTGRESQL_PROVIDER_ID) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Connection ${connectionId} is not a PostgreSQL connection`
          });
        }
        const pinned = deps.pinsModel.pinPostgresql(connectionId, locator);
        if (pinned.created) {
          broadcastEvent({ type: 'providerPins:changed', payload: { connectionId } });
        }
        return pinned;
      }
      await catalogProfile(connectionId);
      if (locator.kind !== 'collection') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only a collection can be pinned' });
      }
      const { pin, created } = deps.pinsModel.pin(connectionId, locator);
      if (created) {
        broadcastEvent({
          type: 'pinnedCollections:added',
          payload: {
            connectionId,
            dbName: pin.dbName,
            collectionName: pin.collectionName,
            pinnedAt: pin.pinnedAt
          }
        });
      }
      return { pinId: pin.id, created };
    }),

    /** Removes a pin and its sidebar node together. A pin that is gone answers NOT_FOUND. */
    unpin: procedure.input(z.strictObject({ pinId: z.string().min(1) })).mutation((req) => {
      const removed = deps.pinsModel.unpin(req.input.pinId);
      if (!removed) throw new TRPCError({ code: 'NOT_FOUND', message: 'The pin is not there' });
      if (removed.providerId !== 'mongodb') {
        broadcastEvent({
          type: 'providerPins:changed',
          payload: { connectionId: removed.connectionId }
        });
        return { pinId: removed.id };
      }
      const { pin } = removed;
      broadcastEvent({
        type: 'pinnedCollections:removed',
        payload: {
          connectionId: pin.connectionId,
          dbName: pin.dbName,
          collectionName: pin.collectionName
        }
      });
      return { pinId: pin.id };
    }),

    /**
     * Every pin with its locator: MongoDB's, then the other engines' with their state.
     * Nothing is read from a server.
     */
    listPins: procedure.query(
      async (): Promise<(ProviderPin | PostgresqlPin | ClickhousePin | SqlitePin | RedisPin)[]> => [
        ...(await deps.pinsModel.listPins()),
        ...deps.pinsModel.listPostgresqlPins(),
        // ClickHouse's after PostgreSQL's, then SQLite's.
        ...deps.pinsModel.listClickhousePins(),
        ...deps.pinsModel.listSqlitePins(),
        // Redis's key pins last; `redisPin` in providerCatalogRedis.ts writes them.
        ...deps.pinsModel.listRedisPins()
      ]
    )
  };
}
