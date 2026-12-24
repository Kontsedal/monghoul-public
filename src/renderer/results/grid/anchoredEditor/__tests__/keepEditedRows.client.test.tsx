import { keepEditedRows } from '@renderer/results/grid/anchoredEditor/keepEditedRows';
import { useEditFocusReturn } from '@renderer/results/grid/anchoredEditor/useEditFocusReturn';
import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The grid side of an open edit, shared by the SQL grid and the MongoDB table and tree: the
 * virtualizer keeps the edited rows drawn, and the focus goes back to the grid when the edit
 * closes.
 */

const range = { startIndex: 10, endIndex: 14, overscan: 1, count: 100 };

describe('keepEditedRows', () => {
  it('adds the edited rows a scroll left out, in order', () => {
    expect(keepEditedRows([])(range)).toEqual([9, 10, 11, 12, 13, 14, 15]);
    expect(keepEditedRows([2, 3])(range)).toEqual([2, 3, 9, 10, 11, 12, 13, 14, 15]);
    expect(keepEditedRows([40])(range)).toEqual([9, 10, 11, 12, 13, 14, 15, 40]);
  });

  it('leaves a drawn row, no row (-1) and a row past the count alone', () => {
    expect(keepEditedRows([12, -1, 100])(range)).toEqual([9, 10, 11, 12, 13, 14, 15]);
  });
});

function Closer({ giveBack }: { giveBack: (closed: string) => void }) {
  const [editing, setEditing] = useState<string | null>('doc[0].name');
  useEditFocusReturn(editing, giveBack);
  return (
    <>
      <button type="button" onClick={() => setEditing(null)}>
        close
      </button>
      <input aria-label="elsewhere" />
    </>
  );
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('useEditFocusReturn', () => {
  it('gives the closed edit back when the focus fell to the body', async () => {
    const giveBack = vi.fn();
    render(<Closer giveBack={giveBack} />);
    act(() => {
      screen.getByRole('button', { name: 'close' }).click();
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await act(nextTask);
    expect(giveBack).toHaveBeenCalledExactlyOnceWith('doc[0].name');
  });

  it('keeps the focus a click put somewhere else', async () => {
    const giveBack = vi.fn();
    render(<Closer giveBack={giveBack} />);
    act(() => {
      screen.getByRole('button', { name: 'close' }).click();
      screen.getByRole('textbox', { name: 'elsewhere' }).focus();
    });
    await act(nextTask);
    expect(giveBack).not.toHaveBeenCalled();
  });
});
