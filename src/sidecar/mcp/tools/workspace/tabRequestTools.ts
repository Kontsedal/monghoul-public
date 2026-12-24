/**
 * The tools that write a tab's request: `workspace_open` and `workspace_update`. Neither runs it.
 */
import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CAPABILITY_UNAVAILABLE } from '@shared/providers/providerErrors';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import { postgresqlRequestSchema } from '../../../providers/postgresql/contract/postgresqlRequestSchema';
import { setMCPActivityContext } from '../../activity/mcpActivityContext';
import { jsonAnswer, profileNotFound } from '../../answers/toolAnswers';
import { errorJson } from '../../approval/approvalGate';
import type { MCPToolContext } from '../../mcpToolContext';
import { CLICKHOUSE_NO_SCHEMA_TEXT } from '../browsing/clickhouseBrowsing';
import { SQLITE_NO_SCHEMA_TEXT, SQLITE_ONLY_MAIN_TEXT } from '../browsing/sqliteBrowsing';
import { updateConsole } from './redisConsoleView';
import { openSqlDraft, updateSqlDraft } from './sqlDrafts';
import { tabUnavailable } from './tabUnavailable';

/** Undefined for MongoDB and engines with no MCP draft route. */
function sqlEngineOf(deps: MCPToolContext, providerId: string) {
  if (providerId === 'mongodb') return undefined;
  const adapter = deps.sqlProviders?.of(providerId);
  if (adapter) return { providerId: adapter.providerId, requestSchema: adapter.requestSchema };
  return providerId === 'postgresql'
    ? { providerId: 'postgresql' as const, requestSchema: postgresqlRequestSchema }
    : undefined;
}

export function registerWorkspaceOpen(server: MCPServer, deps: MCPToolContext) {
  const { connectionService, workspaceModel } = deps;

  server.tool(
    'workspace_open',
    'Create a new query tab without executing it. The tab appears in the app UI for the user to see. Returns the tab object with its id. Use query_execute instead if you want to run the query immediately. For a PostgreSQL, ClickHouse or SQLite connection the tab is a SQL draft: code is the SQL; for PostgreSQL, schema sets its search path (none for the default); the dbName of a SQLite draft is main.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      code: z.string().describe('Query code'),
      title: z.string().optional().describe('Tab title'),
      schema: z.string().optional().describe('PostgreSQL only: the schema of the search path')
    },
    async ({ connectionId, dbName, code, title, schema }) => {
      // An unknown connection is refused, as `query_execute` does.
      const providerId = await deps.profileService.providerOf(connectionId);
      if (providerId === undefined) return profileNotFound(`Connection ${connectionId} not found`);
      const engine = sqlEngineOf(deps, providerId);
      if (engine) {
        // ClickHouse has no schema level.
        if (engine.providerId === 'clickhouse' && schema !== undefined) {
          return { content: [{ type: 'text', text: CLICKHOUSE_NO_SCHEMA_TEXT }], isError: true };
        }
        // SQLite has one database, main, and no schema.
        if (engine.providerId === 'sqlite') {
          if (schema !== undefined) {
            return { content: [{ type: 'text', text: SQLITE_NO_SCHEMA_TEXT }], isError: true };
          }
          if (dbName !== 'main') {
            return { content: [{ type: 'text', text: SQLITE_ONLY_MAIN_TEXT }], isError: true };
          }
        }
        return openSqlDraft(workspaceModel, engine, { connectionId, dbName, code, title, schema });
      }
      if (schema !== undefined) {
        return {
          content: [{ type: 'text', text: 'schema is for PostgreSQL only.' }],
          isError: true
        };
      }
      if (!(await connectionService.getById(connectionId))) {
        return profileNotFound(`Connection ${connectionId} not found`);
      }
      const tab = await workspaceModel.addQueryTab({
        connectionId,
        dbName,
        code,
        title: title || 'New Query',
        source: 'mcp'
      });
      setMCPActivityContext({ tabId: tab.id });
      return { content: [{ type: 'text', text: JSON.stringify(tab) }] };
    }
  );
}

export function registerWorkspaceUpdate(server: MCPServer, deps: MCPToolContext) {
  const { workspaceModel, approvalBroker } = deps;

  server.tool(
    'workspace_update',
    "Update the query code of a tab. Pass expectedRevision, the tab's codeRevision from tab_get or workspace_get (a SQL draft's requestRevision, a Redis console's console.requestRevision), so a newer edit by the user is not overwritten: a stale one answers REQUEST_CONFLICT with the current revision and code, and writes nothing. Returns {updated: true, revision}.",
    {
      tabId: z.string().describe('Tab ID'),
      code: z.string().describe('New query code'),
      expectedRevision: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("The tab's codeRevision this edit is based on")
    },
    async ({ tabId, code, expectedRevision }) => {
      // Code under review does not change until the decision or expiry.
      if (approvalBroker.findByTabId(tabId)?.status === 'pending') {
        return errorJson({
          status: 'error',
          code: 'TAB_UNDER_REVIEW',
          error: "This tab's query is under the user's review and cannot change until they decide."
        });
      }
      // A closed tab is not found: an edit there would come back with the tab's restore.
      if (!(await workspaceModel.isTabOpen(tabId))) {
        return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      }
      const draft = await workspaceModel.getTab(tabId);
      if (draft?.type === 'provider-query') {
        if (draft.unavailable) return tabUnavailable();
        // MCP edits the draft of each SQL engine it has a request schema of.
        const engine = sqlEngineOf(deps, draft.providerId);
        if (!engine) {
          return errorJson({
            status: 'error',
            code: CAPABILITY_UNAVAILABLE,
            error: `workspace_update cannot edit a ${draft.providerId} draft in this version.`
          });
        }
        return updateSqlDraft(workspaceModel, engine.requestSchema, draft, code, expectedRevision);
      }
      if (draft?.type === 'redis') {
        if (draft.unavailable) return tabUnavailable();
        return updateConsole(workspaceModel, draft, code, expectedRevision);
      }
      const result = await workspaceModel.updateTabCode(tabId, code, expectedRevision);
      if (result.status === 'missing') {
        const tab = await workspaceModel.getTab(tabId);
        if (tab?.type === 'query' && tab.payloadUnavailable) return tabUnavailable();
        return {
          content: [{ type: 'text', text: tab ? 'Not a query tab' : 'Tab not found' }],
          isError: true
        };
      }
      // Stale base: nothing is written and the answer carries the current tab.
      if (result.status === 'conflict') {
        return errorJson({
          status: 'error',
          code: 'REQUEST_CONFLICT',
          revision: result.revision,
          currentCode: result.code,
          message: 'The tab changed after the revision this edit is based on. Nothing was written.'
        });
      }
      // The new revision lets the window's save lane avoid a false conflict.
      broadcastEvent({
        type: 'workspace:tab-updated',
        payload: { tabId, changes: { code, codeRevision: result.revision } }
      });
      return jsonAnswer({ updated: true, revision: result.revision });
    }
  );
}
