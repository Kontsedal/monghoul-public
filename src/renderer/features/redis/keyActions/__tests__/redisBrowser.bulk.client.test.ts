import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  BULK_LOST_REPLY_TEXT,
  createRedisBulk,
  keysGone,
  type RedisBulkDeps
} from '@renderer/features/redis/keyActions/redisBrowser.bulk';
import { KEY_BUSY_TEXT } from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import type { ConfirmOptions } from '@renderer/platform/services';
import type {
  RedisBulkAction,
  RedisBulkNoMatch,
  RedisBulkReview,
  RedisBulkSummary
} from '@shared/providers/redis/redisBulk';
import { TTL_TEXT } from '@shared/providers/redis/redisKeyPlans';
import { describe, expect, it, vi } from 'vitest';

/**
 * The key browser's bulk actions in the window: the review first, the confirm with the count, the
 * run, the list after it, Stop, a pattern with no key, and the busy rule.
 */

const keys = (...names: string[]) => names.map((name) => btoa(name));

const reviewOf = (
  action: RedisBulkAction,
  over: Partial<RedisBulkReview> = {}
): RedisBulkReview => ({
  token: '00000000-0000-4000-8000-000000000000',
  expiresAt: Date.now() + 60_000,
  kind: action.kind,
  keys: action.kind === 'pattern' ? 3 : action.keys.length,
  counted: 'all',
  sample: action.kind === 'pattern' ? keys('u:1') : action.keys.slice(0, 5),
  reasons: ['bulk-delete'],
  reasonLabels: ['UNLINK of each selected key'],
  writeProtected: false,
  connectionName: 'Sessions',
  database: '0',
  ...over
});

const summaryOf = (over: Partial<RedisBulkSummary>): RedisBulkSummary => ({
  kind: 'delete',
  done: 0,
  gone: 0,
  failed: 0,
  reached: 0,
  ended: 'complete',
  failedKeys: [],
  ...over
});

function setup(patch: Partial<RedisBulkDeps> = {}) {
  const deps = {
    selected: vi.fn(() => keys('a', 'b', 'c')),
    pattern: vi.fn(() => ({ pattern: 'u:*', type: '' })),
    scanned: vi.fn(() => ({ pattern: 'u:*', type: '' })),
    refusal: vi.fn(() => null),
    busy: vi.fn(() => false),
    prepare: vi.fn(
      async (
        action: RedisBulkAction,
        _signal?: AbortSignal
      ): Promise<RedisBulkReview | RedisBulkNoMatch> => reviewOf(action)
    ),
    run: vi.fn(async (action: RedisBulkAction, _token?: string, _operationId?: string) =>
      summaryOf({
        kind: action.kind,
        done: 3,
        reached: action.kind === 'pattern' ? 3 : action.keys.length
      })
    ),
    cancel: vi.fn(),
    confirm: vi.fn(async (_options: ConfirmOptions) => true),
    removeKeys: vi.fn(),
    rescan: vi.fn(),
    refreshFacts: vi.fn(),
    toastError: vi.fn()
  };
  Object.assign(deps, patch);
  const c = createTestController(
    defineController((ctx) => createRedisBulk(ctx, deps)),
    { deps: {} as never, props: undefined }
  );
  return { bulk: c.api, deps: deps as typeof deps & RedisBulkDeps };
}

describe('the bulk actions', () => {
  it('Delete asks the review, confirms with the count, runs with the token and takes the keys out', async () => {
    const { bulk, deps } = setup({
      run: vi.fn(async () =>
        summaryOf({
          done: 1,
          gone: 1,
          failed: 1,
          reached: 3,
          failedKeys: [{ at: 1, prefix: 'NOPERM' }]
        })
      )
    });
    await bulk.deleteSelected();
    expect(deps.prepare.mock.calls[0]?.[0]).toEqual({ kind: 'delete', keys: keys('a', 'b', 'c') });
    const confirm = deps.confirm.mock.calls[0]?.[0] as { message: string; confirmLabel: string };
    expect(confirm.message).toBe('Delete 3 keys from db0?');
    expect(confirm.confirmLabel).toBe('Delete 3 Keys');
    expect(deps.run.mock.calls[0]?.[1]).toBe('00000000-0000-4000-8000-000000000000');
    // The refused key stays in the list and the selection.
    expect(deps.removeKeys).toHaveBeenCalledWith(keys('a', 'c'));
    expect(bulk.outcome.peek()).toEqual({
      tone: 'error',
      text: 'Deleted 1 key. 1 key was already gone. 1 key was not deleted (NOPERM).',
      scan: false
    });
    expect(bulk.phase.peek()).toEqual({ kind: 'idle' });
  });

  it('a no at the confirm runs nothing and keeps the list', async () => {
    const { bulk, deps } = setup({ confirm: vi.fn(async () => false) });
    await bulk.deleteSelected();
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.removeKeys).not.toHaveBeenCalled();
    expect(bulk.outcome.peek()).toBeNull();
  });

  it('Set TTL refuses a TTL out of range in the form, then runs EXPIRE and reads the facts again', async () => {
    const { bulk, deps } = setup();
    bulk.openTtl();
    expect(bulk.ttlOpen.peek()).toBe(true);
    expect(await bulk.setTtlSelected('0', 'seconds')).toBe(TTL_TEXT);
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(await bulk.setTtlSelected('2', 'hours')).toBeNull();
    expect(bulk.ttlOpen.peek()).toBe(false);
    expect(deps.prepare.mock.calls[0]?.[0]).toEqual({
      kind: 'expire',
      keys: keys('a', 'b', 'c'),
      seconds: '7200'
    });
    const confirm = deps.confirm.mock.calls[0]?.[0] as { message: string };
    expect(confirm.message).toBe('Set a TTL of 2 hours on 3 keys in db0?');
    // Every selected key's facts are forgotten, not only the rows in view.
    expect(deps.refreshFacts).toHaveBeenCalledWith(keys('a', 'b', 'c'));
    expect(deps.removeKeys).not.toHaveBeenCalled();
    expect(bulk.outcome.peek()?.text).toBe('Set the TTL of 3 keys.');
  });

  it('a pattern with no key asks nothing and says so', async () => {
    const { bulk, deps } = setup({
      prepare: vi.fn(async () => ({
        kind: 'pattern' as const,
        keys: 0 as const,
        counted: 'all' as const
      })),
      pattern: vi.fn(() => ({ pattern: 'u:*', type: 'hash' }))
    });
    await bulk.deletePattern();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(bulk.outcome.peek()?.text).toBe('No key matches u:* with the type hash.');
  });

  it("a complete pattern run of the tab's own scan scans again; another pattern offers Scan", async () => {
    // The filters do not prove which loaded keys went, so the list is read again.
    const own = setup();
    await own.bulk.deletePattern();
    expect(own.deps.prepare.mock.calls[0]?.[0]).toEqual({ kind: 'pattern', pattern: 'u:*' });
    expect(own.deps.rescan).toHaveBeenCalledTimes(1);
    expect(own.deps.removeKeys).not.toHaveBeenCalled();
    expect(own.bulk.outcome.peek()?.scan).toBe(false);
    const other = setup({ scanned: vi.fn(() => ({ pattern: '*', type: '' })) });
    await other.bulk.deletePattern();
    expect(other.deps.rescan).not.toHaveBeenCalled();
    expect(other.bulk.outcome.peek()?.scan).toBe(true);
  });

  it('a count that stopped at its limit with no key does not say that no key matches', async () => {
    const { bulk, deps } = setup({
      prepare: vi.fn(async () => ({
        kind: 'pattern' as const,
        keys: 0 as const,
        counted: 'time' as const
      }))
    });
    await bulk.deletePattern();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(bulk.outcome.peek()).toEqual({
      tone: 'error',
      text: 'The count found no key that matches u:* before it stopped at its limit, so keys may still match. Use a narrower pattern.',
      scan: false
    });
  });

  it('a lost answer of the run is an unknown outcome that offers Scan, and takes no key out', async () => {
    const lost = Object.assign(new Error('fetch failed'), {
      name: 'TRPCClientError',
      cause: new TypeError('Failed to fetch')
    });
    const { bulk, deps } = setup({ run: vi.fn(async () => Promise.reject(lost)) });
    await bulk.deleteSelected();
    expect(deps.removeKeys).not.toHaveBeenCalled();
    expect(bulk.outcome.peek()).toEqual({ tone: 'error', text: BULK_LOST_REPLY_TEXT, scan: true });
  });

  it('a second action waits while the first is in its review or its confirm', async () => {
    let answer: (yes: boolean) => void = () => {};
    const { bulk, deps } = setup({
      confirm: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            answer = resolve;
          })
      )
    });
    const first = bulk.deleteSelected();
    await vi.waitFor(() => expect(deps.confirm).toHaveBeenCalledTimes(1));
    await bulk.deletePattern();
    expect(deps.toastError).toHaveBeenCalledWith(KEY_BUSY_TEXT);
    expect(deps.prepare).toHaveBeenCalledTimes(1);
    answer(false);
    await first;
    // Once the first ended, the next action starts.
    const second = bulk.deletePattern();
    await vi.waitFor(() => expect(deps.prepare).toHaveBeenCalledTimes(2));
    answer(false);
    await second;
  });

  it("a pattern's problem refuses before any request", async () => {
    const { bulk, deps } = setup({ pattern: vi.fn(() => ({ problem: 'Too long.' })) });
    await bulk.deletePattern();
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(deps.toastError).toHaveBeenCalledWith('Too long.');
  });

  it('Stop aborts a count in flight, and cancels a run by its operation', async () => {
    let signal: AbortSignal | undefined;
    const counting = setup({
      prepare: vi.fn(
        (_action: RedisBulkAction, abort: AbortSignal) =>
          new Promise<RedisBulkReview>((_, reject) => {
            signal = abort;
            abort.addEventListener('abort', () => reject(new Error('aborted')));
          })
      )
    });
    const pending = counting.bulk.deletePattern();
    expect(counting.bulk.phase.peek()).toEqual({ kind: 'counting', pattern: 'u:*' });
    counting.bulk.stop();
    await pending;
    expect(signal?.aborted).toBe(true);
    // A stopped count says nothing: nothing was written.
    expect(counting.bulk.outcome.peek()).toBeNull();
    expect(counting.deps.confirm).not.toHaveBeenCalled();

    let finish: (summary: RedisBulkSummary) => void = () => {};
    const running = setup({
      run: vi.fn(
        () =>
          new Promise<RedisBulkSummary>((resolve) => {
            finish = resolve;
          })
      )
    });
    const run = running.bulk.deleteSelected();
    await vi.waitFor(() => expect(running.bulk.phase.peek().kind).toBe('running'));
    expect(running.bulk.phase.peek()).toEqual({ kind: 'running', text: 'Deleting 3 keys…' });
    running.bulk.stop();
    const operationId = running.deps.run.mock.calls[0]?.[2];
    expect(running.deps.cancel).toHaveBeenCalledWith(operationId);
    finish(summaryOf({ done: 1, reached: 1, ended: 'stopped' }));
    await run;
    expect(running.deps.removeKeys).toHaveBeenCalledWith(keys('a'));
    expect(running.bulk.outcome.peek()?.text).toBe('Stopped after 1 of 3 keys. Deleted 1 key.');
  });

  it('a lost connection keeps the batch in flight in the list and offers Scan', async () => {
    const { bulk, deps } = setup({
      run: vi.fn(async () =>
        summaryOf({ done: 1, reached: 1, ended: 'lost', message: 'The connection was lost.' })
      )
    });
    await bulk.deleteSelected();
    expect(deps.removeKeys).toHaveBeenCalledWith(keys('a'));
    expect(bulk.outcome.peek()).toEqual({
      tone: 'error',
      text: 'Deleted 1 key. The connection was lost. Scan to see which keys are left.',
      scan: true
    });
  });

  it('a busy tab or a read-only one starts nothing', async () => {
    const busy = setup({ busy: vi.fn(() => true) });
    await busy.bulk.deleteSelected();
    expect(busy.deps.toastError).toHaveBeenCalledWith(KEY_BUSY_TEXT);
    expect(busy.deps.prepare).not.toHaveBeenCalled();
    const readOnly = setup({ refusal: vi.fn(() => 'This connection is read-only.') });
    expect(await readOnly.bulk.setTtlSelected('1', 'hours')).toBe('This connection is read-only.');
    expect(readOnly.deps.prepare).not.toHaveBeenCalled();
  });

  it('keysGone takes the keys the run reached less the refused ones', () => {
    const all = keys('a', 'b', 'c', 'd');
    expect(
      keysGone(all, summaryOf({ reached: 3, failedKeys: [{ at: 1, prefix: 'NOPERM' }] }))
    ).toEqual(keys('a', 'c'));
  });
});
