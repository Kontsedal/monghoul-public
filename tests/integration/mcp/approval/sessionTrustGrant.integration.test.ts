import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { __clearSessionTrustForTests, trustToolForSession } from '@sidecar/mcp/access/sessionTrust';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * "Allow for session" end to end: an assistant's call asks, the user answers through the route the
 * renderer calls, and the next call of the same tool on the same session either asks again or
 * runs. A click that lands on a settled request must leave the next call asking.
 */
describe('MCP session trust from an approval', () => {
  let app: TestApp;
  let mcp: Client;
  const restoreEnv: Array<[string, string | undefined]> = [];

  function setEnv(name: string, value: string): void {
    restoreEnv.push([name, process.env[name]]);
    process.env[name] = value;
  }

  beforeEach(async () => {
    app = await createTestApp(`mcp-trust-${Math.random().toString(36).slice(2, 8)}`);
    // Connect first: the connect enables the tools, which is a workspace call that would ask.
    mcp = await app.connectMCP({ sessionId: 'trust-session' });
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'ask', appDelete: 'ask', database: 'ask' }
    });
  });

  afterEach(async () => {
    for (const [name, value] of restoreEnv.reverse()) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    restoreEnv.length = 0;
    __clearSessionTrustForTests();
    await app.cleanup();
  });

  function statusOf(result: unknown): string | undefined {
    const text = (result as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? '';
    try {
      return (JSON.parse(text) as { status?: string }).status;
    } catch {
      return text;
    }
  }

  async function waitForStatus(approvalId: string, status: string): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const recent = app.runtime.approvalBroker.get(approvalId);
      if (recent?.status === status) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Approval ${approvalId} never reached ${status}`);
  }

  const toast = () =>
    mcp.callTool({ name: 'toast_show', arguments: { message: 'hello', level: 'info' } });

  it('runs the next call with no question after an approval with trust', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');

    const first = await toast();
    expect(statusOf(first)).toBe('pending_approval');
    const [pending] = await app.caller.mcp.listPendingApprovals();
    expect(pending?.toolName).toBe('toast_show');

    const result = await app.caller.mcp.resolveApproval({
      approvalId: pending!.id,
      decision: 'approved',
      trustForSession: true
    });
    expect(result.applied).toBe(true);

    expect(statusOf(await toast())).toBe('Toast shown');
    expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
  });

  it('keeps asking after a trusting approve of a request that already expired', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    setEnv('MONGHOUL_MCP_APPROVAL_TTL_MS', '60');

    const first = await toast();
    expect(statusOf(first)).toBe('pending_approval');
    const [pending] = await app.caller.mcp.listPendingApprovals();
    await waitForStatus(pending!.id, 'expired');

    const result = await app.caller.mcp.resolveApproval({
      approvalId: pending!.id,
      decision: 'approved',
      trustForSession: true
    });
    expect(result.applied).toBe(false);

    setEnv('MONGHOUL_MCP_APPROVAL_TTL_MS', '60000');
    expect(statusOf(await toast())).toBe('pending_approval');
    expect((await app.caller.mcp.listPendingApprovals()).map((a) => a.toolName)).toEqual([
      'toast_show'
    ]);
  });

  it('keeps asking after a trusting approve of a request another window declined', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');

    await toast();
    const [pending] = await app.caller.mcp.listPendingApprovals();
    await app.caller.mcp.resolveApproval({ approvalId: pending!.id, decision: 'rejected' });

    const result = await app.caller.mcp.resolveApproval({
      approvalId: pending!.id,
      decision: 'approved',
      trustForSession: true
    });
    expect(result.applied).toBe(false);

    expect(statusOf(await toast())).toBe('pending_approval');
  });

  describe('a tighter setting after the grant', () => {
    const ASK = { workspace: 'ask', appDelete: 'ask', database: 'ask' } as const;

    async function trustToast(): Promise<void> {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');
      await toast();
      const [pending] = await app.caller.mcp.listPendingApprovals();
      await app.caller.mcp.resolveApproval({
        approvalId: pending!.id,
        decision: 'approved',
        trustForSession: true
      });
      expect(statusOf(await toast())).toBe('Toast shown');
    }

    it('asks again once the tool is set to Ask', async () => {
      await trustToast();

      await app.caller.mcp.updateSettings({
        toolPolicy: { ...ASK, toolOverrides: { toast_show: 'ask' } }
      });

      expect(statusOf(await toast())).toBe('pending_approval');
    });

    it('asks again once its row is set to Allow and back to Ask', async () => {
      await trustToast();

      await app.caller.mcp.updateSettings({ toolPolicy: { ...ASK, workspace: 'allow' } });
      await app.caller.mcp.updateSettings({ toolPolicy: ASK });

      expect(statusOf(await toast())).toBe('pending_approval');
    });

    it('keeps the grant when the change leaves its row and its override alone', async () => {
      await trustToast();

      await app.caller.mcp.updateSettings({ toolPolicy: { ...ASK, database: 'allow' } });

      expect(statusOf(await toast())).toBe('Toast shown');
    });

    it('refuses a trusted tool on a target the scope no longer allows', async () => {
      const connectionId = seedConnection(app, {
        name: 'scoped',
        uri: 'mongodb://localhost:27025'
      });
      trustToolForSession('trust-session', 'mongodb_map_set_verdict');

      await app.caller.mcp.updateSettings({ scope: { mode: 'selected', connections: [] } });

      const result = await mcp.callTool({
        name: 'mongodb_map_set_verdict',
        arguments: { connectionId, dbName: 'shop', action: 'confirm', relationshipId: 'r1' }
      });
      expect((result as { isError?: boolean }).isError).toBe(true);
      expect(JSON.stringify(result)).toMatch(/scope/i);
      expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
    });

    it('asks for a trusted tool once its target is write-protected', async () => {
      const locked = seedConnection(app, {
        name: 'locked',
        uri: 'mongodb://localhost:27025',
        writeProtection: { enabled: true }
      });
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');
      // The broker never grants trust on a copy; this grant stands in for any that exists.
      trustToolForSession('trust-session', 'mongodb_collection_copy');

      const result = await mcp.callTool({
        name: 'mongodb_collection_copy',
        arguments: {
          sourceConnectionId: locked,
          sourceDbName: 'shop',
          sourceCollectionName: 'orders',
          targetConnectionId: locked,
          targetDbName: 'shop',
          targetCollectionName: 'orders_copy'
        }
      });

      expect(statusOf(result)).toBe('pending_approval');
      const [pending] = await app.caller.mcp.listPendingApprovals();
      expect(pending?.writeProtection?.connectionName).toBe('locked');
    });
  });
});
