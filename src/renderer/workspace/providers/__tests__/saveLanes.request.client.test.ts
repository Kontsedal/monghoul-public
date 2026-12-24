import { createSaveLanes, REQUEST_SAVE_DEBOUNCE_MS } from '@renderer/workspace/providers/saveLanes';
import type { ProviderRequestSave } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The request lane of a PostgreSQL draft: 250 ms after the last change, one request in flight, the
 * revision it was based on, a flush that sends at once, and a conflict that keeps the local
 * request. The fake sidecar answers as `providerTabs.updateRequest` does: the same request saves
 * nothing, a stale revision is a conflict.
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

function fakeSidecar(start = { request: request('SELECT 0'), revision: 1 }) {
  const stored = { ...start };
  const sent: { expected: number; text: string }[] = [];
  let failNext: Error | null = null;
  const lanes = createSaveLanes({
    setCode: async () => ({ status: 'missing' }),
    setContent: async () => undefined,
    setBuilderState: async () => undefined,
    setRequest: async ({
      expectedRequestRevision,
      request: next
    }): Promise<ProviderRequestSave> => {
      sent.push({ expected: expectedRequestRevision, text: next.text });
      if (failNext) {
        const error = failNext;
        failNext = null;
        throw error;
      }
      if (JSON.stringify(next) === JSON.stringify(stored.request)) {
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
      return { status: 'saved', requestRevision: stored.revision };
    }
  });
  lanes.observeRequest('t', start.revision);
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
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the request lane', () => {
  it('waits 250 ms after the last change, then sends the latest request once', async () => {
    const { lanes, sent, stored } = fakeSidecar();
    lanes.submitRequest('t', request('SELECT 1'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS - 1);
    lanes.submitRequest('t', request('SELECT 12'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS - 1);
    expect(sent).toEqual([]);
    expect(lanes.requestStatus('t').peek()).toBe('saving');
    vi.advanceTimersByTime(1);
    await settle();
    expect(sent).toEqual([{ expected: 1, text: 'SELECT 12' }]);
    expect(stored.revision).toBe(2);
    expect(lanes.requestStatus('t').peek()).toBe('idle');
  });

  it('a flush sends the waiting request at once; the next save carries the new revision', async () => {
    const { lanes, sent } = fakeSidecar();
    lanes.submitRequest('t', request('SELECT 1'));
    await lanes.flush('t');
    expect(sent).toEqual([{ expected: 1, text: 'SELECT 1' }]);
    lanes.submitRequest('t', request('SELECT 2'));
    await lanes.flush('t');
    expect(sent.at(-1)).toEqual({ expected: 2, text: 'SELECT 2' });
    // `flushAll` sees a draft's lane too.
    lanes.submitRequest('t', request('SELECT 3'));
    await lanes.flushAll();
    expect(sent.at(-1)).toEqual({ expected: 3, text: 'SELECT 3' });
  });

  it('a failed save keeps the request: the flush rejects, and the next flush sends it again', async () => {
    const { lanes, sent, stored, fail } = fakeSidecar();
    fail(new Error('offline'));
    lanes.submitRequest('t', request('SELECT 1'));
    await expect(lanes.flush('t')).rejects.toThrow('could not be saved');
    expect(lanes.requestStatus('t').peek()).toBe('failed');
    expect(lanes.requestFailure('t').peek()).toBe('offline');
    await lanes.flush('t');
    expect(sent.map((row) => row.text)).toEqual(['SELECT 1', 'SELECT 1']);
    expect(stored.request.text).toBe('SELECT 1');
    expect(lanes.requestFailure('t').peek()).toBeNull();
  });

  it('a stale revision stops the lane with the stored request, and keeps the local one', async () => {
    const { lanes, stored } = fakeSidecar();
    // Another window saved revision 2.
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    lanes.submitRequest('t', request('SELECT mine'));
    await expect(lanes.flush('t')).rejects.toThrow();
    expect(lanes.requestStatus('t').peek()).toBe('conflict');
    expect(lanes.requestConflict('t').peek()).toEqual({
      requestRevision: 2,
      request: request('SELECT theirs')
    });
    // A change during the conflict is kept, not sent.
    lanes.submitRequest('t', request('SELECT mine 2'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    expect(lanes.resolveRequestConflict('t')).toEqual({
      stored: request('SELECT theirs'),
      local: request('SELECT mine 2')
    });
    expect(lanes.requestStatus('t').peek()).toBe('idle');
    expect(lanes.requestConflict('t').peek()).toBeNull();
    // The lane is on the stored revision now: the next save lands.
    lanes.submitRequest('t', request('SELECT next'));
    await lanes.flush('t');
    expect(stored).toMatchObject({ revision: 3, request: request('SELECT next') });
  });

  it('a record moves the base only while the lane holds nothing unsaved', () => {
    const { lanes, sent } = fakeSidecar();
    expect(lanes.acceptsRequestRecord('t', 1)).toBe(true);
    lanes.submitRequest('t', request('SELECT 1'));
    expect(lanes.acceptsRequestRecord('t', 5)).toBe(false);
    lanes.observeRequest('t', 5);
    lanes.release('t');
    // A released tab reads its record again, and no timer sends for it.
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    expect(sent).toEqual([]);
    expect(lanes.acceptsRequestRecord('t', 0)).toBe(true);
  });
});

/** A sidecar whose answers the test releases by hand. */
function manualSidecar(start = { request: request('SELECT 0'), revision: 1 }) {
  const stored = { ...start };
  const sent: { expected: number; text: string }[] = [];
  const gates: (() => void)[] = [];
  const lanes = createSaveLanes({
    setCode: async () => ({ status: 'missing' }),
    setContent: async () => undefined,
    setBuilderState: async () => undefined,
    setRequest: async ({
      expectedRequestRevision,
      request: next
    }): Promise<ProviderRequestSave> => {
      sent.push({ expected: expectedRequestRevision, text: next.text });
      await new Promise<void>((resolve) => gates.push(resolve));
      if (JSON.stringify(next) === JSON.stringify(stored.request)) {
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
      return { status: 'saved', requestRevision: stored.revision };
    }
  });
  lanes.observeRequest('t', start.revision);
  return {
    lanes,
    stored,
    sent,
    answer: () => gates.shift()?.()
  };
}

const flushMicro = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('the request lane, saving, conflicts and stale records', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a change typed during a save keeps `saving` until it is sent', async () => {
    const { lanes, sent, answer } = manualSidecar();
    lanes.submitRequest('t', request('SELECT 1'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    expect(sent.length).toBe(1);
    // A second change while the first is in flight.
    lanes.submitRequest('t', request('SELECT 12'));
    answer();
    await flushMicro();
    // The first save landed; the second waits for its timer.
    const statusWhileWaiting = lanes.requestStatus('t').peek();
    // The record of the first save (revision 2) must not replace the waiting text.
    const accepts = lanes.acceptsRequestRecord('t', 2);
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    answer();
    await flushMicro();
    expect({ statusWhileWaiting, accepts, sent: sent.map((s) => s.text) }).toEqual({
      statusWhileWaiting: 'saving',
      accepts: false,
      sent: ['SELECT 1', 'SELECT 12']
    });
  });

  it('a change that waits when a conflict comes is kept, not sent', async () => {
    const { lanes, sent, stored, answer } = manualSidecar();
    lanes.submitRequest('t', request('SELECT mine 1'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    // Another window saves meanwhile.
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    lanes.submitRequest('t', request('SELECT mine 2'));
    answer();
    await flushMicro();
    expect(lanes.requestStatus('t').peek()).toBe('conflict');
    // A third change during the conflict, before the debounce of the second ends.
    lanes.submitRequest('t', request('SELECT mine 3'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    answer();
    await flushMicro();
    const resolved = lanes.resolveRequestConflict('t');
    expect({ sent: sent.map((s) => s.text), local: resolved?.local?.text }).toEqual({
      sent: ['SELECT mine 1'],
      local: 'SELECT mine 3'
    });
  });

  it('the change that waited when the conflict came is the kept request', async () => {
    const { lanes, sent, stored, answer } = manualSidecar();
    lanes.submitRequest('t', request('SELECT mine 1'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    lanes.submitRequest('t', request('SELECT mine 2'));
    answer();
    await flushMicro();
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    await flushMicro();
    expect(sent.map((s) => s.text)).toEqual(['SELECT mine 1']);
    expect(lanes.resolveRequestConflict('t')?.local?.text).toBe('SELECT mine 2');
  });

  it('a conflict stays a conflict when a later change matches the stored text', async () => {
    const { lanes, stored, answer } = manualSidecar();
    lanes.submitRequest('t', request('SELECT mine 1'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    // The user types the stored text while the first save is in flight.
    lanes.submitRequest('t', request('SELECT theirs'));
    answer();
    await flushMicro();
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    answer();
    await flushMicro();
    expect({
      status: lanes.requestStatus('t').peek(),
      conflict: lanes.requestConflict('t').peek() !== null
    }).toEqual({ status: 'conflict', conflict: true });
  });
  it('after a save, a record older than the base is refused', async () => {
    const { lanes, answer } = manualSidecar();
    lanes.submitRequest('t', request('SELECT 1'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    answer();
    await flushMicro();
    expect(lanes.requestStatus('t').peek()).toBe('idle');
    expect(lanes.acceptsRequestRecord('t', 1)).toBe(false);
    expect(lanes.acceptsRequestRecord('t', 2)).toBe(true);
  });

  it('the record of the first save never replaces a change that still waits', async () => {
    const { lanes, answer } = manualSidecar();
    lanes.submitRequest('t', request('SELECT 1'));
    vi.advanceTimersByTime(REQUEST_SAVE_DEBOUNCE_MS);
    lanes.submitRequest('t', request('SELECT 12'));
    answer();
    await flushMicro();
    expect(lanes.acceptsRequestRecord('t', 2)).toBe(false);
  });

  it('a save the server refuses as not found drops the request, so a close can leave', async () => {
    const lanes = createSaveLanes({
      setCode: async () => ({ status: 'missing' }),
      setContent: async () => undefined,
      setBuilderState: async () => undefined,
      setRequest: async () => {
        throw Object.assign(new Error('Connection pg1 not found'), { data: { code: 'NOT_FOUND' } });
      }
    });
    lanes.observeRequest('t', 1);
    lanes.submitRequest('t', request('SELECT 2'));
    await expect(lanes.flush('t')).resolves.toBeUndefined();
    expect(lanes.requestFailure('t').peek()).toBe('Connection pg1 not found');
    // Another failure still keeps the request and rejects the flush.
    const other = createSaveLanes({
      setCode: async () => ({ status: 'missing' }),
      setContent: async () => undefined,
      setBuilderState: async () => undefined,
      setRequest: async () => {
        throw new Error('network down');
      }
    });
    other.observeRequest('t', 1);
    other.submitRequest('t', request('SELECT 2'));
    await expect(other.flush('t')).rejects.toThrow();
  });
});

describe('the request the window shows', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is the newest edit, else the last record taken, else the choice of a conflict', async () => {
    const { lanes, stored } = fakeSidecar();
    expect(lanes.shownRequest('t')).toBeUndefined();
    lanes.observeRequest('t', 1, request('SELECT 0'));
    expect(lanes.shownRequest('t')?.text).toBe('SELECT 0');
    // An edit is shown at once, before its debounce sends it.
    lanes.submitRequest('t', request('SELECT 1'));
    expect(lanes.shownRequest('t')?.text).toBe('SELECT 1');
    await lanes.flush('t');
    // Another window saves; this one takes the record.
    lanes.observeRequest('t', stored.revision + 1, request('SELECT theirs'));
    expect(lanes.shownRequest('t')?.text).toBe('SELECT theirs');
    // A conflict: "theirs" shows the stored request, "mine" the local one.
    stored.request = request('SELECT stored');
    stored.revision += 5;
    lanes.submitRequest('t', request('SELECT mine'));
    await vi.advanceTimersByTimeAsync(REQUEST_SAVE_DEBOUNCE_MS);
    expect(lanes.requestConflict('t').peek()).not.toBeNull();
    lanes.resolveRequestConflict('t', 'theirs');
    expect(lanes.shownRequest('t')?.text).toBe('SELECT stored');
  });
});
