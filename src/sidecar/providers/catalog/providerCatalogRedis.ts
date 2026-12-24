/**
 * The Redis procedures of the providerCatalog router: the databases of a profile, the scan, the key
 * facts, a pin and the server information. Redis has one listing of databases per profile with no
 * pages, so it has its own procedures, as SQLite does; the router merges them in
 * (`providerCatalog.ts`). Each one checks first that the profile is Redis and that the build ships
 * its catalog.
 */
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import type {
  RedisDatabasePage,
  RedisDatabaseRequest,
  RedisKeyFact,
  RedisKeyFactsRequest,
  RedisScanPage,
  RedisScanRequest,
  RedisServerInfo
} from '@shared/providers/redis/redisCatalog';
import {
  RD_DATABASE,
  RD_KEY_FACTS_PAGE,
  RD_PIN_KEY_BYTES,
  RD_SCAN_PATTERN_BYTES
} from '@shared/providers/redis/redisLimits';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { broadcastEvent } from '../../platform/eventBus';
import { procedure } from '../../trpc';
import { ProviderCapabilityError } from '../providerUnavailable';
import { redisKeyBase64, redisLocatorSchema } from '../redis/catalog/redisLocator';
import { RedisScanInUseError } from '../redis/catalog/redisScan';
import { RedisConnectionError, RedisServerError } from '../redis/client/redisErrors';
import { QueryTimeoutError } from '../run/abortReasons';
import { catalogRouteError } from './providerCatalogClickhouse';
import { type CatalogLogDeps, loggedCatalog } from './providerCatalogLog';
import type { ProviderPinsModel } from './providerPinsModel';

export interface RedisCatalogRoutesDeps {
  /** The Redis catalog; absent in a build or a test with no Redis catalog. */
  redisCatalog?: {
    listDatabases(request: RedisDatabaseRequest, signal?: AbortSignal): Promise<RedisDatabasePage>;
    scan(request: RedisScanRequest, signal?: AbortSignal): Promise<RedisScanPage>;
    stopScan(scanId: string): boolean;
    keyFacts(request: RedisKeyFactsRequest, signal?: AbortSignal): Promise<RedisKeyFact[]>;
    serverInfo(connectionId: string, signal?: AbortSignal): Promise<RedisServerInfo>;
  };
  pinsModel: Pick<ProviderPinsModel, 'pinRedis' | 'markRedisKey'>;
}

const connectionId = z.string().min(1);
const database = z.number().int().min(RD_DATABASE.min).max(RD_DATABASE.max);
const scanId = z.string().uuid();

/** The scan's input: the cursor is text, so no cursor passes through a number. */
const scanInput = z.strictObject({
  connectionId,
  database,
  scanId,
  pattern: z.string().refine((text) => Buffer.byteLength(text, 'utf8') <= RD_SCAN_PATTERN_BYTES, {
    message: `must be at most ${RD_SCAN_PATTERN_BYTES} bytes`
  }),
  // A module type such as `ReJSON-RL` or `MBbloom--`: printable ASCII with no space.
  type: z
    .string()
    .regex(/^[\x21-\x7e]{1,64}$/)
    .optional(),
  cursor: z.string().regex(/^(0|[1-9][0-9]{0,19})$/)
});

/**
 * Marks the pin of the key one read of the inspector showed: a gone key's pin shows unavailable, a
 * found one available; another fact leaves it. The key facts
 * route and the inspector route both call it, so the mark has one source.
 */
export function markPinOf(
  pinsModel: Pick<ProviderPinsModel, 'markRedisKey'>,
  connectionId: string,
  database: number,
  fact: RedisKeyFact
): void {
  const state = fact.state === 'ok' ? 'available' : fact.state === 'gone' ? 'unavailable' : null;
  if (!state) return;
  const locator = {
    version: 1,
    providerId: 'redis',
    kind: 'key',
    database,
    key: { base64: fact.key }
  } as const;
  if (pinsModel.markRedisKey(connectionId, locator, state)) {
    broadcastEvent({ type: 'providerPins:changed', payload: { connectionId } });
  }
}

/**
 * A server's refusal and a lost connection in their own words; a timeout as `TIMEOUT`; every
 * other catalog error as ClickHouse's (a stale revision is `CONFLICT`).
 */
export function redisRouteError(error: unknown): never {
  if (
    error instanceof RedisServerError ||
    error instanceof RedisConnectionError ||
    error instanceof RedisScanInUseError
  ) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
  }
  if (error instanceof QueryTimeoutError) {
    throw new TRPCError({ code: 'TIMEOUT', message: error.message, cause: error });
  }
  return catalogRouteError(error);
}

export function redisCatalogProcedures(
  deps: RedisCatalogRoutesDeps,
  catalogProvider: (connectionId: string) => Promise<string>,
  /** The catalog rows' recorder; absent in a test that logs nothing. */
  log: CatalogLogDeps = { profiles: async () => [] }
) {
  /** The Redis catalog of a Redis profile, after the provider and feature checks. */
  async function catalogOf(id: string) {
    const providerId = await catalogProvider(id);
    if (providerId !== REDIS_PROVIDER_ID) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Connection ${id} is not a Redis connection`
      });
    }
    if (!deps.redisCatalog) throw new ProviderCapabilityError(id, providerId, 'catalog');
    return deps.redisCatalog;
  }

  return {
    /** The profile's databases: from the cache when its listing is complete, else from the server. */
    redisListDatabases: procedure
      .input(z.strictObject({ connectionId, refresh: z.boolean() }))
      .query(async (req): Promise<RedisDatabasePage> => {
        const catalog = await catalogOf(req.input.connectionId);
        const list = () =>
          catalog
            .listDatabases({ ...req.input, providerId: REDIS_PROVIDER_ID }, req.signal)
            .catch(redisRouteError);
        // An explicit refresh reads the server: one catalog row.
        if (!req.input.refresh) return list();
        const { connectionId } = req.input;
        const row = { providerId: REDIS_PROVIDER_ID, connectionId, action: 'refresh' as const };
        return loggedCatalog(log, row, req.signal, list);
      }),

    /**
     * One Scan action of a database: the keys it found that it had not seen,
     * as base64, and the cursor. Scan more sends the cursor back.
     */
    redisScan: procedure.input(scanInput).mutation(async (req): Promise<RedisScanPage> => {
      const { type, ...rest } = req.input;
      const catalog = await catalogOf(rest.connectionId);
      return catalog
        .scan({ ...rest, ...(type === undefined ? {} : { type }) }, req.signal)
        .catch(redisRouteError);
    }),

    /**
     * The facts of a page of keys: TYPE, PTTL and OBJECT ENCODING for each, and
     * with `sizes` the size and the memory of the one key the inspector shows. A mutation,
     * so the keys go in the request body: as a query they would go in the URL, and 200 keys of 60
     * bytes pass the server's URL limit.
     */
    redisKeyFacts: procedure
      .input(
        z
          .strictObject({
            connectionId,
            database,
            keys: z.array(redisKeyBase64).min(1).max(RD_KEY_FACTS_PAGE),
            sizes: z.boolean()
          })
          .refine((input) => !input.sizes || input.keys.length === 1, {
            message: 'The sizes are read for one key at a time'
          })
      )
      .mutation(async (req): Promise<{ facts: RedisKeyFact[] }> => {
        const { connectionId: id, database: at, sizes } = req.input;
        const catalog = await catalogOf(id);
        const facts = await catalog.keyFacts(req.input, req.signal).catch(redisRouteError);
        // The inspector's sized read of one key marks its pin.
        const [fact] = facts;
        if (sizes && fact) markPinOf(deps.pinsModel, id, at, fact);
        return { facts };
      }),

    /**
     * Pins a key, as `sqlitePin` does. A key over
     * `RD_PIN_KEY_BYTES` is refused. The unpin and the list are the shared routes.
     */
    redisPin: procedure
      .input(z.strictObject({ connectionId, locator: redisLocatorSchema }))
      .mutation(async (req) => {
        const { connectionId: id, locator } = req.input;
        await catalogOf(id);
        if (locator.kind !== 'key') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only a key can be pinned.' });
        }
        if (Buffer.from(locator.key.base64, 'base64').length > RD_PIN_KEY_BYTES) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `A key over ${RD_PIN_KEY_BYTES / 1024} KiB cannot be pinned.`
          });
        }
        const pinned = deps.pinsModel.pinRedis(id, locator);
        if (pinned.created) {
          broadcastEvent({ type: 'providerPins:changed', payload: { connectionId: id } });
        }
        return pinned;
      }),

    /** The server's information: the sections the user may read, and the refused ones. */
    redisServerInfo: procedure
      .input(z.strictObject({ connectionId }))
      .query(async (req): Promise<RedisServerInfo> => {
        const catalog = await catalogOf(req.input.connectionId);
        return catalog.serverInfo(req.input.connectionId, req.signal).catch(redisRouteError);
      }),

    /** Stops a running Scan action between two calls; the action answers its keys so far. */
    redisScanStop: procedure
      .input(z.strictObject({ scanId }))
      .mutation(({ input }): { stopped: boolean } => {
        // No profile to check: a scan ID reaches only the action that runs with it.
        return { stopped: deps.redisCatalog?.stopScan(input.scanId) ?? false };
      })
  };
}
