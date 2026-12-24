import { signal } from '@kontsedal/olas-core';
import { setEditorCode } from '@renderer/editor/codeStore';
import type { MCPActivityApi } from '@renderer/features/aiActivity/mcpActivity.controller';
import { useReviewBannerBridge } from '@renderer/features/mongodbQuery/reviewBanner/reviewBanner.bridge';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The review banner's bridge for a Redis console: the banner says "command", takes the console's
 * own word on an edit, because the card's preview is the redacted line, and has no copy. A query
 * tab keeps all three.
 */

const approval = {
  id: 'ap-1',
  kind: 'query',
  tabId: 't1',
  status: 'pending',
  argsPreview: { code: 'HGET user:1 <4 bytes>' }
};

function apiOf(): MCPActivityApi {
  return {
    pending: signal([approval]),
    resolving: signal({}),
    reviewEndNotes: signal({}),
    isDetachedWindow: false,
    openDrawer: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    dismissReviewNote: vi.fn(),
    copyToNewQuery: vi.fn(),
    revealInTab: vi.fn()
  } as unknown as MCPActivityApi;
}

describe('the review banner bridge', () => {
  it('a Redis console: the noun command, no edited note, no copy', () => {
    // The editor holds the real text, which never equals the redacted preview.
    setEditorCode('t1', 'HGET user:1 name');
    const { result } = renderHook(() => useReviewBannerBridge(apiOf(), 't1', 'redis-console'));
    expect(result.current).toMatchObject({ noun: 'command', edited: false, canCopy: false });
    expect(result.current.approval?.id).toBe('ap-1');
  });

  it("a Redis console shows the console's own word on an edit", () => {
    const { result } = renderHook(() =>
      useReviewBannerBridge(apiOf(), 't1', 'redis-console', true)
    );
    expect(result.current).toMatchObject({ noun: 'command', edited: true, canCopy: false });
    // With no review for the tab, there is nothing to have edited.
    const none = { ...apiOf(), pending: signal([]) } as unknown as MCPActivityApi;
    const { result: idle } = renderHook(() =>
      useReviewBannerBridge(none, 't1', 'redis-console', true)
    );
    expect(idle.current.edited).toBe(false);
  });

  it('a query tab: the noun query, the edited note from the buffer, and its copy', () => {
    setEditorCode('t1', 'db.orders.find({})');
    const { result } = renderHook(() => useReviewBannerBridge(apiOf(), 't1'));
    expect(result.current).toMatchObject({ noun: 'query', edited: true, canCopy: true });
  });
});
