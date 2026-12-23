/**
 * The Redis tab's routes: `providerTabs` is
 * typed on SQL, so the Redis tab has its own. `open` opens the key browser of a database, or
 * focuses its open one; `updateKeys` saves the filter bar. `openConsole` opens a new
 * console, `saveConsole` saves its text by revision, `updateConsoleView` its view, and
 * `execute` runs it (`redisTabsRun.ts`). Only `execute` reads the server.
 */

import { COMMAND_TEXT_BYTES } from '@shared/providers/command/commandRequest';
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { RD_DATABASE } from '@shared/providers/redis/redisLimits';
import { isRedisDatabaseIndex } from '@shared/providers/redis/redisTab';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { broadcastEvent } from '../../platform/eventBus';
import {
  type ProviderRegistry,
  providerRegistry,
  requireProviderFeature
} from '../../providers/providerRegistry';
import { TabUnavailableError } from '../../providers/providerUnavailable';
import { redisKeyBase64 } from '../../providers/redis/catalog/redisLocator';
import { chartConfigSchema } from '../../schema/schemas';
import type { FavoriteQueriesModel } from '../../sidebar/favoriteQueriesModel';
import { procedure, router } from '../../trpc';
import { editorSplitSizeSchema, editorStateSchema } from '../../workspace/tabs/providerTabData';
import { REDIS_PATTERN_LENGTH, redisTabSeparatorSchema } from '../../workspace/tabs/redisTabData';
import { RedisTabNotFoundError } from '../../workspace/tabs/redisTabWrites';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import { redisApplyRoutes } from './redisTabsApply';
import {
  type RedisTabsRunDeps,
  redisExecuteProcedure,
  redisPrepareReviewProcedure
} from './redisTabsRun';

export interface RedisTabsDeps extends Omit<RedisTabsRunDeps, 'workspaceModel'> {
  workspaceModel: Pick<WorkspaceModel, 'redisTabs' | 'getTab' | 'isTabOpen' | 'getDetachedWindows'>;
  /** Stops the run a database change leaves behind. */
  stopRun?: (operationId: string) => boolean;
  /** The provider a profile row names; undefined for no row. */
  providerOf(connectionId: string): Promise<string | undefined>;
  /** The build's registry; a test passes one without Redis. */
  registry?: ProviderRegistry;
  /** The favorites, for a console that opens one; absent in a test with none. */
  favoriteQueriesModel?: Pick<FavoriteQueriesModel, 'getById'>;
}

const openInput = z.strictObject({
  connectionId: z.string().min(1),
  database: z.number().int().min(RD_DATABASE.min).max(RD_DATABASE.max),
  panelId: z.string().min(1).optional()
});

/**
 * A key browser's input, and the key a pin's Open reads: the route says the tab's
 * first action to every window, and the window that shows the tab acts on it.
 */
const openKeysInput = openInput.extend({ key: redisKeyBase64.optional() });

/**
 * A console's input: a key browser's, and a text, a title and the favorite it opens. Never
 * `origin`: only MCP opens a console of origin `mcp`.
 */
const openConsoleInput = openInput.extend({
  text: z
    .string()
    .refine((value) => Buffer.byteLength(value, 'utf8') <= COMMAND_TEXT_BYTES)
    .optional(),
  title: z.string().min(1).max(200).optional(),
  favoriteId: z.string().min(1).optional()
});

/** The filter bar's four fields, by the saved row's rules (`redisTabData.ts`). */
const keysInput = z.strictObject({
  pattern: z.string().max(REDIS_PATTERN_LENGTH),
  typeFilter: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,64}$/)
    .optional(),
  listMode: z.enum(['list', 'grouped']),
  separator: redisTabSeparatorSchema.optional()
});

const saveConsoleInput = z.strictObject({
  tabId: z.string().min(1),
  expectedRequestRevision: z.number().int().positive(),
  text: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value, 'utf8') <= COMMAND_TEXT_BYTES,
      `must be at most ${COMMAND_TEXT_BYTES} bytes of UTF-8`
    ),
  database: z.string().refine(isRedisDatabaseIndex, 'must be a database index').optional()
});

const consoleViewInput = z.strictObject({
  tabId: z.string().min(1),
  patch: z.strictObject({
    resultView: z.enum(['raw', 'tree', 'table', 'chart']).optional(),
    chart: chartConfigSchema.optional(),
    editorSplitSize: editorSplitSizeSchema.optional(),
    resultFullscreen: z.enum(['tab', 'window']).optional(),
    editorState: editorStateSchema.optional()
  })
});

/** A console write's errors as the route answers them. */
function consoleError(error: unknown): never {
  if (error instanceof RedisTabNotFoundError) {
    throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
  }
  if (error instanceof TabUnavailableError) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: error.message, cause: error });
  }
  throw error;
}

export function createRedisTabsRouter(deps: RedisTabsDeps) {
  const registry = deps.registry ?? providerRegistry;
  /** A Redis profile of a build that ships Redis, or the route's error. */
  async function requireRedis(connectionId: string): Promise<void> {
    const providerId = await deps.providerOf(connectionId);
    if (providerId === undefined) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Connection ${connectionId} not found` });
    }
    if (providerId !== REDIS_PROVIDER_ID) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Connection ${connectionId} is not a Redis connection`
      });
    }
    // A registry with no Redis catalog makes no Redis tab.
    requireProviderFeature(registry, connectionId, REDIS_PROVIDER_ID, 'catalog');
  }
  return router({
    /** The key browser of a database: `existed` says whether it was open already. */
    open: procedure.input(openKeysInput).mutation(async ({ input }) => {
      const providerId = await deps.providerOf(input.connectionId);
      if (providerId === undefined) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Connection ${input.connectionId} not found`
        });
      }
      if (providerId !== REDIS_PROVIDER_ID) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Connection ${input.connectionId} is not a Redis connection`
        });
      }
      // A registry with no Redis catalog makes no Redis tab.
      requireProviderFeature(registry, input.connectionId, REDIS_PROVIDER_ID, 'catalog');
      const { key, ...params } = input;
      const opened = await deps.workspaceModel.redisTabs.openKeys(params);
      // After the push that adds the tab: a pin's Open reads its key, and a new tab scans once.
      // A tab in a detached window takes it there, not in the window that asked.
      const intent =
        key !== undefined
          ? { kind: 'goTo' as const, key }
          : opened.existed
            ? null
            : { kind: 'scan' as const };
      // The window that holds the tab now, from the workspace rows: the renderer's shell can be
      // stale right after a detach or a reattach.
      const windowId =
        (await deps.workspaceModel.getDetachedWindows()).find((w) => w.tabId === opened.tab.id)
          ?.id ?? null;
      if (intent) {
        broadcastEvent({
          type: 'redisBrowser:intent',
          payload: { tabId: opened.tab.id, intent, windowId }
        });
      }
      return { ...opened, windowId };
    }),

    /** A new console of a database, always a new tab. Nothing reads the server. */
    openConsole: procedure.input(openConsoleInput).mutation(async ({ input }) => {
      await requireRedis(input.connectionId);
      // A favorite's console: a readable Redis favorite of this profile.
      if (input.favoriteId !== undefined) {
        const favorite = await deps.favoriteQueriesModel?.getById(input.favoriteId);
        if (
          !favorite ||
          favorite.unavailable ||
          favorite.request?.kind !== 'command' ||
          favorite.connectionId !== input.connectionId
        ) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'The saved command was not found for this connection.'
          });
        }
      }
      return { tab: await deps.workspaceModel.redisTabs.openConsole(input) };
    }),

    /**
     * The console's text save, by the revision it was based on. A database change clears the
     * stored result and stops the run in flight.
     */
    saveConsole: procedure.input(saveConsoleInput).mutation(async ({ input }) => {
      const outcome = await deps.workspaceModel.redisTabs
        .saveConsole(input.tabId, input.expectedRequestRevision, input.text, input.database)
        .catch(consoleError);
      const { runToStop, ...answer } = outcome;
      if (runToStop !== undefined) deps.stopRun?.(runToStop);
      return answer;
    }),

    /** The console's view save: the last write of a field wins. */
    updateConsoleView: procedure.input(consoleViewInput).mutation(async ({ input }) => {
      await deps.workspaceModel.redisTabs
        .saveConsoleView(input.tabId, input.patch)
        .catch(consoleError);
    }),

    /** The console's Run (`redisTabsRun.ts`). */
    execute: redisExecuteProcedure(deps),

    /** The user's review of a console write, and its token (`redisTabsRun.ts`). */
    prepareWriteReview: redisPrepareReviewProcedure(deps),

    /** The key inspector's change plan: its review and its run (`redisTabsApply.ts`). */
    ...redisApplyRoutes(deps),

    /** The filter bar's save: the four fields, never keys or a cursor. */
    updateKeys: procedure
      .input(z.strictObject({ tabId: z.string().min(1), keys: keysInput }))
      .mutation(async ({ input }) => {
        try {
          await deps.workspaceModel.redisTabs.saveKeysView(input.tabId, input.keys);
        } catch (error) {
          if (error instanceof RedisTabNotFoundError) {
            throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
          }
          throw error;
        }
      })
  });
}
