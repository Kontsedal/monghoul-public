import type { FavoriteRequest } from '@shared/providers/postgresql/postgresqlFavorite';
import { REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import { containsCredential } from '@shared/query/queryRedaction';
import type { Tab } from '@shared/types';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { broadcastEvent } from '../platform/eventBus';
import { redisRequestSchema } from '../providers/command/redisCommandAdapter';
import { redisCredentialLines } from '../providers/redis/run/redisRedaction';
import { sqlRequestSchemaFor } from '../providers/sql/run/sqlRequestSchema';
import {
  chartConfigSchema,
  readPreferenceSchema,
  tableConfigSchema,
  treeConfigSchema
} from '../schema/schemas';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure, router } from '../trpc';
import type { WorkspaceModel } from '../workspace/workspaceModel';
import type { FavoriteQueriesModel, FavoriteQuery } from './favoriteQueriesModel';

/**
 * The cap on a favourite's description.
 *
 * Longer than the 200 the name gets, because a description is a sentence about what the query is
 * for, and short enough that the palette's preview pane shows it whole rather than clipping it.
 */
const MAX_DESCRIPTION_LENGTH = 500;

export interface FavoriteQueriesDeps {
  favoriteQueriesModel: FavoriteQueriesModel;
  workspaceModel: WorkspaceModel;
  /** The provider a profile row names; undefined for no row. */
  providerOf: (connectionId: string) => Promise<string | undefined>;
}

// Every write in this module broadcasts, so other windows (a detached one too) see a rename, a
// reorder or a new favourite.
/**
 * A tab a newer version of the app saved holds only what this build could read of it: saving it as
 * a favorite, or over one, would write that guess.
 */
function refuseUnavailablePayload(tab: Tab): void {
  if (
    (tab.type === 'query' && tab.payloadUnavailable) ||
    (tab.type === 'provider-query' && tab.unavailable) ||
    (tab.type === 'redis' && tab.unavailable)
  ) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message:
        'This tab was saved by a newer version of Monghoul, so it is not saved to a favorite.'
    });
  }
}

/** A favorite whose payload this build cannot read. */
function unavailableFavorite(): TRPCError {
  return new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'This saved query was saved by a newer version of Monghoul, so it is not changed here.'
  });
}

/** The most line numbers the refusal names; the rest are counted. */
const CREDENTIAL_LINES_NAMED = 5;

/**
 * The words of a Redis text that sends a credential, with the
 * lines that send one, counted from 1: "Line 2 sends a password, so the text is not
 * saved. Remove it first." The words name a line, never an argument.
 */
export function redisCredentialText(lines: readonly number[]): string {
  const numbers = lines.slice(0, CREDENTIAL_LINES_NAMED).map((line) => String(line + 1));
  const more = lines.length - numbers.length;
  if (more > 0) numbers.push(`${more} more`);
  const named =
    numbers.length === 1
      ? numbers[0]
      : `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1) ?? ''}`;
  return lines.length === 1
    ? `Line ${named} sends a password, so the text is not saved. Remove it first.`
    : `Lines ${named} send a password, so the text is not saved. Remove them first.`;
}

/** A Redis text a favorite may hold: none of its lines sends a credential. */
function refuseRedisCredential(request: FavoriteRequest): void {
  if (request.kind !== 'command') return;
  const lines = redisCredentialLines(request.text);
  if (lines.length > 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: redisCredentialText(lines) });
  }
}

/**
 * A favorite's request after an edit or a move, checked by its engine's schema before the write:
 * a request that does not validate (an empty database, a text over the limit) would make the
 * favorite unavailable for good. A Redis request takes Redis's
 * schema and holds no credential.
 */
function validRequest(request: FavoriteRequest): FavoriteRequest {
  if (request.kind === 'command') {
    if (request.providerId !== REDIS_PROVIDER_ID) throw unavailableFavorite();
    const parsed = redisRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: parsed.error.issues[0]?.message ?? 'The saved command is not valid.'
      });
    }
    refuseRedisCredential(parsed.data);
    return parsed.data;
  }
  const schema = sqlRequestSchemaFor(request.providerId);
  if (!schema) throw unavailableFavorite();
  const parsed = schema.safeParse(request);
  if (!parsed.success) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: parsed.error.issues[0]?.message ?? 'The saved query is not valid.'
    });
  }
  return parsed.data;
}

/** The target and the text a saved tab names, for the event and the credential check. */
function savedTarget(tab: Tab): { connectionId: string; dbName: string; code: string } {
  if (tab.type === 'query')
    return { connectionId: tab.connectionId, dbName: tab.dbName, code: tab.code };
  if (tab.type === 'provider-query') {
    return { connectionId: tab.connectionId, dbName: tab.request.database, code: tab.request.text };
  }
  if (tab.type === 'redis') {
    return { connectionId: tab.connectionId, dbName: tab.database, code: tab.console?.text ?? '' };
  }
  return { connectionId: '', dbName: '', code: tab.type === 'markdown' ? tab.content : '' };
}
/** A console's text, refused when the tab is a key browser or the text is empty. */
function consoleText(tab: Extract<Tab, { type: 'redis' }>): string {
  if (tab.view !== 'console' || !tab.console) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'A key browser has no command to save. Save a console instead.'
    });
  }
  if (tab.console.text.trim() === '') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Cannot save an empty command.' });
  }
  return tab.console.text;
}

/** A console's request, as its favorite stores it. */
function consoleRequest(tab: Extract<Tab, { type: 'redis' }>): FavoriteRequest {
  return {
    version: 1,
    providerId: REDIS_PROVIDER_ID,
    kind: 'command',
    database: tab.database,
    text: consoleText(tab)
  };
}

/**
 * The favorite a SQL draft or a Redis console syncs onto: one of the tab's engine that this
 * build can read. A Redis refusal names a console and a saved command.
 */
async function sameEngineFavorite(
  favoriteQueriesModel: FavoriteQueriesModel,
  id: string,
  providerId: string
): Promise<void> {
  const redis = providerId === REDIS_PROVIDER_ID;
  const favorite = await favoriteQueriesModel.getById(id);
  if (!favorite) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: redis ? 'Saved command not found' : 'Saved query not found'
    });
  }
  if (favorite.unavailable) throw unavailableFavorite();
  if (favorite.providerId !== providerId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: redis
        ? 'A Redis console saves only onto a Redis saved command.'
        : "A SQL draft saves only onto a saved query of the draft's database type."
    });
  }
}

/** Saves a tab as a new favorite: its text, and the view of a query or a SQL draft. */
async function favoriteFromTab(
  favoriteQueriesModel: FavoriteQueriesModel,
  tab: Tab,
  name: string
): Promise<FavoriteQuery> {
  if (tab.type === 'markdown') {
    // Create markdown favorite
    return favoriteQueriesModel.add({
      type: 'markdown',
      name,
      code: tab.content
    });
  }
  if (tab.type === 'query') {
    // Create query favorite with full tab state
    return favoriteQueriesModel.add({
      type: 'query',
      name,
      connectionId: tab.connectionId,
      dbName: tab.dbName,
      code: tab.code,
      viewType: tab.viewType,
      pinnedColumns: tab.pinnedColumns,
      tableConfig: tab.tableConfig,
      treeConfig: tab.treeConfig,
      readPreference: tab.readPreference,
      chartConfig: tab.result?.chartConfig,
      pageSize: tab.pageSize
    });
  }
  if (tab.type === 'provider-query') {
    // A SQL draft: its request is the authority, and its view goes with it.
    return favoriteQueriesModel.add({
      type: 'query',
      name,
      connectionId: tab.connectionId,
      dbName: tab.request.database,
      code: tab.request.text,
      request: tab.request,
      providerView: {
        view: tab.view,
        table: tab.table,
        ...(tab.chart ? { chart: tab.chart } : {})
      }
    });
  }
  if (tab.type === 'redis') {
    // A console's text: no view, and no credential.
    return favoriteQueriesModel.add({
      type: 'query',
      name,
      connectionId: tab.connectionId,
      dbName: tab.database,
      code: consoleText(tab),
      request: validRequest(consoleRequest(tab))
    });
  }
  throw new Error(`Tab type '${tab.type}' cannot be saved as a favorite`);
}

/** Writes a tab's text and view over a favorite of its own kind; another kind is refused. */
async function syncFavoriteFromTab(
  favoriteQueriesModel: FavoriteQueriesModel,
  tab: Tab,
  favoriteId: string
): Promise<void> {
  if (tab.type === 'markdown') {
    // A markdown tab never writes a PostgreSQL favorite's mirrors, nor a payload this build
    // cannot read.
    const favorite = await favoriteQueriesModel.getById(favoriteId);
    if (favorite?.unavailable) throw unavailableFavorite();
    if (favorite?.request) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'A markdown tab saves only onto a markdown saved query.'
      });
    }
    await favoriteQueriesModel.update(favoriteId, {
      code: tab.content
    });
  } else if (tab.type === 'query') {
    // A query tab saves onto a MongoDB favorite only: another engine's keeps its request.
    const favorite = await favoriteQueriesModel.getById(favoriteId);
    if (favorite?.providerId !== undefined && favorite.providerId !== 'mongodb') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'A query tab saves only onto a MongoDB saved query.'
      });
    }
    await favoriteQueriesModel.update(favoriteId, {
      code: tab.code,
      viewType: tab.viewType,
      pinnedColumns: tab.pinnedColumns,
      tableConfig: tab.tableConfig,
      treeConfig: tab.treeConfig,
      readPreference: tab.readPreference,
      chartConfig: tab.result?.chartConfig,
      pageSize: tab.pageSize
    });
  } else if (tab.type === 'provider-query') {
    // Only onto a favorite of the draft's engine this build can read: another engine's, or
    // a payload a newer version wrote, keeps its bytes.
    await sameEngineFavorite(favoriteQueriesModel, favoriteId, tab.providerId);
    await favoriteQueriesModel.update(favoriteId, {
      request: tab.request,
      providerView: {
        view: tab.view,
        table: tab.table,
        ...(tab.chart ? { chart: tab.chart } : {})
      }
    });
  } else if (tab.type === 'redis') {
    // Only onto a Redis favorite this build can read.
    await sameEngineFavorite(favoriteQueriesModel, favoriteId, REDIS_PROVIDER_ID);
    await favoriteQueriesModel.update(favoriteId, {
      request: validRequest(consoleRequest(tab))
    });
  } else {
    throw new Error(`Tab type '${tab.type}' cannot be synced to a favorite`);
  }
}

export function createFavoriteQueriesRouter(deps: FavoriteQueriesDeps) {
  const { favoriteQueriesModel, workspaceModel } = deps;

  return router({
    getAll: procedure.query(() => favoriteQueriesModel.getAll()),

    add: procedure
      .input(
        z.object({
          type: z.enum(['query', 'markdown']).optional(),
          name: z.string().min(1).max(200),
          connectionId: z.string().optional(),
          dbName: z.string().optional(),
          code: z.string().min(1),
          description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
          viewType: z
            .enum(['tree', 'table', 'raw', 'visual', 'advanced_explain', 'chart'])
            .optional(),
          pinnedColumns: z.array(z.string()).optional(),
          readPreference: readPreferenceSchema.optional(),
          chartConfig: chartConfigSchema.optional(),
          tableConfig: tableConfigSchema.optional(),
          treeConfig: treeConfigSchema.optional(),
          pageSize: z.number().int().positive().optional()
        })
      )
      .mutation(async (req) => {
        const result = await favoriteQueriesModel.add(req.input);
        broadcastEvent({
          type: 'favoriteQueries:added',
          payload: {
            id: result.id,
            name: req.input.name,
            connectionId: req.input.connectionId ?? '',
            dbName: req.input.dbName ?? '',
            code: req.input.code,
            createdAt: result.createdAt
          }
        });
        getTelemetry().track(TelemetryEvents.FAVORITE_SAVED, { type: req.input.type ?? 'query' });
        return result;
      }),

    addFromTab: procedure
      .input(
        z.object({
          tabId: z.string(),
          name: z.string().min(1).max(200)
        })
      )
      .mutation(async (req) => {
        // Get current tab state
        const tab = await workspaceModel.getTab(req.input.tabId);
        if (!tab) {
          throw new Error('Tab not found');
        }
        refuseUnavailablePayload(tab);

        const favorite = await favoriteFromTab(favoriteQueriesModel, tab, req.input.name);
        const target = savedTarget(tab);

        // Link the tab to the new favorite
        await workspaceModel.setTabFavoriteId(req.input.tabId, favorite.id);

        broadcastEvent({
          type: 'favoriteQueries:added',
          payload: {
            id: favorite.id,
            name: req.input.name,
            ...target,
            createdAt: favorite.createdAt
          }
        });

        return favorite;
      }),

    syncFromTab: procedure
      .input(
        z.object({
          favoriteId: z.string(),
          tabId: z.string()
        })
      )
      .mutation(async (req) => {
        // Get current tab state
        const tab = await workspaceModel.getTab(req.input.tabId);
        if (!tab) {
          throw new Error('Tab not found');
        }
        refuseUnavailablePayload(tab);

        await syncFavoriteFromTab(favoriteQueriesModel, tab, req.input.favoriteId);

        // Broadcast event to invalidate favorite queries cache
        broadcastEvent({ type: 'favoriteQueries:invalidate' });

        /*
         * The renderer cannot answer this one itself. `addFromTab` hands back the saved favourite
         * and its `code` with it, but a sync sends two ids and the text only ever exists on this
         * side. So the flag comes back instead. Saved text is unchanged either way — see
         * `shared/query/queryRedaction.ts`.
         */
        return { containsCredential: containsCredential(savedTarget(tab).code) };
      }),

    /**
     * Give a query favorite with no connection, or another one, a connection.
     * The connection must exist and be of the favorite's provider; the former name goes.
     */
    assignConnection: procedure
      .input(z.strictObject({ id: z.string(), connectionId: z.string(), dbName: z.string() }))
      .mutation(async (req) => {
        const { id, connectionId, dbName } = req.input;
        const favorite = await favoriteQueriesModel.getById(id);
        if (favorite?.type !== 'query') {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Saved query not found' });
        }
        const providerId = await deps.providerOf(connectionId);
        if (providerId === undefined) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `Connection ${connectionId} not found`
          });
        }
        if (providerId !== (favorite.providerId ?? 'mongodb')) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'A saved query can only move to a connection of its own database type.'
          });
        }
        // A PostgreSQL favorite's request names the database too; a payload this build
        // cannot read is not rewritten.
        if (favorite.unavailable) throw unavailableFavorite();
        const request = favorite.request
          ? validRequest({ ...favorite.request, database: dbName })
          : undefined;
        // Another window may delete the favorite after the read above.
        if (!(await favoriteQueriesModel.assignConnection(id, connectionId, dbName, request))) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Saved query not found' });
        }
        broadcastEvent({ type: 'favoriteQueries:invalidate' });
      }),

    remove: procedure.input(z.object({ id: z.string() })).mutation(async (req) => {
      // Clear favorite links from any open tabs, and keep the ids: `favoriteId` is a tab
      // body field with no structure index, so a renderer that is not told which bodies
      // changed can only refetch all of them.
      const tabIds = await workspaceModel.clearFavoriteIdFromTabs(req.input.id);
      // Then remove the favorite
      await favoriteQueriesModel.remove(req.input.id);
      broadcastEvent({
        type: 'favoriteQueries:removed',
        payload: { id: req.input.id, tabIds }
      });
      return { tabIds };
    }),

    update: procedure
      .input(
        z.object({
          id: z.string(),
          name: z.string().min(1).max(200).optional(),
          code: z.string().min(1).optional(),
          // Nullable as well as optional: clearing a description and leaving it alone are
          // different requests, and only `null` says the first one.
          description: z.string().max(MAX_DESCRIPTION_LENGTH).nullable().optional(),
          viewType: z
            .enum(['tree', 'table', 'raw', 'visual', 'advanced_explain', 'chart'])
            .optional(),
          pinnedColumns: z.array(z.string()).optional(),
          readPreference: readPreferenceSchema.optional(),
          chartConfig: chartConfigSchema.optional(),
          tableConfig: tableConfigSchema.optional(),
          treeConfig: treeConfigSchema.optional(),
          pageSize: z.number().int().positive().nullable().optional()
        })
      )
      .mutation(async (req) => {
        // A PostgreSQL favorite's SQL is its request's text: an edit writes both, and a
        // payload this build cannot read keeps its bytes.
        const favorite =
          req.input.code === undefined ? null : await favoriteQueriesModel.getById(req.input.id);
        if (favorite?.unavailable) throw unavailableFavorite();
        const request = favorite?.request
          ? { request: validRequest({ ...favorite.request, text: req.input.code as string }) }
          : {};
        await favoriteQueriesModel.update(req.input.id, {
          ...request,
          name: req.input.name,
          code: req.input.code,
          description: req.input.description,
          viewType: req.input.viewType,
          pinnedColumns: req.input.pinnedColumns,
          tableConfig: req.input.tableConfig,
          treeConfig: req.input.treeConfig,
          readPreference: req.input.readPreference,
          chartConfig: req.input.chartConfig,
          pageSize: req.input.pageSize
        });
        broadcastEvent({ type: 'favoriteQueries:invalidate' });
      }),

    updateLastUsed: procedure
      .input(z.object({ id: z.string() }))
      .mutation((req) => favoriteQueriesModel.updateLastUsed(req.input.id))
  });
}
