import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { callTool } from '@tests/helpers/app/mcpV2';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The trail of a workspace tool whose tab is gone, through the tool wrapper (1): the call names no
 * connection, so the code's engine is not known and the trail keeps its size only. The SQL
 * redaction would keep a Redis `AUTH` password. No database is needed.
 */

describe('the trail of a code whose tab is gone', () => {
  let app: TestApp;
  let mcp: Client;

  beforeEach(async () => {
    app = await createTestApp(`mcp-trail-${Math.random().toString(36).slice(2, 8)}`);
    mcp = await app.connectMCP();
  });
  afterEach(() => app.cleanup());

  const trail = () =>
    JSON.stringify([
      app.sqlite.query('SELECT args_summary, args_full FROM mcp_activity').all(),
      app.runtime.approvalBroker.listPending()
    ]);

  for (const mode of ['summary', 'full'] as const) {
    it(`${mode}: a workspace_update of a deleted tab keeps no AUTH password`, async () => {
      await app.caller.mcp.updateSettings({
        activityArgsMode: mode,
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
      });
      const answer = await callTool(mcp, 'workspace_update', {
        tabId: 'deleted-tab',
        code: 'AUTH admin hunter2'
      });
      expect(answer.isError).toBe(true);
      const rows = app.sqlite
        .query("SELECT args_summary FROM mcp_activity WHERE tool_name = 'workspace_update'")
        .all();
      expect(rows.length).toBeGreaterThan(0);
      expect(trail()).not.toContain('hunter2');
      expect(trail()).toContain('string(18)');
    });
  }

  it('a gated workspace_update of an unknown tab shows no AUTH password on its card', async () => {
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'ask', appDelete: 'allow', database: 'allow' }
    });
    const call = callTool(mcp, 'workspace_update', {
      tabId: 'unknown-tab',
      code: 'AUTH admin hunter2'
    });
    let pending: Awaited<ReturnType<TestApp['caller']['mcp']['listPendingApprovals']>> = [];
    for (let poll = 0; poll < 50 && pending.length === 0; poll++) {
      pending = await app.caller.mcp.listPendingApprovals();
      await Bun.sleep(20);
    }
    expect(JSON.stringify(pending)).not.toContain('hunter2');
    expect(trail()).not.toContain('hunter2');
    // The card is declined and the call ends before the app closes: a call left waiting rejects
    // with "Connection closed" at the cleanup, an error between tests (gate bl-9).
    for (const card of pending) {
      await app.caller.mcp.resolveApproval({ approvalId: card.id, decision: 'rejected' });
    }
    const answer = await call;
    expect(answer.isError).toBe(true);
    expect(trail()).not.toContain('hunter2');
  });
});
