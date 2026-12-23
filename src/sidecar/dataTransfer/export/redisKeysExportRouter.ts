/**
 * The route of Export keys: one mutation that checks the profile, the pattern, the type and the
 * key limit, redeems the file grant, and starts the export. It answers at once; the operation
 * runs on.
 */
import { RD_DATABASE, RD_EXPORT, RD_SCAN_PATTERN_BYTES } from '@shared/providers/redis/redisLimits';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { RedisRunProfile } from '../../providers/redis/run/redisConsoleRun';
import { procedure, router } from '../../trpc';
import { type GrantRedeemer, redeemGrant } from '../grantedPaths';
import { type RedisKeysExportDeps, startRedisKeysExport } from './redisKeysExport';

/** The refusal of a profile that is not a Redis profile this build runs. */
export const NOT_REDIS_TEXT = 'Export keys needs a Redis connection.';

/** The refusal of a profile that changed or went away before the export started. */
const PROFILE_GONE_TEXT =
  'The connection was changed or deleted. Open the export again from the connection.';

/** A `TYPE` filter as the saved key browser takes it: a module's type, such as `MBbloom--`, too. */
const TYPE_TEXT = /^[A-Za-z0-9_.-]{1,64}$/;

export interface RedisKeysExportRouterDeps extends RedisKeysExportDeps {
  dialogGrants: GrantRedeemer;
  /** The profile's engine as stored, or undefined for none. */
  providerOf(connectionId: string): Promise<string | undefined>;
  runProfile(connectionId: string): Promise<RedisRunProfile>;
}

const exportKeysInput = z.strictObject({
  connectionId: z.string().min(1),
  database: z.number().int().min(RD_DATABASE.min).max(RD_DATABASE.max),
  pattern: z
    .string()
    .refine(
      (pattern) => Buffer.byteLength(pattern, 'utf8') <= RD_SCAN_PATTERN_BYTES,
      'The pattern is longer than 4 KiB.'
    ),
  type: z.string().regex(TYPE_TEXT, 'A type is up to 64 letters, digits, _, . or -.').optional(),
  maxKeys: z.number().int().min(1).max(RD_EXPORT.maxKeys).optional(),
  grant: z.string(),
  operationId: z.string().min(1),
  source: z.enum(['sidebar', 'tab'])
});

export function createRedisKeysExportRouter(deps: RedisKeysExportRouterDeps) {
  return router({
    exportKeys: procedure.input(exportKeysInput).mutation(async ({ input }) => {
      const providerId = await deps.providerOf(input.connectionId).catch(() => undefined);
      if (providerId !== 'redis')
        throw new TRPCError({ code: 'NOT_FOUND', message: NOT_REDIS_TEXT });
      const profile = await deps.runProfile(input.connectionId).catch(() => {
        throw new TRPCError({ code: 'NOT_FOUND', message: PROFILE_GONE_TEXT });
      });
      const filePath = redeemGrant(deps.dialogGrants, input.grant, 'write');
      startRedisKeysExport(deps, {
        profile,
        database: input.database,
        pattern: input.pattern,
        ...(input.type ? { type: input.type } : {}),
        ...(input.maxKeys === undefined ? {} : { maxKeys: input.maxKeys }),
        operationId: input.operationId,
        filePath,
        source: input.source
      });
    })
  });
}
