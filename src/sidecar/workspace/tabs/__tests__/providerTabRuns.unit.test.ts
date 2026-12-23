import { describe, expect, it } from 'bun:test';
import { ProviderTabRuns } from '@sidecar/workspace/tabs/providerTabRuns';

/**
 * The result a draft holds for an operation ID: `result_get` reads it with the draft's own target,
 * and a draft this build cannot read names no readable target.
 */

function runsOver(patch: Record<string, unknown>) {
  const draft = {
    id: 'tab-1',
    type: 'provider-query',
    connectionId: 'pg-1',
    providerId: 'postgresql',
    request: { database: 'shop', schema: null, text: 'SELECT 1', parameters: [] },
    requestRevision: 2,
    result: { operationId: 'op-1', status: 'success' },
    ...patch
  };
  const repository = {
    findTabIdByResultOperation: async () => 'tab-1',
    getTab: async () => draft,
    updateProviderTabRun: async () => {},
    providerRunMarks: () => []
  };
  return new ProviderTabRuns(repository as never, async () => undefined);
}

describe('ProviderTabRuns.heldResult', () => {
  it("answers the draft's result with the draft's target", async () => {
    expect(await runsOver({}).heldResult('op-1')).toMatchObject({
      tabId: 'tab-1',
      connectionId: 'pg-1',
      database: 'shop',
      result: { operationId: 'op-1' }
    });
  });

  it('answers nothing for a draft this build cannot read', async () => {
    expect(await runsOver({ unavailable: 'version' }).heldResult('op-1')).toBeUndefined();
  });

  it('answers nothing for a result of another operation', async () => {
    expect(await runsOver({}).heldResult('op-2')).toBeUndefined();
  });
});
