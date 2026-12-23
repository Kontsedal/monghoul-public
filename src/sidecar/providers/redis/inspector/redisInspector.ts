/**
 * The Redis key inspector's route: `read` answers a key's facts and one page of its value in one call. It is a
 * mutation, so the key goes in the request body and not in the URL. The
 * answer marks the key's pin as the key facts route does. `write` answers whether the
 * key browser may write with no key read, for New Key. `checkParts` reads a
 * draft's staged parts again and writes nothing.
 */
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { RedisPartsCheck } from '@shared/providers/redis/redisApply';
import type {
  RedisInspectorRead,
  RedisInspectorWrite
} from '@shared/providers/redis/redisInspector';
import { RD_DATABASE, RD_INSPECTOR_PAGE } from '@shared/providers/redis/redisLimits';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { procedure, router } from '../../../trpc';
import { markPinOf, redisRouteError } from '../../catalog/providerCatalogRedis';
import type { ProviderPinsModel } from '../../catalog/providerPinsModel';
import {
  type ProviderRegistry,
  providerRegistry,
  requireProviderFeature
} from '../../providerRegistry';
import { ProviderCapabilityError } from '../../providerUnavailable';
import type { RedisCatalog } from '../catalog/redisCatalogService';
import { redisKeyBase64 } from '../catalog/redisLocator';
import { redisChangePlanSchema } from './redisChangePlanSchema';

export interface RedisInspectorDeps {
  /** The Redis catalog; absent in a build or a test with no Redis catalog. */
  redisCatalog?: Pick<RedisCatalog, 'inspect'> & Partial<Pick<RedisCatalog, 'checkParts'>>;
  pinsModel: Pick<ProviderPinsModel, 'markRedisKey'>;
  /** The provider a profile row names; undefined for no row. */
  providerOf(connectionId: string): Promise<string | undefined>;
  /** The build's registry; a test passes one without Redis. */
  registry?: ProviderRegistry;
  /** Whether the inspector may stage changes for a profile; absent: never. */
  writeOf?(connectionId: string): Promise<RedisInspectorWrite>;
}

/**
 * The page cursor: a decimal offset, index, rank or scan cursor, or a stream entry ID.
 * It stays text, so no cursor passes through a number.
 */
const pageCursor = z.string().regex(/^(0|[1-9][0-9]{0,19}|[0-9]{1,20}-[0-9]{1,20})$/);

const readInput = z
  .strictObject({
    connectionId: z.string().min(1),
    database: z.number().int().min(RD_DATABASE.min).max(RD_DATABASE.max),
    key: redisKeyBase64,
    // A module type such as `ReJSON-RL`: printable ASCII with no space, as the scan's filter.
    expect: z
      .string()
      .regex(/^[\x21-\x7e]{1,64}$/)
      .optional(),
    cursor: pageCursor.default('0'),
    pageSize: z
      .number()
      .int()
      .min(RD_INSPECTOR_PAGE.minItems)
      .max(RD_INSPECTOR_PAGE.items)
      .optional(),
    path: z.string().max(1024).optional()
  })
  // A later page names the type it came from, so a key of a new type answers `changed`.
  .refine((input) => input.cursor === '0' || input.expect !== undefined, {
    message: 'A cursor other than 0 needs the type of the earlier pages (expect)'
  });

export function createRedisInspectorRouter(deps: RedisInspectorDeps) {
  const registry = deps.registry ?? providerRegistry;
  return router({
    /** A key's facts and one page of its value. */
    read: procedure.input(readInput).mutation(async (req): Promise<RedisInspectorRead> => {
      const { connectionId, database } = req.input;
      const providerId = await deps.providerOf(connectionId);
      if (providerId === undefined) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Connection ${connectionId} not found` });
      }
      requireProviderFeature(registry, connectionId, providerId, 'catalog');
      if (providerId !== REDIS_PROVIDER_ID) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Connection ${connectionId} is not a Redis connection`
        });
      }
      if (!deps.redisCatalog)
        throw new ProviderCapabilityError(connectionId, providerId, 'catalog');
      const { expect, pageSize, path, ...rest } = req.input;
      const answer = await deps.redisCatalog
        .inspect(
          {
            ...rest,
            ...(expect === undefined ? {} : { expect }),
            ...(pageSize === undefined ? {} : { pageSize }),
            ...(path === undefined ? {} : { path })
          },
          req.signal
        )
        .catch(redisRouteError);
      // A key that is there marks its pin available, also when its type changed or its value is
      // too large, and a gone one unavailable; a refused or failed read leaves it.
      if (answer.state !== 'denied' && answer.state !== 'error') {
        markPinOf(deps.pinsModel, connectionId, database, answer.fact);
      }
      if (answer.state !== 'ok') return answer;
      const write = (await deps.writeOf?.(connectionId).catch(() => undefined)) ?? 'unknown';
      return { ...answer, write };
    }),
    /** The staged parts of a draft read again, after a Refresh that did not show them. */
    checkParts: procedure
      .input(
        z.strictObject({
          connectionId: z.string().min(1),
          database: z.number().int().min(RD_DATABASE.min).max(RD_DATABASE.max),
          plan: redisChangePlanSchema
        })
      )
      .mutation(async (req): Promise<RedisPartsCheck> => {
        const { connectionId } = req.input;
        const providerId = await deps.providerOf(connectionId);
        if (providerId !== REDIS_PROVIDER_ID) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Connection ${connectionId} is not a Redis connection`
          });
        }
        const check = deps.redisCatalog?.checkParts?.bind(deps.redisCatalog);
        if (!check) throw new ProviderCapabilityError(connectionId, providerId, 'catalog');
        return check(req.input, req.signal).catch(redisRouteError);
      }),
    /** Whether the profile's access mode lets the key browser write; `unknown` when not read. */
    write: procedure
      .input(z.strictObject({ connectionId: z.string().min(1) }))
      .query(async ({ input }): Promise<RedisInspectorWrite> => {
        const providerId = await deps.providerOf(input.connectionId);
        if (providerId !== REDIS_PROVIDER_ID) return 'unknown';
        return (await deps.writeOf?.(input.connectionId).catch(() => undefined)) ?? 'unknown';
      })
  });
}
