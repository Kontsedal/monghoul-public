import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { z } from 'zod';
import type { WorkspaceModel } from '../../../workspace/workspaceModel';
import { setMCPActivityContext } from '../../activity/mcpActivityContext';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import { errorJson } from '../../approval/approvalGate';

/**
 * `workspace_open` and `workspace_update` for a SQL connection: a SQL draft
 * with no run. The tools keep their flat arguments for every
 * engine: `dbName` is the draft's database and `code` its SQL text, so the scope guard and the
 * audit row read them as they read a MongoDB call. The request is validated by the engine's own
 * request schema (`SqlProviderAdapter.requestSchema`), and the write is the route's own save,
 * which tells every window.
 */

const DEFAULT_TITLE = 'New Query';

function invalid(message: string): MCPToolResult {
  return errorJson({ status: 'error', code: 'INVALID_REQUEST', error: message });
}

export async function openSqlDraft(
  workspaceModel: Pick<WorkspaceModel, 'addProviderTab'>,
  engine: { providerId: SqlRequest['providerId']; requestSchema: z.ZodType<SqlRequest> },
  input: { connectionId: string; dbName: string; code: string; title?: string; schema?: string }
): Promise<MCPToolResult> {
  const request = engine.requestSchema.safeParse({
    version: 1,
    providerId: engine.providerId,
    kind: 'sql',
    database: input.dbName,
    schema: input.schema ?? null,
    text: input.code,
    parameters: []
  } satisfies SqlRequest);
  if (!request.success) return invalid(request.error.issues[0]?.message ?? 'Invalid request');
  const tab = await workspaceModel.addProviderTab({
    connectionId: input.connectionId,
    title: input.title || DEFAULT_TITLE,
    request: request.data,
    origin: 'mcp'
  });
  setMCPActivityContext({ tabId: tab.id });
  return { content: [{ type: 'text', text: JSON.stringify(tab) }] };
}

export async function updateSqlDraft(
  workspaceModel: Pick<WorkspaceModel, 'saveProviderRequest'>,
  requestSchema: z.ZodType<SqlRequest>,
  tab: ProviderQueryTab,
  code: string,
  expectedRevision: number | undefined
): Promise<MCPToolResult> {
  // A new text clears the saved values, so an assistant cannot write `SELECT $1::text` over the
  // user's draft and read a value back after the user runs it. The same text
  // keeps them.
  const request = requestSchema.safeParse({
    ...tab.request,
    text: code,
    ...(code === tab.request.text ? {} : { parameters: [] })
  });
  if (!request.success) return invalid(request.error.issues[0]?.message ?? 'Invalid request');
  const saved = await workspaceModel.saveProviderRequest(
    tab.id,
    expectedRevision ?? tab.requestRevision,
    request.data
  );
  if (saved.status === 'conflict') {
    return errorJson({
      status: 'error',
      code: 'REQUEST_CONFLICT',
      revision: saved.requestRevision,
      currentCode: saved.request.text,
      message: 'The tab changed after the revision this edit is based on. Nothing was written.'
    });
  }
  return jsonAnswer({ updated: true, revision: saved.requestRevision });
}
