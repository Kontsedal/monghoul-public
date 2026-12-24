import { describe, expect, it } from 'bun:test';
import { gridDraftRefusal } from '@sidecar/mcp/tools/workspace/tabTools';

/**
 * An assistant's `tab_close`, `window_detach` and `window_reattach` refuse while the tab's window
 * holds grid changes the user has not applied.
 */

const drafts = (counts: Record<string, number>) => ({
  gridDrafts: { pendingCount: (tabId: string) => counts[tabId] ?? 0 }
});

const payloadOf = (result: ReturnType<typeof gridDraftRefusal>) => {
  const first = result?.content[0];
  return JSON.parse(first?.type === 'text' ? first.text : 'null') as Record<string, unknown> | null;
};

describe('gridDraftRefusal', () => {
  it('lets a tab with no pending change close or move', () => {
    expect(gridDraftRefusal(drafts({}), 't1', 'closed')).toBeNull();
    // A context with no draft report (no window has reported) refuses nothing.
    expect(gridDraftRefusal({}, 't1', 'moved')).toBeNull();
  });

  it('refuses with GRID_CHANGES_PENDING and the count, in the words of the tool', () => {
    const one = gridDraftRefusal(drafts({ t1: 1 }), 't1', 'closed');
    expect(one?.isError).toBe(true);
    expect(payloadOf(one)).toEqual({
      status: 'error',
      code: 'GRID_CHANGES_PENDING',
      pending: 1,
      message:
        'This tab has 1 grid change the user has not applied. It is closed only after the user applies or discards them.'
    });
    const three = payloadOf(gridDraftRefusal(drafts({ t1: 3 }), 't1', 'moved'));
    expect(three?.['pending']).toBe(3);
    expect(three?.['message']).toBe(
      'This tab has 3 grid changes the user has not applied. It is moved only after the user applies or discards them.'
    );
  });
});
