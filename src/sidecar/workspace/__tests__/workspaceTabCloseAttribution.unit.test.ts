/**
 * Closing a tab declines the approval attached to it, and the trail has to say WHO declined.
 *
 * `WorkspaceModel` cannot see its caller, so it must not file the decision as `'user'`
 * unconditionally: an assistant calling `tab_close` on a review tab it had opened itself would
 * claim the human declined it, a wrong attribution in the one surface whose whole job is to say
 * what the AI did.
 *
 * The answer is the ambient MCP context (`mcp/activity/mcpActivityContext.ts`), which is established on
 * both paths a tool handler can reach and on nothing else. The two cases below are the two
 * callers that matter: the tRPC mutation behind the tab strip's ×, and the `tab_close` tool.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { runWithMCPActivityContext } from '@sidecar/mcp/activity/mcpActivityContext';
import { createApprovalBroker } from '@sidecar/mcp/approval/approvalBroker';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('who a tab-close attributes its rejection to', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  /** The broker the runtime binds to the model. */
  const approvalBroker = createApprovalBroker();

  /** A pending query approval bound to `tab-1`, the way `query_execute`'s review mode raises one. */
  async function pendingApprovalForTab(tabId: string): Promise<string> {
    const { approval } = await approvalBroker.request({
      kind: 'query',
      toolName: 'query_execute',
      risk: 'destructive',
      sessionId: 'session-1',
      summary: 'An AI client wants to run this query.',
      argsPreview: {},
      rawArgs: {},
      tabId
    });
    return approval.id;
  }

  beforeEach(() => {
    const ctx = createTestDatabase('tab-close-attribution');
    dbPath = ctx.path;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
    model.bindReviews(approvalBroker);

    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'tab-1', ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      VALUES ('tab-1', 'query', 'Orders', 0, 'p1',
        '{"connectionId":"c1","dbName":"shop","code":"db.orders.drop()"}',
        ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    approvalBroker.clearForTests();
    cleanupTestDatabase(dbPath);
  });

  it('credits the user when a human closes the tab', async () => {
    const approvalId = await pendingApprovalForTab('tab-1');

    await model.removeTab('tab-1');

    const settled = approvalBroker.get(approvalId);
    expect(settled?.status).toBe('rejected');
    expect(settled?.decidedBy).toBe('user');
  });

  it('does NOT credit the user when the assistant closes its own review tab', async () => {
    const approvalId = await pendingApprovalForTab('tab-1');

    // What `tab_close` runs inside: the tool wrapper establishes this store for every call.
    await runWithMCPActivityContext({}, () => model.removeTab('tab-1'));

    const settled = approvalBroker.get(approvalId);
    expect(settled?.status).toBe('rejected');
    expect(settled?.decidedBy).toBe('system');
  });
});
