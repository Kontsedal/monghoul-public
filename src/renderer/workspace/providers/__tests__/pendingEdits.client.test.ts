import { lanesSaved, lanesSavedFor } from '@renderer/workspace/providers/leaveGuard';
import {
  createPendingEdits,
  type PendingEditsPort
} from '@renderer/workspace/providers/pendingEdits';
import { runEnvFor } from '@renderer/workspace/providers/providerCommands.controller';
import { createSaveLanes } from '@renderer/workspace/providers/saveLanes';
import { describe, expect, it, vi } from 'vitest';

/**
 * The window's pending grid edits and their guards: the leave guard and the Run action ask before
 * a tab with pending edits leaves or runs again.
 */
function port(
  count: number,
  busy = false
): PendingEditsPort & { discard: ReturnType<typeof vi.fn> } {
  let pending = count;
  return {
    count: () => pending,
    busy: () => busy,
    discard: vi.fn(() => {
      pending = 0;
    })
  };
}

function ui(answer: boolean) {
  return { confirm: vi.fn(async (_o: unknown) => answer), toastError: vi.fn() };
}

describe('createPendingEdits', () => {
  it('lets a tab with no draft or no pending edit go on and asks nothing', async () => {
    const edits = createPendingEdits();
    const asked = ui(false);
    expect(await edits.guard('t1', asked, 'Closing the tab')).toBe(true);
    edits.register('t1', port(0));
    expect(edits.has('t1')).toBe(false);
    expect(await edits.guard('t1', asked, 'Closing the tab')).toBe(true);
    expect(asked.confirm).not.toHaveBeenCalled();
  });

  it('asks with the count and the action; Discard Changes drops the edits and goes on', async () => {
    const edits = createPendingEdits();
    const draft = port(2);
    edits.register('t1', draft);
    expect(edits.has('t1')).toBe(true);
    const asked = ui(true);
    expect(await edits.guard('t1', asked, 'Closing the tab')).toBe(true);
    expect(asked.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Pending Grid Changes',
        message: 'This tab has 2 grid changes that are not applied. Closing the tab discards them.',
        confirmLabel: 'Discard Changes',
        variant: 'danger'
      })
    );
    expect(draft.discard).toHaveBeenCalledTimes(1);
    expect(edits.has('t1')).toBe(false);
  });

  it('Cancel keeps the edits and stops the action', async () => {
    const edits = createPendingEdits();
    const draft = port(1);
    edits.register('t1', draft);
    const asked = ui(false);
    expect(await edits.guard('t1', asked, 'Running the query again')).toBe(false);
    expect(asked.confirm.mock.calls[0]?.[0]).toMatchObject({
      message:
        'This tab has 1 grid change that is not applied. Running the query again discards it.'
    });
    expect(draft.discard).not.toHaveBeenCalled();
    expect(edits.has('t1')).toBe(true);
  });

  it('a draft in review or apply refuses with a toast and asks nothing', async () => {
    const edits = createPendingEdits();
    edits.register('t1', port(1, true));
    const asked = ui(true);
    expect(await edits.guard('t1', asked, 'Closing the tab')).toBe(false);
    expect(asked.confirm).not.toHaveBeenCalled();
    expect(asked.toastError).toHaveBeenCalledWith(
      'Closing the tab waits for the grid changes',
      'The changes are in review or being applied. Wait until it ends.'
    );
  });

  it("the disposer forgets the tab's port, but not a newer port of the same tab", () => {
    const edits = createPendingEdits();
    const forgetOld = edits.register('t1', port(1));
    const forgetNew = edits.register('t1', port(3));
    forgetOld();
    expect(edits.has('t1')).toBe(true);
    forgetNew();
    expect(edits.has('t1')).toBe(false);
  });
});

function leaveDeps(answer: boolean, flush = vi.fn(async (_tabId: string) => {})) {
  const pendingEdits = createPendingEdits();
  const deps = {
    commands: {
      saveLanes: () => ({ flush }),
      consoleLane: () => ({ flush: async () => {} }),
      pendingEdits: () => pendingEdits
    },
    toast: { error: vi.fn() },
    confirm: { ask: vi.fn(async (_o: unknown) => answer) }
  };
  return { deps: deps as never, raw: deps, pendingEdits };
}

describe('the leave guard with pending grid edits', () => {
  it('a close or a detach asks after the save; Cancel keeps the tab and its edits', async () => {
    const { deps, raw, pendingEdits } = leaveDeps(false);
    const draft = port(1);
    pendingEdits.register('t1', draft);
    expect(await lanesSaved(deps, 't1', 'The tab was not closed', 'Closing the tab')).toBe(false);
    expect(raw.confirm.ask).toHaveBeenCalledTimes(1);
    expect(draft.discard).not.toHaveBeenCalled();
    expect(raw.toast.error).not.toHaveBeenCalled();
  });

  it('Discard Changes lets the tab leave', async () => {
    const { deps, pendingEdits } = leaveDeps(true);
    const draft = port(1);
    pendingEdits.register('t1', draft);
    expect(
      await lanesSaved(deps, 't1', 'The tab was not moved', 'Moving the tab to a new window')
    ).toBe(true);
    expect(draft.discard).toHaveBeenCalledTimes(1);
  });

  it('a move with no action, such as a clone, asks nothing; a failed save asks nothing either', async () => {
    const { deps, raw, pendingEdits } = leaveDeps(true);
    pendingEdits.register('t1', port(1));
    expect(await lanesSaved(deps, 't1', 'The tab was not cloned')).toBe(true);
    const failed = leaveDeps(
      true,
      vi.fn(async () => Promise.reject(new Error('conflict')))
    );
    failed.pendingEdits.register('t1', port(1));
    expect(await lanesSaved(failed.deps, 't1', 'The tab was not closed', 'Closing the tab')).toBe(
      false
    );
    expect(raw.confirm.ask).not.toHaveBeenCalled();
    expect(failed.raw.confirm.ask).not.toHaveBeenCalled();
  });

  it('closing several tabs asks each tab with edits and keeps the ones the user cancels', async () => {
    const { deps, raw, pendingEdits } = leaveDeps(false);
    pendingEdits.register('t2', port(1));
    expect(await lanesSavedFor(deps, ['t1', 't2', 't3'], () => 'Some tabs stayed')).toEqual([
      't1',
      't3'
    ]);
    expect(raw.confirm.ask).toHaveBeenCalledTimes(1);
  });
});

describe('the Run action with pending grid edits', () => {
  it("asks before the run with MongoDB's confirm; a tab with no edits runs at once", async () => {
    const pendingEdits = createPendingEdits();
    const ask = vi.fn(async (_o: unknown) => false);
    const lanes = createSaveLanes({
      setCode: async () => ({ status: 'saved' as const, revision: 1 }),
      setContent: async () => undefined,
      setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
      setBuilderState: async () => undefined
    });
    const env = runEnvFor(
      { confirm: { ask }, toast: { error: vi.fn() } } as never,
      lanes,
      pendingEdits
    );
    expect(await env.beforeRun?.('t1')).toBe(true);
    pendingEdits.register('t1', port(2));
    expect(await env.beforeRun?.('t1')).toBe(false);
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      message: expect.stringContaining('Running the query again discards them.')
    });
    // A window with no registry has no guard.
    expect(runEnvFor({} as never, lanes).beforeRun).toBeUndefined();
  });

  it('a Run from the caret shows the tip with two statements or more only', () => {
    const shown: string[] = [];
    const lists = new Map<string, readonly { startUtf16: number }[] | null>([
      ['two', [{ startUtf16: 0 }, { startUtf16: 10 }]],
      ['one', [{ startUtf16: 0 }]],
      ['none', null]
    ]);
    const env = runEnvFor(
      {
        editorBuffer: { sqlStatements: (tabId: string) => lists.get(tabId) ?? null },
        tips: { show: (key: string) => shown.push(key) }
      } as never,
      createSaveLanes({
        setCode: async () => ({ status: 'saved' as const, revision: 1 }),
        setContent: async () => undefined,
        setRequest: async () => ({ status: 'saved' as const, requestRevision: 1 }),
        setBuilderState: async () => undefined
      })
    );
    env.onCaretRun?.('one');
    env.onCaretRun?.('none');
    expect(shown).toEqual([]);
    env.onCaretRun?.('two');
    expect(shown).toEqual(['run-statement']);
  });
});
