import { GridRow } from '@renderer/results/grid/gridRow';
import { InCellEditor, type InCellEditorProps } from '@renderer/results/grid/inCellEditor';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The shared editor in a result cell: Enter, Escape and Alt+Enter (grow) go to the owner, the owner
 * sees Tab first, the mouse stays in the field, and the field takes the focus as it mounts only
 * from nothing or from its own grid.
 */

function props(over: Partial<InCellEditorProps> = {}): InCellEditorProps {
  return {
    value: 'hello',
    ariaLabel: 'Edit note · text',
    caret: 'select',
    onChange: vi.fn(),
    onCommit: vi.fn(),
    onCancel: vi.fn(),
    onGrow: vi.fn(),
    ...over
  };
}

const cellHandlers = () => ({
  onMouseDown: vi.fn(),
  onClick: vi.fn(),
  onDoubleClick: vi.fn(),
  onContextMenu: vi.fn()
});

/** The shared grid row's cell frame under a grid's keyboard host; `open` draws the editor. */
function Grid({
  p,
  open,
  cell
}: {
  p: InCellEditorProps;
  open: boolean;
  cell: ReturnType<typeof cellHandlers>;
}) {
  return (
    <div data-kb-context="table">
      <GridRow
        columns={['c1']}
        rowIndex={0}
        displayIndex={0}
        rowLabel={1}
        columnWidths={new Map([['c1', 120]])}
        numericColumns={new Set()}
        pinnedLeftOffsets={new Map()}
        lastPinnedColumn={null}
        isSmall={false}
        renderCell={() => (open ? <InCellEditor {...p} /> : 'hello')}
        onCellMouseDown={cell.onMouseDown}
        onCellClick={cell.onClick}
        onCellDoubleClick={cell.onDoubleClick}
        onCellContextMenu={cell.onContextMenu}
      />
    </div>
  );
}

function inGrid(p: InCellEditorProps) {
  const cell = cellHandlers();
  render(<Grid p={p} open={true} cell={cell} />);
  return { field: screen.getByTestId('edit-value') as HTMLInputElement, cell };
}

describe('InCellEditor', () => {
  it('Enter commits, Escape cancels, Alt+Enter grows the field at the caret', () => {
    const p = props();
    const { field } = inGrid(p);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(p.onCommit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(p.onCancel).toHaveBeenCalledTimes(1);
    field.setSelectionRange(2, 2);
    fireEvent.keyDown(field, { key: 'Enter', altKey: true });
    expect(p.onGrow).toHaveBeenCalledWith(2);
    expect(p.onCommit).toHaveBeenCalledTimes(1);
  });

  it("the owner sees a key first; a composing key is the field's own", () => {
    const onKey = vi.fn((e: { key: string }) => e.key === 'Tab');
    const p = props({ onKey });
    const { field } = inGrid(p);
    fireEvent.keyDown(field, { key: 'Tab' });
    expect(onKey).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(p.onCommit).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'next' } });
    expect(p.onChange).toHaveBeenCalledWith('next', expect.anything());
  });

  it('the mouse stays in the field: the cell sees no mousedown, click, double-click or right-click', () => {
    const { field, cell } = inGrid(props());
    fireEvent.mouseDown(field);
    fireEvent.click(field);
    fireEvent.doubleClick(field);
    fireEvent.contextMenu(field);
    for (const handler of Object.values(cell)) expect(handler).not.toHaveBeenCalled();
  });

  it('the field takes the focus from nothing, with the caret of the opening', () => {
    const { field } = inGrid(props({ caret: 'select' }));
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
  });

  it('the caret goes to the end, or to a place in the text', () => {
    const end = inGrid(props({ caret: 'end' })).field;
    expect([end.selectionStart, end.selectionEnd]).toEqual([5, 5]);
    cleanup();
    const at = inGrid(props({ caret: 2 })).field;
    expect([at.selectionStart, at.selectionEnd]).toEqual([2, 2]);
  });

  it('the field takes the focus from a cell of its own grid', () => {
    const p = props();
    const cell = cellHandlers();
    const { rerender } = render(<Grid p={p} open={false} cell={cell} />);
    const frame = document.querySelector<HTMLElement>('[data-column="c1"]')!;
    frame.focus();
    expect(document.activeElement).toBe(frame);
    rerender(<Grid p={p} open={true} cell={cell} />);
    expect(document.activeElement).toBe(screen.getByTestId('edit-value'));
  });

  it('a row that mounts again never takes the focus from a control outside its grid', () => {
    render(
      <div data-kb-context="table">
        <input aria-label="another grid's control" data-testid="outside" />
      </div>
    );
    const outside = screen.getByTestId('outside');
    outside.focus();
    const { field } = inGrid(props());
    expect(document.activeElement).toBe(outside);
    expect(field).not.toBe(document.activeElement);
  });

  it('a blur goes to the owner; the field says it is invalid and aligns a number to the right', () => {
    const onBlur = vi.fn();
    const { field } = inGrid(props({ onBlur, invalid: true, align: 'right', placeholder: 'NULL' }));
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleName('Edit note · text');
    expect(field.style.textAlign).toBe('right');
    expect(field.placeholder).toBe('NULL');
    fireEvent.blur(field);
    expect(onBlur).toHaveBeenCalledTimes(1);
  });
});
