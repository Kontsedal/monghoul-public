import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import { ProviderPinsModel } from '../../../providers/catalog/providerPinsModel';
import {
  locatorKey,
  postgresqlLocatorSchema
} from '../../../providers/postgresql/contract/postgresqlLocator';
import { postgresqlPinId } from '../../../providers/postgresql/contract/postgresqlPinsRepository';
import { providerRegistry } from '../../../providers/providerRegistry';
import { jsonAnswer, profileNotFound } from '../../answers/toolAnswers';
import type { MCPToolContext } from '../../mcpToolContext';
import { pinRow } from './postgresqlBrowsing';

export function registerPinnedTools(server: MCPServer, deps: MCPToolContext) {
  const { pinnedCollectionsModel, sidebarTreeModel, postgresqlPins, scope } = deps;
  // The one pin writer, as the sidebar's routes use it.
  const pins = new ProviderPinsModel(pinnedCollectionsModel, sidebarTreeModel, postgresqlPins);

  /**
   * The connection check every other connection-taking tool does.
   *
   * Without it a pin would surface the SQLite message `FOREIGN KEY constraint failed`, which the
   * model cannot act on. An unpin would match no rows and report success for a connection that
   * does not exist. A false success is the expensive kind of wrong answer here, because the model
   * believes the work happened and moves on.
   */
  async function missingConnection(connectionId: string) {
    if (await deps.profileService.providerOf(connectionId)) return null;
    return profileNotFound(`Connection ${connectionId} not found`);
  }

  /**
   * A PostgreSQL pin by its locator, through the sidebar's one pin writer: a repeat changes
   * nothing.
   */
  function setPostgresqlPin(
    connectionId: string,
    dbName: string,
    collectionName: string | undefined,
    locator: unknown,
    pinned: boolean
  ) {
    const parsed = postgresqlLocatorSchema.safeParse(locator);
    const named = parsed.success ? parsed.data : undefined;
    if (
      collectionName !== undefined ||
      !named ||
      named.kind === 'database' ||
      named.kind === 'schema'
    ) {
      return {
        content: [
          {
            type: 'text' as const,
            text: 'A PostgreSQL pin names the locator of an object from resource_list, not a collectionName.'
          }
        ],
        isError: true
      };
    }
    // The scope guard read `dbName`: the locator names the same database.
    if (named.database !== dbName) {
      return {
        content: [{ type: 'text' as const, text: "dbName must be the locator's database." }],
        isError: true
      };
    }
    if (!pinned) {
      const removed = pins.unpin(postgresqlPinId(connectionId, locatorKey(named)));
      if (!removed) return jsonAnswer({ pinned: false, changed: false });
      broadcastEvent({ type: 'providerPins:changed', payload: { connectionId } });
      return jsonAnswer({ pinned: false, changed: true });
    }
    try {
      const { created } = pins.pinPostgresql(connectionId, named);
      if (created) broadcastEvent({ type: 'providerPins:changed', payload: { connectionId } });
      return jsonAnswer({ pinned: true, changed: created });
    } catch (error) {
      return {
        content: [{ type: 'text' as const, text: `Failed to pin: ${(error as Error).message}` }],
        isError: true
      };
    }
  }

  server.tool(
    'pin_list',
    'List all pins. A MongoDB pin is {connectionId, dbName, collectionName, pinnedAt}. A PostgreSQL pin is {connectionId, providerId: "postgresql", dbName, locator, displayName, state, pinnedAt}; state is available, unavailable (the object is gone or renamed) or unknown.',
    {},
    async () => {
      const pinned = await pinnedCollectionsModel.getAll();
      // PostgreSQL pins follow MongoDB's, as the sidebar lists them.
      // A build with no PostgreSQL lists none of its pins, as `profile_list` hides its profiles.
      const sql = providerRegistry.has('postgresql') ? pins.listPostgresqlPins().map(pinRow) : [];
      const rows = [...pinned, ...sql];
      return { content: [{ type: 'text', text: JSON.stringify(scope.filterRows(rows)) }] };
    }
  );

  server.tool(
    'pin_set',
    'Pin a collection to the Pinned section (pinned: true), or unpin it (pinned: false). For PostgreSQL, pass the locator of a table, view, routine, sequence or type from resource_list instead of collectionName. Returns {pinned, changed}: changed is false when it was already in that state.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      collectionName: z.string().optional().describe('Collection name (MongoDB)'),
      locator: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('PostgreSQL only: the locator of an item from resource_list'),
      pinned: z.boolean().describe('true to pin it, false to unpin it')
    },
    async ({ connectionId, dbName, collectionName, locator, pinned }) => {
      const missing = await missingConnection(connectionId);
      if (missing) return missing;
      const providerId = await deps.profileService.providerOf(connectionId);
      if (providerId === 'postgresql') {
        return setPostgresqlPin(connectionId, dbName, collectionName, locator, pinned);
      }
      if (collectionName === undefined || locator !== undefined) {
        return {
          content: [
            { type: 'text', text: 'A MongoDB pin names its collectionName, not a locator.' }
          ],
          isError: true
        };
      }
      // The answer says what changed, and only a change sends an event: a repeat is idempotent
      // and says so.
      if (!pinned) {
        const pin = await pins.find(connectionId, dbName, collectionName);
        // A concurrent unpin may take it between the read and the write.
        if (!pin || !pins.unpin(pin.id)) return jsonAnswer({ pinned: false, changed: false });
        broadcastEvent({
          type: 'pinnedCollections:removed',
          payload: { connectionId, dbName, collectionName }
        });
        return jsonAnswer({ pinned: false, changed: true });
      }
      try {
        const { pin, created } = pins.pin(connectionId, {
          providerId: 'mongodb',
          version: 1,
          kind: 'collection',
          database: dbName,
          collection: collectionName
        });
        if (created) {
          broadcastEvent({
            type: 'pinnedCollections:added',
            payload: { connectionId, dbName, collectionName, pinnedAt: pin.pinnedAt }
          });
        }
        return jsonAnswer({ pinned: true, changed: created, pinnedAt: pin.pinnedAt });
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to pin: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );
}
