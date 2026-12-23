import { describe, expect, it } from 'bun:test';
import type { MCPScope } from '@shared/mcp/mcpScope';
import { createScopeGuard } from '@sidecar/mcp/access/mcpScopeGuard';

/**
 * The scope guard's answer for an operation ID: an assistant that learned an ID of a run on a
 * database out of its scope may not read that run's state. `tab_get` reads it through the tab's
 * latest operation (`tabReadTools.ts`).
 */

const SCOPE: MCPScope = {
  mode: 'selected',
  connections: [{ connectionId: 'allowed', databases: ['shop'] }]
};

function guard(targets: Record<string, { connectionId: string; database?: string }>) {
  return createScopeGuard({
    mcpSettings: { get: () => ({ scope: SCOPE }) } as never,
    workspaceModel: { getTab: async () => undefined } as never,
    operationsModel: { getAll: () => [] } as never,
    operationResults: {
      read: async (id: string) =>
        targets[id]
          ? ({ kind: 'available', target: targets[id] } as never)
          : ({ kind: 'missing' } as never),
      targetOf: () => undefined
    }
  });
}

describe('allowsOperation', () => {
  const scope = guard({
    'op-shop': { connectionId: 'allowed', database: 'shop' },
    'op-admin': { connectionId: 'allowed', database: 'admin' },
    'op-secret': { connectionId: 'secret', database: 'payroll' }
  });

  it('allows a run on a database in scope, and refuses one on another database or connection', async () => {
    expect(await scope.allowsOperation('op-shop')).toBe(true);
    expect(await scope.allowsOperation('op-admin')).toBe(false);
    expect(await scope.allowsOperation('op-secret')).toBe(false);
  });

  it('allows an ID it knows nothing of, which names no data', async () => {
    expect(await scope.allowsOperation('op-unknown')).toBe(true);
  });
});
