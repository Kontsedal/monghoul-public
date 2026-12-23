import { createSaveLanes } from '@renderer/workspace/providers/saveLanes';
import type { ProviderRequestSave } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A draft's move to another connection through its request lane: the move goes at once with the
 * latest request, every send carries it until one is saved, and a conflict keeps it for Save as new
 * tab until Reload drops it. The fake sidecar answers as `providerTabs.updateRequest` does: a move
 * with the same request is still a save.
 */

const request = (text: string, patch: Partial<SqlRequest> = {}): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: null,
  text,
  parameters: [],
  ...patch
});

function fakeSidecar() {
  const stored = { request: request('SELECT 0'), revision: 1, connectionId: 'pg1' };
  const sent: { expected: number; text: string; connectionId?: string }[] = [];
  let failNext: Error | null = null;
  const lanes = createSaveLanes({
    setCode: async () => ({ status: 'missing' }),
    setContent: async () => undefined,
    setBuilderState: async () => undefined,
    setRequest: async ({
      expectedRequestRevision,
      request: next,
      connectionId
    }): Promise<ProviderRequestSave> => {
      sent.push({
        expected: expectedRequestRevision,
        text: next.text,
        ...(connectionId === undefined ? {} : { connectionId })
      });
      if (failNext) {
        const error = failNext;
        failNext = null;
        throw error;
      }
      const moved = connectionId !== undefined && connectionId !== stored.connectionId;
      if (JSON.stringify(next) === JSON.stringify(stored.request) && !moved) {
        return { status: 'saved', requestRevision: stored.revision };
      }
      if (expectedRequestRevision !== stored.revision) {
        return {
          status: 'conflict',
          code: 'REQUEST_CONFLICT',
          requestRevision: stored.revision,
          request: stored.request
        };
      }
      stored.request = next;
      stored.revision += 1;
      if (moved) stored.connectionId = connectionId;
      return { status: 'saved', requestRevision: stored.revision };
    }
  });
  lanes.observeRequest('t', 1);
  return {
    lanes,
    stored,
    sent,
    fail: (error: Error) => {
      failNext = error;
    }
  };
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a move through the request lane', () => {
  it('goes at once with the latest request, then the next save carries no move', async () => {
    const { lanes, sent, stored } = fakeSidecar();
    lanes.submitRequest('t', request('SELECT 1'));
    lanes.submitRequest('t', request('SELECT 1'), 'pg2');
    expect(lanes.requestMove('t')).toBe('pg2');
    await settle();
    // No debounce: the waiting edit goes with the move.
    expect(sent).toEqual([{ expected: 1, text: 'SELECT 1', connectionId: 'pg2' }]);
    expect(stored).toMatchObject({ connectionId: 'pg2', revision: 2 });
    expect(lanes.requestMove('t')).toBeUndefined();
    expect(lanes.requestStatus('t').peek()).toBe('idle');
    lanes.submitRequest('t', request('SELECT 2'));
    await lanes.flush('t');
    expect(sent.at(-1)).toEqual({ expected: 2, text: 'SELECT 2' });
  });

  it('a failed move stays: the next send carries it again', async () => {
    const { lanes, sent, stored, fail } = fakeSidecar();
    fail(new Error('offline'));
    lanes.submitRequest('t', request('SELECT 0'), 'pg2');
    await expect(lanes.flush('t')).rejects.toThrow();
    expect(lanes.requestMove('t')).toBe('pg2');
    lanes.submitRequest('t', request('SELECT 1'));
    await lanes.flush('t');
    expect(sent.map((row) => row.connectionId)).toEqual(['pg2', 'pg2']);
    expect(stored.connectionId).toBe('pg2');
    expect(lanes.requestMove('t')).toBeUndefined();
  });

  it('an edit typed while the move is in flight goes after it, with no move', async () => {
    const { lanes, sent } = fakeSidecar();
    lanes.submitRequest('t', request('SELECT 0'), 'pg2');
    lanes.submitRequest('t', request('SELECT 5'));
    await lanes.flush('t');
    expect(sent).toEqual([
      { expected: 1, text: 'SELECT 0', connectionId: 'pg2' },
      { expected: 2, text: 'SELECT 5' }
    ]);
  });

  it('a conflict keeps the move; Reload answers it and drops it', async () => {
    const { lanes, stored } = fakeSidecar();
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    lanes.submitRequest('t', request('SELECT mine'), 'pg2');
    await settle();
    expect(lanes.requestStatus('t').peek()).toBe('conflict');
    expect(lanes.requestMove('t')).toBe('pg2');
    expect(lanes.resolveRequestConflict('t')).toEqual({
      stored: request('SELECT theirs'),
      local: request('SELECT mine'),
      move: 'pg2'
    });
    expect(lanes.requestMove('t')).toBeUndefined();
    expect(stored.connectionId).toBe('pg1');
  });

  it('Use mine saves the local request over the stored revision, with its move', async () => {
    const { lanes, stored, sent } = fakeSidecar();
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    lanes.submitRequest('t', request('SELECT mine'), 'pg2');
    await settle();
    expect(lanes.requestStatus('t').peek()).toBe('conflict');
    expect(lanes.resolveRequestConflict('t', 'mine')).toEqual({
      stored: request('SELECT theirs'),
      local: request('SELECT mine'),
      move: 'pg2'
    });
    await settle();
    expect(sent.at(-1)).toEqual({ expected: 2, text: 'SELECT mine', connectionId: 'pg2' });
    expect(stored).toMatchObject({
      request: request('SELECT mine'),
      revision: 3,
      connectionId: 'pg2'
    });
    expect(lanes.requestStatus('t').peek()).toBe('idle');
    expect(lanes.requestMove('t')).toBeUndefined();
    // With no conflict, nothing happens.
    expect(lanes.resolveRequestConflict('t', 'mine')).toBeNull();
  });

  it('a released tab forgets its move', () => {
    const { lanes, fail } = fakeSidecar();
    fail(new Error('offline'));
    lanes.submitRequest('t', request('SELECT 0'), 'pg2');
    lanes.release('t');
    expect(lanes.requestMove('t')).toBeUndefined();
  });
});

describe('a move through the lane: a gone connection and a second move', () => {
  it('a move whose connection is gone drops the move, fails, and the next edit saves', async () => {
    const { lanes, stored, sent, fail } = fakeSidecar();
    fail(Object.assign(new Error('Connection pg2 not found'), { data: { code: 'NOT_FOUND' } }));
    lanes.submitRequest('t', request('SELECT 0'), 'pg2');
    await expect(lanes.flush('t')).rejects.toThrow();
    expect(lanes.requestMove('t')).toBeUndefined();
    expect(lanes.requestFailure('t').peek()).toBe('Connection pg2 not found');
    lanes.submitRequest('t', request('SELECT 1'));
    await lanes.flush('t');
    expect(sent.at(-1)).toEqual({ expected: 1, text: 'SELECT 1' });
    expect(stored).toMatchObject({ request: request('SELECT 1'), connectionId: 'pg1' });
  });

  it('a second move while the first is in flight stays, and goes after it', async () => {
    const { lanes, stored, sent } = fakeSidecar();
    lanes.submitRequest('t', request('SELECT 0'), 'pg2');
    // The first send is in flight; the user picks another connection.
    lanes.submitRequest('t', request('SELECT 0'), 'pg3');
    await lanes.flush('t');
    expect(lanes.requestMove('t')).toBeUndefined();
    expect(stored.connectionId).toBe('pg3');
    expect(sent.map((row) => row.connectionId)).toEqual(['pg2', 'pg3']);
  });
});
