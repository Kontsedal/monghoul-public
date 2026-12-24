import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  fromMongoProfileInput,
  sessionPasswordOf
} from '@shared/providers/mongodb/mongoProfileInput';
import type { WriteProtectionInput } from '@shared/writeProtection';
import { z } from 'zod';
import { withOperation } from '../../operations/withOperation';
import { broadcastEvent } from '../../platform/eventBus';
import {
  favoritesChoiceSchema,
  mongoProfileInputSchema
} from '../../providers/profile/profileInputSchema';
import { ProfileNameTakenError } from '../../providers/profile/providerProfilesService';
import type { MCPScopeGuard } from '../access/mcpScopeGuard';
import { jsonAnswer, profileNotFound } from '../answers/toolAnswers';
import type { MCPToolContext } from '../mcpToolContext';

/**
 * What `profile_list` says about a connection the user has write-protected.
 *
 * Absent entirely when nothing is protected, which is the common case and must cost nothing —
 * this is the payload of the most-called tool in the product.
 */
interface WriteProtectionReport {
  /** Every destructive operation on this connection is protected, whatever it targets. */
  everything?: true;
  /** The protected databases this client is allowed to know about — see below. */
  databases?: string[];
  /** Protected collection NAMES, connection-wide and unqualified, as the user set them. */
  collections?: string[];
  note: string;
}

const PROTECTION_NOTE =
  'A destructive query aimed here always needs the user to approve it in a tab, whatever the ' +
  'permissions say and even when query tabs are turned off. Reading, and copying OUT of this ' +
  'connection, are unaffected.';

/**
 * The user's write-protection setting, as much of it as this client may be told. Knowing it first
 * lets an assistant offer to prepare a query for approval instead of springing one; it grants
 * nothing, because `writeGuard.ts` enforces the protection either way.
 *
 * `protectedDatabases` is filtered through the access scope, so a read cannot leak a database name
 * the allowlist hides (`mcpServer.ts` checks scope before policy). Filtering may empty the list, so
 * `everything` is decided from the raw config (both lists empty) before filtering, and an emptied
 * list does not read as a blanket protection.
 */
function reportWriteProtection(
  writeProtection: WriteProtectionInput | undefined,
  connectionId: string,
  scope: MCPScopeGuard
): WriteProtectionReport | undefined {
  if (writeProtection?.enabled !== true) return undefined;

  const databases = writeProtection.protectedDatabases ?? [];
  const collections = writeProtection.protectedCollections ?? [];
  if (databases.length === 0 && collections.length === 0) {
    return { everything: true, note: PROTECTION_NOTE };
  }

  const visible = databases.filter((name) => scope.allowsDatabase(connectionId, name));
  return {
    ...(visible.length > 0 ? { databases: visible } : {}),
    ...(collections.length > 0 ? { collections } : {}),
    note: PROTECTION_NOTE
  };
}

export function registerConnectionTools(server: MCPServer, deps: MCPToolContext) {
  const { connectionService, profileService, operationsModel, scope } = deps;

  server.tool(
    'profile_list',
    'List saved connections with their cached database and collection names. Call resource_list to fetch the live names. Each connection has providerId, its database type. When the user has restricted MCP access, only the connections and databases you may use are listed. A connection the user has write-protected carries a `writeProtection` object naming what it covers — `everything`, or specific `databases` and `collections`; the key is absent when nothing is protected. Check it before writing a destructive query: one aimed at protected scope always has to be approved by the user in a tab, so offer to prepare it rather than springing an approval on them.',
    {},
    async () => {
      // This is the AI's map of the world, so it must show only what the scope
      // reaches — anything else it discovers here it can only be denied on.
      // The profile summaries, not the nested read; the cached names come from the
      // catalog, which hides a listing an endpoint edit left unverified. A profile of a provider
      // this build does not register stays hidden, as in every listing.
      // A profile that needs its password typed is still one the user has.
      const profiles = (await profileService.list()).filter(
        (p) => p.availability !== 'unsupported' && scope.allowsConnection(p.id)
      );
      const result = await Promise.all(
        profiles.map(async (profile) => {
          const base = {
            id: profile.id,
            name: profile.name,
            color: profile.color,
            providerId: profile.providerId
          };
          if (profile.providerId !== 'mongodb') return base;
          const connection = await connectionService.getById(profile.id);
          const writeProtection = reportWriteProtection(
            connection?.writeProtection,
            profile.id,
            scope
          );
          const names = (await connectionService.getDatabases(profile.id))
            .map((db) => db.name)
            .filter((name) => scope.allowsDatabase(profile.id, name));
          const databases = await Promise.all(
            names.map(async (name) => ({
              name,
              collections: (await connectionService.getCollections(profile.id, name)).map(
                (col) => col.name
              )
            }))
          );
          // Omitted rather than `undefined`-valued: an unprotected connection has no key.
          return { ...base, databases, ...(writeProtection ? { writeProtection } : {}) };
        })
      );
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    'profile_test',
    'Test connectivity to a MongoDB server by URI. Returns success or an error message. Does not save the connection.',
    {
      uri: z.string().describe('MongoDB connection URI'),
      name: z.string().describe('Connection name')
    },
    async ({ uri, name }) => {
      try {
        await withOperation(
          operationsModel,
          { kind: 'testConnection', title: `Testing connection ${name}` },
          (signal) => profileService.test({ uri, name }, signal)
        );
        return { content: [{ type: 'text', text: 'Connection successful' }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Connection failed: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  // The connection editor's own input: the strict MongoDB profile with the
  // SecretUpdate intents, through the service owner's create, as `providerProfiles.create` does.
  server.tool(
    'profile_create',
    'Save a new MongoDB connection. `profile` is the same input the connection editor saves: every field is present, with null for one that is not set, and each secret is {action: "set", value, persist} or {action: "keep"}. Returns {id, name, color}. The name must be unique across all connections.',
    {
      profile: mongoProfileInputSchema.describe('The connection, as the connection editor saves it')
    },
    async ({ profile: input }) => {
      // The name check is the profile service's, the same
      // rule the tRPC twin runs. A rule throws, and the tool contract is to
      // answer, so the throw becomes this tool's `isError` reply.
      try {
        const { profile } = await profileService.create(fromMongoProfileInput(input), {
          sessionPassword: sessionPasswordOf(input)
        });
        broadcastEvent({ type: 'connectionTree:invalidate' });
        // A safe summary: the stored profile carries the URI, which can hold a password.
        return jsonAnswer({ id: profile.id, name: profile.name, color: profile.color ?? null });
      } catch (error) {
        const text =
          error instanceof ProfileNameTakenError
            ? `Connection "${input.name}" already exists`
            : (error as Error).message;
        return { content: [{ type: 'text', text }], isError: true };
      }
    }
  );

  server.tool(
    'profile_delete',
    'Delete a MongoDB connection. `favorites` says what happens to the saved queries of the connection: "keep" (the default) keeps them with no connection, {moveTo: connectionId} moves them to another connection of the same database type.',
    {
      connectionId: z.string().describe('Connection ID'),
      favorites: favoritesChoiceSchema
        .optional()
        .describe('"keep" (default), or {moveTo: connectionId}')
    },
    async ({ connectionId, favorites }) => {
      // Its tRPC twin calls `requireConnection` and answers NOT_FOUND. The same check here keeps
      // a mistyped id from answering "Connection deleted", which reads as a real delete.
      if (!(await connectionService.getById(connectionId))) {
        return profileNotFound(`Connection ${connectionId} not found`);
      }
      // `mcpScopeGuard.ts` checked the move target and the queries it would move against the
      // scope before the gate.
      const choice = favorites ?? 'keep';
      // The profile service runs the delete and its cleanup and events for both transports,
      // with the favorites choice the connection's delete dialog offers.
      try {
        await profileService.delete(connectionId, choice);
      } catch (error) {
        return { content: [{ type: 'text', text: (error as Error).message }], isError: true };
      }
      return { content: [{ type: 'text', text: 'Connection deleted' }] };
    }
  );
}
