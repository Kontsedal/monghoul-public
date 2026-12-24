import { describe, expect, it } from 'bun:test';
import type { MCPWriteProtectionNotice } from '@shared/mcp/mcpApprovals';
import { firstToolText, type MCPToolResult } from '@sidecar/mcp/approval/approvalBroker';
import type { ApprovalBroker, ApprovalRequestInput } from '@sidecar/mcp/approval/approvalContract';
import {
  BLOCKED_DURING_REVIEW_TEXT,
  createApprovalGate,
  PROTECTION_CHANGED_TEXT
} from '@sidecar/mcp/approval/approvalGate';

/**
 * The deferred run of an approved tool rechecks write protection: the user approved what the card
 * showed, so a protection that appeared or moved during the review runs nothing, and one that
 * stayed the same runs.
 */

const NOTICE: MCPWriteProtectionNotice = {
  connectionName: 'Prod',
  target: 'shop.copied',
  scope: 'collection'
};

/**
 * The thunk the gate hands the broker, captured. The request is refused at capacity, so it
 * returns.
 */
async function thunkFor(
  shown: MCPWriteProtectionNotice | undefined,
  now: MCPWriteProtectionNotice | null,
  scopeDenial: MCPToolResult | null = null,
  blocked: () => boolean = () => false
): Promise<{
  execute: () => Promise<MCPToolResult>;
  runs: () => number;
  checks: () => number;
  operationId: string | undefined;
}> {
  let captured: ApprovalRequestInput | undefined;
  let runs = 0;
  let checks = 0;
  const gate = createApprovalGate({
    broker: {
      request: async (input: ApprovalRequestInput) => {
        captured = input;
        return { approval: { id: 'a1' }, rejectedAtCapacity: true, coalesced: false };
      }
    } as unknown as ApprovalBroker,
    scope: { rejectOutOfScope: async () => scopeDenial, targetOf: async () => ({}) } as never,
    writeProtection: {
      check: async () => {
        checks += 1;
        return now;
      }
    },
    isBlocked: blocked,
    connectionService: { getById: async () => undefined } as never,
    subjects: { resolve: async () => undefined },
    activity: {} as never,
    notify: () => {},
    newOperationId: () => 'gen1.op-1'
  });
  await gate.gate({
    name: 'mongodb_collection_copy',
    risk: 'write',
    toolArgs: { targetConnectionId: 'c1', targetDbName: 'shop' },
    extra: undefined,
    run: async () => {
      runs += 1;
      return { content: [{ type: 'text', text: 'copied' }] };
    },
    ...(shown === undefined ? {} : { writeProtection: shown })
  });
  const execute = captured?.execute;
  if (!execute) throw new Error('the gate passed no thunk');
  return { execute, runs: () => runs, checks: () => checks, operationId: captured?.operationId };
}

const textOf = (result: MCPToolResult) => firstToolText(result) ?? '';

describe('an approved tool rechecks write protection before it runs', () => {
  it('runs when nothing is protected now', async () => {
    const t = await thunkFor(undefined, null);
    expect(textOf(await t.execute())).toBe('copied');
    expect(t.runs()).toBe(1);
  });

  it('runs when the protection is the one the card showed', async () => {
    const t = await thunkFor(NOTICE, { ...NOTICE });
    expect(textOf(await t.execute())).toBe('copied');
    expect(t.runs()).toBe(1);
  });

  it('runs when the protection the card showed was removed during the review', async () => {
    const t = await thunkFor(NOTICE, null);
    expect(textOf(await t.execute())).toBe('copied');
    expect(t.runs()).toBe(1);
  });

  it('asks the scope first: an out-of-scope target never learns it is protected', async () => {
    const denial: MCPToolResult = {
      content: [{ type: 'text', text: 'Out of scope' }],
      isError: true
    };
    const t = await thunkFor(undefined, NOTICE, denial);
    expect(textOf(await t.execute())).toBe('Out of scope');
    expect(t.checks()).toBe(0);
    expect(t.runs()).toBe(0);
  });

  it('runs nothing when the target became protected during the review', async () => {
    const t = await thunkFor(undefined, NOTICE);
    const result = await t.execute();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(PROTECTION_CHANGED_TEXT);
    expect(t.runs()).toBe(0);
  });

  it('runs nothing when the protection now covers another target or scope', async () => {
    for (const now of [
      { ...NOTICE, target: 'shop' },
      { ...NOTICE, scope: 'database' as const }
    ]) {
      const t = await thunkFor(NOTICE, now);
      expect(textOf(await t.execute())).toContain(PROTECTION_CHANGED_TEXT);
      expect(t.runs()).toBe(0);
    }
  });
});

/**
 * An approval that lands just before the user switches the tool off: the broker already counts it
 * approved, so the run itself has to look at the switch again.
 */
describe('an approved tool rechecks its switch before it runs', () => {
  it('runs nothing when the tool was switched off after the approval', async () => {
    let off = false;
    const t = await thunkFor(undefined, null, null, () => off);
    off = true;
    const result = await t.execute();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(BLOCKED_DURING_REVIEW_TEXT);
    expect(t.runs()).toBe(0);
  });

  it('asks the switch before the scope, so a blocked tool reveals no target', async () => {
    const denial: MCPToolResult = {
      content: [{ type: 'text', text: 'Out of scope' }],
      isError: true
    };
    const t = await thunkFor(undefined, null, denial, () => true);
    expect(textOf(await t.execute())).toContain(BLOCKED_DURING_REVIEW_TEXT);
    expect(t.checks()).toBe(0);
  });

  it('runs when the tool is still on', async () => {
    const t = await thunkFor(undefined, null, null, () => false);
    expect(textOf(await t.execute())).toBe('copied');
    expect(t.runs()).toBe(1);
  });
});

describe("the card names a PostgreSQL profile's connection", () => {
  it('reads the name from every provider, not from MongoDB connections only', async () => {
    const gate = createApprovalGate({
      broker: {} as never,
      scope: {} as never,
      writeProtection: { check: async () => null },
      connectionService: {
        getById: async () => {
          throw new Error('Not a MongoDB connection');
        }
      } as never,
      profileName: async (id) => (id === 'p1' ? 'Shop' : undefined),
      subjects: { resolve: async () => undefined },
      activity: {} as never,
      notify: () => {},
      newOperationId: () => 'gen1.op-1'
    });
    expect(await gate.resolveConnectionName('p1')).toBe('Shop');
  });
});

describe('a gated call names its operation', () => {
  it('asks the broker under a new operation ID of this generation', async () => {
    const { operationId } = await thunkFor(undefined, null);
    expect(operationId).toBe('gen1.op-1');
  });
});
