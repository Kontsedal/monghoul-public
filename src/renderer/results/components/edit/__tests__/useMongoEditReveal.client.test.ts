import { useMongoEditReveal } from '@renderer/results/components/edit/useMongoEditReveal';
import type { Virtualizer } from '@tanstack/react-virtual';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The way back to a MongoDB edit whose anchor is out of view: the row scrolls into view, and a
 * document on another page turns the page first.
 */

function setup(pageRows: string[][]) {
  const virtualizer = { scrollToIndex: vi.fn() } as unknown as Virtualizer<HTMLDivElement, Element>;
  const onPageChange = vi.fn();
  const scrollerRef = { current: document.createElement('div') };
  const hook = renderHook(
    ({ page }: { page: number }) => {
      const rows = pageRows[page - 1]!;
      return useMongoEditReveal({
        editingPath: 'doc[3].name',
        indexOf: (path) => rows.indexOf(path),
        rows,
        virtualizer,
        scrollerRef,
        findAnchor: () => null,
        currentPage: page,
        pageSize: 2,
        onPageChange
      });
    },
    { initialProps: { page: 1 } }
  );
  return { hook, virtualizer, onPageChange };
}

describe('useMongoEditReveal', () => {
  it('scrolls the drawn row of the edit into view', () => {
    const { hook, virtualizer, onPageChange } = setup([['doc[2]', 'doc[3].name']]);
    act(() => hook.result.current());
    expect(virtualizer.scrollToIndex).toHaveBeenCalledWith(1, { align: 'auto' });
    expect(onPageChange).not.toHaveBeenCalled();
  });

  it('turns to the page of the document, then scrolls once that page is drawn', () => {
    const { hook, virtualizer, onPageChange } = setup([
      ['doc[0]', 'doc[1]'],
      ['doc[2]', 'doc[3].name']
    ]);
    act(() => hook.result.current());
    expect(onPageChange).toHaveBeenCalledExactlyOnceWith(2);
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();
    hook.rerender({ page: 2 });
    expect(virtualizer.scrollToIndex).toHaveBeenCalledExactlyOnceWith(1, { align: 'auto' });
  });
});
