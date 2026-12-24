import type { ConfirmOptions } from '@renderer/platform/services/confirm';
import { lanesSaved, lanesSavedFor } from '@renderer/workspace/providers/leaveGuard';
import {
  OPEN_TRANSACTION_QUESTION,
  openSessions
} from '@renderer/workspace/providers/openSessions';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The close of a tab with an open Manual-commit transaction: a transaction that wrote asks Roll
 * back, Commit or Cancel; one with no write, a move and a clone ask nothing.
 */

const unregister: (() => void)[] = [];
afterEach(() => {
  for (const off of unregister.splice(0)) off();
});

function depsAnswering(answer: 'rollback' | 'commit' | 'cancel') {
  const asked: ConfirmOptions[] = [];
  return {
    asked,
    deps: {
      commands: {
        saveLanes: () => ({ flush: async () => {} }),
        consoleLane: () => ({ flush: async () => {} }),
        pendingEdits: () => ({ guard: async () => true })
      },
      toast: { error: vi.fn() },
      confirm: {
        ask: async (options: ConfirmOptions) => {
          asked.push(options);
          if (answer === 'commit') {
            options.onTertiary?.();
            return false;
          }
          return answer === 'rollback';
        }
      }
    } as never
  };
}

function session(wrote: boolean) {
  const calls: string[] = [];
  unregister.push(
    openSessions.register('t1', {
      wrote: () => wrote,
      commit: async () => {
        calls.push('commit');
        return true;
      },
      rollback: async () => {
        calls.push('rollback');
        return true;
      }
    })
  );
  return calls;
}

describe('the close of a tab with an open transaction', () => {
  it('asks Roll back, Commit or Cancel when the transaction wrote, and does what was chosen', async () => {
    for (const [answer, expected, closes] of [
      ['rollback', ['rollback'], true],
      ['commit', ['commit'], true],
      ['cancel', [], false]
    ] as const) {
      const calls = session(true);
      const { deps, asked } = depsAnswering(answer);
      expect(await lanesSaved(deps, 't1', 'not closed', 'Closing the tab')).toBe(closes);
      expect(calls).toEqual(expected);
      expect(asked[0]).toMatchObject({
        title: OPEN_TRANSACTION_QUESTION.title,
        confirmLabel: 'Roll back',
        tertiaryLabel: 'Commit'
      });
      for (const off of unregister.splice(0)) off();
    }
  });

  it('asks nothing for a transaction with no write, a move, or a clone', async () => {
    session(false);
    const quiet = depsAnswering('cancel');
    expect(await lanesSaved(quiet.deps, 't1', 'x', 'Closing the tab')).toBe(true);
    for (const off of unregister.splice(0)) off();
    session(true);
    expect(await lanesSaved(quiet.deps, 't1', 'x', 'Moving the tab to a new window')).toBe(true);
    expect(await lanesSaved(quiet.deps, 't1', 'x')).toBe(true);
    expect(quiet.asked).toEqual([]);
  });

  it('a close of several tabs asks for each one that wrote', async () => {
    const calls = session(true);
    const { deps } = depsAnswering('rollback');
    expect(await lanesSavedFor(deps, ['t1', 't2'], () => 'x')).toEqual(['t1', 't2']);
    expect(calls).toEqual(['rollback']);
  });
});

/** A Redis console's text saves before its tab leaves. */
describe("a console's last text", () => {
  function depsWith(consoleFlush: (tabId: string) => Promise<void>) {
    const flushed: string[] = [];
    const toast = { error: vi.fn() };
    return {
      flushed,
      toast,
      deps: {
        commands: {
          saveLanes: () => ({ flush: async () => {} }),
          consoleLane: () => ({
            flush: async (tabId: string) => {
              flushed.push(tabId);
              await consoleFlush(tabId);
            }
          }),
          pendingEdits: () => ({ guard: async () => true })
        },
        toast,
        confirm: { ask: async () => true }
      } as never
    };
  }

  it('saves before a close, and a failed save keeps the tab with the reason', async () => {
    const ok = depsWith(async () => {});
    expect(await lanesSaved(ok.deps, 't1', 'The tab was not closed', 'Closing the tab')).toBe(true);
    expect(ok.flushed).toEqual(['t1']);
    const failed = depsWith(async () => {
      throw new Error('The console could not be saved');
    });
    expect(await lanesSaved(failed.deps, 't1', 'The tab was not closed', 'Closing the tab')).toBe(
      false
    );
    expect(failed.toast.error).toHaveBeenCalledWith('The tab was not closed', {
      detail: 'The console could not be saved'
    });
  });

  it('a close of several tabs keeps the console whose save failed', async () => {
    const t = depsWith(async (tabId) => {
      if (tabId === 'bad')
        throw new Error('The console was saved from elsewhere while you edited it');
    });
    expect(await lanesSavedFor(t.deps, ['good', 'bad'], (n) => `${n} stayed`)).toEqual(['good']);
    expect(t.toast.error).toHaveBeenCalledWith('1 stayed', {
      detail: 'The console was saved from elsewhere while you edited it'
    });
  });
});
