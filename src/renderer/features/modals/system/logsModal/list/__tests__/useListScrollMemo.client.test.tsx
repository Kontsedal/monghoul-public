/**
 * The scroll position both log lists keep across a modal hop.
 *
 * The cases that matter are the late list. AI Activity renders its "no activity" state until its
 * gate count lands, so the list element can appear renders after the hook first ran. The hook
 * must not read the element only once, or a late list never records its position.
 */
import { useListScrollMemo } from '@renderer/features/modals/system/logsModal/list/useListScrollMemo';
import { fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';

function Harness({
  show,
  memo,
  rowCount
}: {
  show: boolean;
  memo: { scrollTop?: number };
  rowCount: number;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useListScrollMemo(listRef, memo, rowCount);
  return show ? <div ref={listRef} role="listbox" aria-label="list" /> : <p>No activity yet</p>;
}

function scrollTo(list: HTMLElement, top: number) {
  list.scrollTop = top;
  fireEvent.scroll(list);
}

describe('useListScrollMemo', () => {
  it('records the position of a list that is there from the start', () => {
    const memo: { scrollTop?: number } = {};
    render(<Harness show memo={memo} rowCount={3} />);

    scrollTo(screen.getByRole('listbox'), 120);

    expect(memo.scrollTop).toBe(120);
  });

  it('records the position of a list that appears after the first render', () => {
    const memo: { scrollTop?: number } = {};
    const view = render(<Harness show={false} memo={memo} rowCount={3} />);

    view.rerender(<Harness show memo={memo} rowCount={3} />);
    scrollTo(screen.getByRole('listbox'), 140);

    expect(memo.scrollTop).toBe(140);
  });

  it('puts the position back into a list that appears after its rows', () => {
    const memo = { scrollTop: 80 };
    const view = render(<Harness show={false} memo={memo} rowCount={3} />);

    view.rerender(<Harness show memo={memo} rowCount={3} />);

    expect(screen.getByRole('listbox').scrollTop).toBe(80);
  });

  it('puts the position back once, not on every render', () => {
    const memo = { scrollTop: 80 };
    const view = render(<Harness show memo={memo} rowCount={3} />);
    const list = screen.getByRole('listbox');
    expect(list.scrollTop).toBe(80);

    // The user scrolls to the top. A later render, such as a poll, must not move the list back.
    scrollTo(list, 0);
    view.rerender(<Harness show memo={memo} rowCount={4} />);

    expect(list.scrollTop).toBe(0);
  });

  it('stops recording once the list goes away', () => {
    const memo: { scrollTop?: number } = {};
    const view = render(<Harness show memo={memo} rowCount={3} />);
    const list = screen.getByRole('listbox');
    scrollTo(list, 60);

    view.rerender(<Harness show={false} memo={memo} rowCount={3} />);
    scrollTo(list, 200);

    expect(memo.scrollTop).toBe(60);
  });
});
