import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { __clearSessionTrustForTests } from '@sidecar/mcp/access/sessionTrust';
import { CANCELLED_BY_APP_TEXT } from '@sidecar/mcp/answers/operationAnswers';
import type { ApprovalBroker } from '@sidecar/mcp/approval/approvalContract';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A request waits for the user while the settings change under it. A change that no longer allows
 * the request refuses it at once, and an approval that lands after runs nothing. A change that
 * still allows it, such as a row set to Ask, leaves it for the user to decide.
 */

const ASK = { workspace: 'ask', appDelete: 'ask', database: 'ask' } as const;

let app: TestApp;
let mcp: Client;
let broker: ApprovalBroker;
let connectionId: string;
const restoreEnv: Array<[string, string | undefined]> = [];

function setEnv(name: string, value: string): void {
  restoreEnv.push([name, process.env[name]]);
  process.env[name] = value;
}

beforeEach(async () => {
  app = await createTestApp(`mcp-revoked-${Math.random().toString(36).slice(2, 8)}`);
  broker = app.runtime.approvalBroker;
  mcp = await app.connectMCP({ sessionId: 'revoked-session' });
  await app.caller.mcp.updateSettings({ toolPolicy: ASK });
  connectionId = seedConnection(app, { name: 'revoked', uri: 'mongodb://localhost:27025' });
  // The call answers `pending_approval` at once, so each case decides with nobody holding.
  setEnv('MONGHOUL_MCP_HOLD_MS', '20');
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

function jsonOf(result: unknown): Record<string, unknown> {
  const text = (result as { content: { text: string }[] }).content[0]?.text ?? '';
  return JSON.parse(text) as Record<string, unknown>;
}

/** A `pin_set` call that waits for the user: a workspace write in the `pinned` group. */
async function heldPin(): Promise<{ approvalId: string; operationId: string }> {
  const answer = jsonOf(
    await mcp.callTool({
      name: 'pin_set',
      arguments: { connectionId, dbName: 'shop', collectionName: 'orders', pinned: true }
    })
  );
  expect(answer['status']).toBe('pending_approval');
  return answer as unknown as { approvalId: string; operationId: string };
}

async function settled(approvalId: string): Promise<string | undefined> {
  for (let i = 0; i < 300; i++) {
    const status = broker.get(approvalId)?.status;
    if (status !== 'approved' && status !== 'executing') return status;
    await Bun.sleep(10);
  }
  return broker.get(approvalId)?.status;
}

/** Approve as the renderer does, and say what became of the request. */
async function approve(approvalId: string) {
  const result = await app.caller.mcp.resolveApproval({ approvalId, decision: 'approved' });
  return { applied: result.applied, status: await settled(approvalId) };
}

async function operationGet(operationId: string): Promise<Record<string, unknown>> {
  return jsonOf(await mcp.callTool({ name: 'operation_get', arguments: { operationId } }));
}

describe('a setting that no longer allows a waiting request', () => {
  it('refuses it when its tool is switched off, and an approval runs nothing', async () => {
    const held = await heldPin();

    await app.caller.mcp.updateSettings({ blockedTools: ['pin_set'] });

    expect(broker.get(held.approvalId)).toMatchObject({ status: 'rejected', decidedBy: 'system' });
    expect(await approve(held.approvalId)).toEqual({ applied: false, status: 'rejected' });
    const answer = await operationGet(held.operationId);
    expect(answer['state']).toBe('rejected');
    expect((answer['error'] as { message: string }).message).toBe(CANCELLED_BY_APP_TEXT);
  });

  it('refuses it when its group is switched off', async () => {
    const held = await heldPin();

    await app.caller.mcp.updateSettings({ blockedCategories: ['pinned'] });

    expect(broker.get(held.approvalId)).toMatchObject({ status: 'rejected', decidedBy: 'system' });
    expect(await approve(held.approvalId)).toEqual({ applied: false, status: 'rejected' });
  });

  it('leaves a request of another tool waiting when one tool is switched off', async () => {
    const held = await heldPin();

    await app.caller.mcp.updateSettings({ blockedTools: ['favorite_save'] });

    expect(broker.get(held.approvalId)?.status).toBe('pending');
    expect(await approve(held.approvalId)).toEqual({ applied: true, status: 'completed' });
  });

  it('refuses it when the scope no longer reaches its target', async () => {
    const held = await heldPin();

    await app.caller.mcp.updateSettings({ scope: { mode: 'selected', connections: [] } });

    expect(broker.get(held.approvalId)).toMatchObject({ status: 'rejected', decidedBy: 'system' });
    expect(await approve(held.approvalId)).toEqual({ applied: false, status: 'rejected' });
  });

  it('expires it when AI access is stopped', async () => {
    const held = await heldPin();

    await app.caller.mcp.updateSettings({ enabled: false });

    expect(broker.get(held.approvalId)).toMatchObject({ status: 'expired', decidedBy: 'system' });
    expect(await approve(held.approvalId)).toEqual({ applied: false, status: 'expired' });
  });
});

describe('a setting that still allows a waiting request', () => {
  it('leaves it waiting when its row is set to Ask, and an approval runs it', async () => {
    const held = await heldPin();

    // Allow and back, then the tool's own answer: each save rewrites the policy it runs under.
    await app.caller.mcp.updateSettings({ toolPolicy: { ...ASK, workspace: 'allow' } });
    await app.caller.mcp.updateSettings({ toolPolicy: ASK });
    await app.caller.mcp.updateSettings({
      toolPolicy: { ...ASK, toolOverrides: { pin_set: 'ask' } }
    });

    expect(broker.get(held.approvalId)?.status).toBe('pending');
    expect(await approve(held.approvalId)).toEqual({ applied: true, status: 'completed' });
  });
});
