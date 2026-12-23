import { describe, expect, it } from 'bun:test';
import { materializeCursor } from '@sidecar/providers/mongodb/script/sandbox';
import { rejection } from '@tests/helpers/rejection';

/**
 * `materializeCursor` is the guard between a query the user typed and the sidecar's heap: it
 * reads `cap + 1` documents so it can tell "exactly `cap` results" from "more where those came
 * from", and it re-checks the abort signal on every turn so a cancel lands mid-drain rather than
 * after the last document.
 */

/** A cursor over a fixed list, plus the bookkeeping a test wants to assert on. */
function fakeCursor(docs: unknown[], opts: { closable?: boolean } = {}) {
  let index = 0;
  const state = { closed: 0, reads: 0 };
  const cursor: { next: () => Promise<unknown>; close?: () => Promise<void> } = {
    next: async () => {
      state.reads += 1;
      return index < docs.length ? docs[index++] : null;
    }
  };
  if (opts.closable !== false) {
    cursor.close = async () => {
      state.closed += 1;
    };
  }
  return { cursor, state };
}

describe('materializeCursor', () => {
  it('returns every document when the cursor holds fewer than the cap', async () => {
    const { cursor } = fakeCursor([{ a: 1 }, { a: 2 }]);
    const result = await materializeCursor(cursor, 10);

    expect(result.docs).toEqual([{ a: 1 }, { a: 2 }]);
    expect(result.hasMore).toBe(false);
  });

  it('returns an empty result for an exhausted cursor', async () => {
    const { cursor } = fakeCursor([]);
    const result = await materializeCursor(cursor, 10);

    expect(result.docs).toEqual([]);
    expect(result.hasMore).toBe(false);
  });

  it('reports hasMore false when the document count lands exactly on the cap', async () => {
    const { cursor } = fakeCursor([1, 2, 3]);
    const result = await materializeCursor(cursor, 3);

    expect(result.docs).toEqual([1, 2, 3]);
    expect(result.hasMore).toBe(false);
  });

  it('truncates to the cap and reports hasMore when one more document exists', async () => {
    const { cursor, state } = fakeCursor([1, 2, 3, 4, 5]);
    const result = await materializeCursor(cursor, 3);

    expect(result.docs).toEqual([1, 2, 3]);
    expect(result.hasMore).toBe(true);
    // The probe document is read and thrown away — but nothing beyond it is.
    expect(state.reads).toBe(4);
  });

  it('closes the cursor when it stops early, so the server-side cursor is not left open', async () => {
    const { cursor, state } = fakeCursor([1, 2, 3, 4]);
    await materializeCursor(cursor, 2);

    expect(state.closed).toBe(1);
  });

  it('leaves a fully drained cursor for the driver to close', async () => {
    const { cursor, state } = fakeCursor([1, 2]);
    await materializeCursor(cursor, 10);

    expect(state.closed).toBe(0);
  });

  it('works with a cursor that has no close method', async () => {
    const { cursor } = fakeCursor([1, 2, 3], { closable: false });
    const result = await materializeCursor(cursor, 1);

    expect(result.docs).toEqual([1]);
    expect(result.hasMore).toBe(true);
  });

  it('survives a close that rejects on the truncation path', async () => {
    const cursor = {
      next: async () => 1,
      close: async () => {
        throw new Error('cursor already killed');
      }
    };
    const result = await materializeCursor(cursor, 1);

    expect(result.docs).toEqual([1]);
    expect(result.hasMore).toBe(true);
  });

  it('reads nothing when the signal is already aborted, and answers a stopped read', async () => {
    const { cursor, state } = fakeCursor([1, 2, 3]);
    const controller = new AbortController();
    controller.abort();

    const result = await materializeCursor(cursor, 10, controller.signal);
    expect(result).toEqual({ docs: [], hasMore: true, stopped: true });
    expect(state.reads).toBe(0);
    expect(state.closed).toBe(1);
  });

  it('stops mid-drain when the signal aborts between documents, with what it read', async () => {
    const controller = new AbortController();
    let index = 0;
    const state = { closed: 0 };
    const cursor = {
      next: async () => {
        index += 1;
        if (index === 2) controller.abort();
        return { i: index };
      },
      close: async () => {
        state.closed += 1;
      }
    };

    const result = await materializeCursor(cursor, 100, controller.signal);
    // Two documents were read before the abort was noticed on the next turn.
    expect(result).toEqual({ docs: [{ i: 1 }, { i: 2 }], hasMore: true, stopped: true });
    expect(state.closed).toBe(1);
  });

  it('answers a stopped read when the read itself fails on the stop', async () => {
    const controller = new AbortController();
    const cursor = {
      next: async () => {
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      }
    };
    const result = await materializeCursor(cursor, 10, controller.signal);
    expect(result).toEqual({ docs: [], hasMore: true, stopped: true });
  });

  it('still throws a read error that no stop caused', async () => {
    const cursor = {
      next: async () => {
        throw new Error('cursor failed');
      }
    };
    const error = await rejection(materializeCursor(cursor, 10, new AbortController().signal));
    expect(error.message).toBe('cursor failed');
  });

  it('drains normally when a signal is supplied but never aborts', async () => {
    const { cursor } = fakeCursor([1, 2]);
    const controller = new AbortController();
    const result = await materializeCursor(cursor, 10, controller.signal);

    expect(result.docs).toEqual([1, 2]);
    expect(result.hasMore).toBe(false);
  });
});
