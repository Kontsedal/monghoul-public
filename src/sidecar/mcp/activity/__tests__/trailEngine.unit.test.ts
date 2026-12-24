import { describe, expect, it } from 'bun:test';
import { summarizeMCPArgs } from '@sidecar/mcp/activity/mcpArgsSummary';
import { trailEngineOf, UNKNOWN_TRAIL_ENGINE } from '@sidecar/mcp/activity/trailEngine';
import type { ApprovalBroker, ApprovalRequestInput } from '@sidecar/mcp/approval/approvalContract';
import { createApprovalGate } from '@sidecar/mcp/approval/approvalGate';

/**
 * The engine of a workspace tool's code in the trail: the lookup from the connection or the tab,
 * the size only when it fails, the engine beside the arguments and never in them, and the same
 * redaction on a gated call's card.
 */

const deps = (
  providerOf: (connectionId: string) => Promise<string | undefined>,
  target: { connectionId?: string } = {}
) => ({ scope: { targetOf: async () => target }, providerOf });

describe('trailEngineOf', () => {
  it("looks up the engine of the call's connection or tab", async () => {
    const redis = async () => 'redis';
    expect(await trailEngineOf('workspace_update', { connectionId: 'r1' }, deps(redis))).toBe(
      'redis'
    );
    expect(
      await trailEngineOf('workspace_update', { tabId: 't1' }, deps(redis, { connectionId: 'r1' }))
    ).toBe('redis');
  });

  it('needs no lookup for another tool or a call that names its engine', async () => {
    const never = async () => {
      throw new Error('no lookup');
    };
    expect(await trailEngineOf('query_execute', { connectionId: 'r1' }, deps(never))).toBe(
      undefined
    );
    expect(
      await trailEngineOf('favorite_save', { connectionId: 'r1', providerId: 'redis' }, deps(never))
    ).toBe(undefined);
  });

  it('a call whose tab is gone or unknown is unknown: no engine, so the size only', async () => {
    const never = async () => {
      throw new Error('no lookup');
    };
    for (const name of ['workspace_open', 'workspace_update', 'favorite_save']) {
      expect(await trailEngineOf(name, { tabId: 'gone' }, deps(never))).toBe(UNKNOWN_TRAIL_ENGINE);
    }
  });

  it('a failed lookup or a connection with no engine is unknown, and never stops the call', async () => {
    const fails = async (): Promise<string | undefined> => {
      throw new Error('the store is locked');
    };
    expect(await trailEngineOf('workspace_update', { connectionId: 'r1' }, deps(fails))).toBe(
      UNKNOWN_TRAIL_ENGINE
    );
    expect(
      await trailEngineOf(
        'workspace_update',
        { connectionId: 'gone' },
        deps(async () => undefined)
      )
    ).toBe(UNKNOWN_TRAIL_ENGINE);
  });
});

describe("the trail's summary of an engine's code", () => {
  const args = { tabId: 't1', code: 'AUTH admin hunter2' };

  it('takes the engine beside the args and shows no providerId the assistant did not send', () => {
    for (const mode of ['summary', 'full'] as const) {
      const result = summarizeMCPArgs('workspace_update', args, mode, 'redis');
      expect(JSON.stringify(result), mode).not.toContain('hunter2');
      expect(result.summary).toEqual({ tabId: 't1', code: 'AUTH <hidden> <hidden>' });
      if (mode === 'full') expect(result.full).not.toHaveProperty('providerId');
    }
  });

  it('keeps only the size of a code whose engine is unknown: the SQL rules would keep AUTH', () => {
    // The default redaction is SQL's, which keeps an unquoted password.
    expect(summarizeMCPArgs('workspace_update', args, 'summary').summary['code']).toBe(
      'AUTH admin hunter2'
    );
    for (const mode of ['summary', 'full'] as const) {
      const result = summarizeMCPArgs('workspace_update', args, mode, UNKNOWN_TRAIL_ENGINE);
      expect(JSON.stringify(result), mode).not.toContain('hunter2');
      expect(result.summary['code']).toBe('string(18)');
    }
  });

  it("a gated call's card and its audit row take the engine too", async () => {
    let captured: ApprovalRequestInput | undefined;
    const gate = createApprovalGate({
      broker: {
        request: async (input: ApprovalRequestInput) => {
          captured = input;
          return { approval: { id: 'a1' }, rejectedAtCapacity: true, coalesced: false };
        }
      } as unknown as ApprovalBroker,
      scope: { rejectOutOfScope: async () => null, targetOf: async () => ({}) } as never,
      writeProtection: { check: async () => null },
      connectionService: { getById: async () => undefined } as never,
      subjects: { resolve: async () => undefined },
      activity: {} as never,
      notify: () => {},
      newOperationId: () => 'gen1.op-1'
    });
    await gate.gate({
      name: 'workspace_update',
      risk: 'write',
      toolArgs: args,
      extra: undefined,
      run: async () => ({ content: [] }),
      engine: 'redis'
    });
    expect(captured?.argsPreview).toEqual({ tabId: 't1', code: 'AUTH <hidden> <hidden>' });
    expect(captured?.engine).toBe('redis');
    expect(captured?.rawArgs).toEqual(args);
  });
});
