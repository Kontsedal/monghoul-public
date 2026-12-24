import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import {
  __clearSessionTrustForTests,
  isToolTrustedForSession,
  trustedToolsForSession
} from '@sidecar/mcp/access/sessionTrust';
import type { MCPActivityModel } from '@sidecar/mcp/activity/mcpActivityModel';
import {
  type ApprovalBroker,
  type ApprovalRequestInput,
  createApprovalBroker
} from '@sidecar/mcp/approval/approvalBroker';
import { createMCPRouter } from '@sidecar/mcp/mcp';
import { createCallerFactory } from '@sidecar/trpc';

/**
 * "Allow for session" is a standing grant, so it may only come out of a decision that took effect.
 * A click on a card that is already settled, or that was never eligible for trust, leaves the
 * session asking as before.
 */

const SESSION = 'session-1';
const TOOL = 'toast_show';

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Holds the event loop, so an expiry timer that is due cannot fire before the next line. */
function blockFor(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // Spin.
  }
}

function withTtl(ms: number): () => void {
  const previous = process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
  process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = String(ms);
  return () => {
    if (previous === undefined) delete process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
    else process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = previous;
  };
}

let broker: ApprovalBroker;
let nth = 0;

function request(overrides: Partial<ApprovalRequestInput> = {}) {
  nth += 1;
  return broker.request({
    kind: 'tool',
    toolName: TOOL,
    risk: 'write',
    sessionId: SESSION,
    summary: 'An AI client wants to show a toast.',
    argsPreview: {},
    rawArgs: { message: `toast ${nth}` },
    connectionId: 'conn-1',
    connectionName: 'Staging',
    ...overrides
  });
}

beforeEach(() => {
  broker = createApprovalBroker({
    activity: { record: async () => ({ id: `row-${nth}` }), resolve: async () => undefined },
    broadcast: () => undefined,
    track: () => undefined
  });
});

afterEach(() => {
  broker.clearForTests();
  __clearSessionTrustForTests();
});

describe('session trust from the approval broker', () => {
  it('grants trust when a pending approval is approved', async () => {
    const { approval } = await request();

    const result = await broker.resolve(approval.id, 'approved', 'user', { trustForSession: true });

    expect(result).toEqual({ applied: true, status: 'approved' });
    expect(trustedToolsForSession(SESSION)).toEqual([TOOL]);
  });

  it('grants nothing for an approval without the trust tick', async () => {
    const { approval } = await request();

    await broker.resolve(approval.id, 'approved', 'user');

    expect(trustedToolsForSession(SESSION)).toEqual([]);
  });

  it('grants nothing when the approval expired before the click', async () => {
    const restore = withTtl(20);
    try {
      const { approval } = await request();
      await waitMs(60);
      expect(broker.get(approval.id)?.status).toBe('expired');

      const result = await broker.resolve(approval.id, 'approved', 'user', {
        trustForSession: true
      });

      expect(result.applied).toBe(false);
      expect(isToolTrustedForSession(SESSION, TOOL)).toBe(false);
    } finally {
      restore();
    }
  });

  it('refuses, and grants nothing, when the expiry is past but its timer has not fired', async () => {
    const restore = withTtl(30);
    try {
      const { approval } = await request();
      blockFor(50);

      const result = await broker.resolve(approval.id, 'approved', 'user', {
        trustForSession: true
      });

      expect(result).toEqual({ applied: false, status: 'expired' });
      expect(broker.get(approval.id)?.status).toBe('expired');
      expect(isToolTrustedForSession(SESSION, TOOL)).toBe(false);
    } finally {
      restore();
    }
  });

  it('grants nothing when another window declined it first', async () => {
    const { approval } = await request();
    await broker.resolve(approval.id, 'rejected', 'user');

    const result = await broker.resolve(approval.id, 'approved', 'user', { trustForSession: true });

    expect(result).toEqual({ applied: false, status: 'rejected' });
    expect(isToolTrustedForSession(SESSION, TOOL)).toBe(false);
  });

  it('grants nothing when the request was cancelled before the click', async () => {
    const { approval: deleted } = await request({ connectionId: 'conn-gone' });
    const { approval: stopped } = await request();
    await broker.rejectForProfile('conn-gone');
    await broker.expireAll('mcp_disabled');

    for (const id of [deleted.id, stopped.id]) {
      const result = await broker.resolve(id, 'approved', 'user', { trustForSession: true });
      expect(result.applied).toBe(false);
    }
    expect(isToolTrustedForSession(SESSION, TOOL)).toBe(false);
  });

  it('grants nothing for a query review, which only its claim can approve', async () => {
    const { approval } = await request({
      kind: 'query',
      toolName: 'query_execute',
      risk: 'destructive',
      tabId: 'tab-1',
      configRevision: 1
    });

    const result = await broker.resolve(approval.id, 'approved', 'user', { trustForSession: true });

    expect(result.applied).toBe(false);
    expect(isToolTrustedForSession(SESSION, 'query_execute')).toBe(false);
  });

  it('approves, and grants nothing, for a call the card never offers trust on', async () => {
    const { approval: destructive } = await request({
      toolName: 'profile_delete',
      risk: 'destructive'
    });
    const { approval: protectedTarget } = await request({
      toolName: 'mongodb_map_set_verdict',
      writeProtection: { connectionName: 'Staging', target: 'shop', scope: 'database' }
    });
    const { approval: noSession } = await request({ toolName: 'tab_close', sessionId: null });

    for (const id of [destructive.id, protectedTarget.id, noSession.id]) {
      const result = await broker.resolve(id, 'approved', 'user', { trustForSession: true });
      expect(result).toEqual({ applied: true, status: 'approved' });
    }
    expect(trustedToolsForSession(SESSION)).toEqual([]);
  });
});

describe('mcp.resolveApproval', () => {
  function callerFor(approvals: ApprovalBroker) {
    const router = createMCPRouter({
      approvalBroker: approvals,
      mcpSettings: {} as MCPSettingsManager,
      mcpActivityModel: {} as MCPActivityModel,
      getMCPUrl: () => 'http://127.0.0.1:0/mcp',
      getMCPPort: () => null
    });
    return createCallerFactory(router)({});
  }

  it('grants trust for an approval that took effect', async () => {
    const { approval } = await request();

    const result = await callerFor(broker).resolveApproval({
      approvalId: approval.id,
      decision: 'approved',
      trustForSession: true
    });

    expect(result.applied).toBe(true);
    expect(isToolTrustedForSession(SESSION, TOOL)).toBe(true);
  });

  it('grants nothing for an approval that expired before the click', async () => {
    const restore = withTtl(20);
    try {
      const { approval } = await request();
      await waitMs(60);

      const result = await callerFor(broker).resolveApproval({
        approvalId: approval.id,
        decision: 'approved',
        trustForSession: true
      });

      expect(result.applied).toBe(false);
      expect(isToolTrustedForSession(SESSION, TOOL)).toBe(false);
    } finally {
      restore();
    }
  });

  it('grants nothing for an approval another window declined', async () => {
    const { approval } = await request();
    const caller = callerFor(broker);
    await caller.resolveApproval({ approvalId: approval.id, decision: 'rejected' });

    const result = await caller.resolveApproval({
      approvalId: approval.id,
      decision: 'approved',
      trustForSession: true
    });

    expect(result.applied).toBe(false);
    expect(isToolTrustedForSession(SESSION, TOOL)).toBe(false);
  });
});
