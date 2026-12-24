import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  COUNT_FAILED_TITLE,
  createRowCount
} from '@renderer/features/sqlQuery/grid/providerQuery.count';
import type { RunPlacement } from '@renderer/workspace/providers/runSubmissions.types';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/** Count rows: a click counts, and another statement clears it. */

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const PLACE = {
  operationId: 'op-1',
  executedText: 'SELECT 1',
  sourceStartUtf16: 4,
  sourceEndUtf16: 12,
  prefixUtf16: 0,
  requestRevision: 3
} as RunPlacement;

/** A result of the statement at 4..12 of revision 3, or of another place. */
const shown = (operationId: string, patch: Partial<SqlResult> = {}) =>
  ({
    operationId,
    requestRevision: 3,
    statement: { sourceStartUtf16: 4, sourceEndUtf16: 12 },
    ...patch
  }) as SqlResult;

function setup(answer: () => Promise<{ count: string; countedAt: string }>) {
  const result = signal<SqlResult | null>(shown('op-1'));
  const place = signal<RunPlacement | null>(PLACE);
  const mutate = vi.fn(answer);
  const toast = { error: vi.fn() };
  const host = defineController((ctx) => createRowCount(ctx, { tabId: 't1', result, place }));
  const c = createTestController(host, {
    deps: { trpc: { providerTabs: { countRows: { mutate } } }, toast } as never,
    props: undefined as never
  });
  return { c, result, mutate, toast };
}

describe('createRowCount', () => {
  it('counts the place of the shown result, once at a time; another window keeps the count, another statement clears it', async () => {
    const { c, result, mutate } = setup(async () => ({ count: '42', countedAt: 't' }));
    c.api.countRows();
    c.api.countRows();
    expect(mutate).toHaveBeenCalledTimes(1);
    expect((mutate.mock.calls[0] as unknown[] | undefined)?.[0]).toMatchObject({
      tabId: 't1',
      expectedRequestRevision: 3,
      selectionStart: 4,
      selectionEnd: 12
    });
    await settle();
    expect(c.api.count.peek()).toEqual({ count: '42', countedAt: 't' });
    expect(c.api.counting.peek()).toBe(false);
    // Next rows: another result of the same statement keeps the count.
    result.set(shown('op-2', { rowOffset: 1000 }));
    expect(c.api.count.peek()).toEqual({ count: '42', countedAt: 't' });
    // An edit of the text, or another statement, clears it.
    result.set(shown('op-3', { requestRevision: 4 }));
    expect(c.api.count.peek()).toBeNull();
    result.set(shown('op-4', { statement: { sourceStartUtf16: 13, sourceEndUtf16: 20 } }));
    expect(c.api.count.peek()).toBeNull();
    result.set({ operationId: 'op-5' } as SqlResult);
    expect(c.api.count.peek()).toBeNull();
    c.dispose();
  });

  it('a failed count says why in a toast', async () => {
    const { c, toast } = setup(async () => {
      throw new Error('Count rows counts a SELECT only.');
    });
    c.api.countRows();
    await settle();
    expect(toast.error).toHaveBeenCalledWith(COUNT_FAILED_TITLE, {
      detail: 'Count rows counts a SELECT only.'
    });
    expect(c.api.count.peek()).toBeNull();
    c.dispose();
  });
});
