import { installMenuKey } from '@renderer/components/menu/menuKey';
import { VirtualRow } from '@renderer/results/views/tableView/virtualRow';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const baseProps = {
  document: { name: 'Alice', age: 30 } as Record<string, unknown>,
  columns: ['name', 'age'],
  index: 0,
  displayIndex: 0,
  columnWidths: new Map<string, number>(),
  numericColumns: new Set<string>(),
  pinnedLeftOffsets: new Map<string, number>(),
  lastPinnedColumn: null,
  isSmall: false
};

describe('VirtualRow', () => {
  // The row and its cells carry grid roles, so a screen reader on the result table can say which
  // row or column it is on. Each attribute below is its own mechanism.
  it('announces its grid position and selection state', () => {
    const { getByRole, getAllByRole } = render(
      <VirtualRow {...baseProps} displayIndex={4} isSelected />
    );

    const row = getByRole('row');
    // aria-rowindex is 1-based and the header occupies index 1, so display 4 is index 6.
    expect(row).toHaveAttribute('aria-rowindex', '6');
    expect(row).toHaveAttribute('aria-selected', 'true');

    const cells = getAllByRole('gridcell');
    expect(cells).toHaveLength(baseProps.columns.length + 1);
    expect(cells[0]).toHaveAttribute('aria-colindex', '1');
    expect(cells[1]).toHaveAttribute('aria-colindex', '2');
    expect(cells[2]).toHaveAttribute('aria-colindex', '3');
  });

  // The tick is a real button, so selecting a row is not mouse-only.
  it('selects the row from a real button', () => {
    const onCheckboxClick = vi.fn();
    const { getByRole } = render(
      <VirtualRow {...baseProps} displayIndex={2} onCheckboxClick={onCheckboxClick} />
    );

    const box = getByRole('button', { name: 'Select row 3' });
    expect(box).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(box);
    expect(onCheckboxClick).toHaveBeenCalledWith(baseProps.index);
  });

  it('the button is a Tab stop only when the table names it', () => {
    const onCheckboxFocus = vi.fn();
    const { getByRole, rerender } = render(
      <VirtualRow {...baseProps} displayIndex={2} onCheckboxFocus={onCheckboxFocus} />
    );
    const box = getByRole('button', { name: 'Select row 3' });
    expect(box.tabIndex).toBe(-1);
    rerender(
      <VirtualRow
        {...baseProps}
        displayIndex={2}
        checkboxTabStop
        onCheckboxFocus={onCheckboxFocus}
      />
    );
    expect(box.tabIndex).toBe(0);
    fireEvent.focus(box);
    expect(onCheckboxFocus).toHaveBeenCalledWith(2);
  });

  it('renders each column value and the 1-based row index', () => {
    const { container } = render(<VirtualRow {...baseProps} />);
    expect(container.textContent).toContain('Alice');
    expect(container.textContent).toContain('30');
    expect(container.querySelector('.tv-idx-number')?.textContent).toBe('1');
  });

  it('numbers the row by its place in the shown order, not its document index', () => {
    const { container } = render(<VirtualRow {...baseProps} index={5} displayIndex={1} />);
    expect(container.querySelector('.tv-idx-number')?.textContent).toBe('2');
  });

  it('fires onCellClick when a complex cell is clicked', () => {
    const onCellClick = vi.fn();
    const { container } = render(
      <VirtualRow
        {...baseProps}
        document={{ tags: ['a', 'b'] }}
        columns={['tags']}
        onCellClick={onCellClick}
      />
    );
    const cells = container.querySelectorAll('.tv-cell');
    fireEvent.click(cells[1]!); // cells[0] is the sticky index cell
    expect(onCellClick).toHaveBeenCalledWith('tags', ['a', 'b']);
  });

  it('fires onDoubleClick with a doc path for an editable simple cell', () => {
    const onDoubleClick = vi.fn();
    const { container } = render(
      <VirtualRow
        {...baseProps}
        document={{ name: 'Alice' }}
        columns={['name']}
        isEditable
        onDoubleClick={onDoubleClick}
      />
    );
    const cells = container.querySelectorAll('.tv-cell');
    fireEvent.doubleClick(cells[1]!);
    expect(onDoubleClick).toHaveBeenCalledWith('doc[0].name', 'Alice');
  });

  it('fires onCheckboxClick with the original index', () => {
    const onCheckboxClick = vi.fn();
    const { container } = render(
      <VirtualRow {...baseProps} index={4} onCheckboxClick={onCheckboxClick} />
    );
    fireEvent.click(container.querySelector('.tv-checkbox')!);
    expect(onCheckboxClick).toHaveBeenCalledWith(4);
  });

  it('opens the focused cell menu from Shift+F10 and the Menu key', () => {
    const uninstall = installMenuKey(document);
    const onCellContextMenu = vi.fn();
    const { getByTestId } = render(
      // The table's focus is its container; the focused cell owns the menu.
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the container stands for the table's own focusable wrapper.
      <div data-testid="table" tabIndex={0}>
        <VirtualRow {...baseProps} focusedCol={1} onCellContextMenu={onCellContextMenu} />
      </div>
    );
    getByTestId('table').focus();

    fireEvent.keyDown(document.activeElement!, { key: 'F10', shiftKey: true });
    fireEvent.keyDown(document.activeElement!, { key: 'ContextMenu' });

    expect(onCellContextMenu).toHaveBeenCalledTimes(2);
    expect(onCellContextMenu.mock.calls[0]?.[1]).toMatchObject({ type: 'cell', column: 'age' });
    uninstall();
  });

  it('marks the cell the edit bar writes to, and only that one', () => {
    const { getAllByRole, rerender } = render(<VirtualRow {...baseProps} editingColumn="age" />);
    const cells = getAllByRole('gridcell');
    expect(cells[2]?.className).toContain('tv-cell--editing');
    expect(cells[1]?.className).not.toContain('tv-cell--editing');
    // The comparator lists the prop: the mark moves without another change.
    rerender(<VirtualRow {...baseProps} editingColumn="name" />);
    expect(getAllByRole('gridcell')[1]?.className).toContain('tv-cell--editing');
    rerender(<VirtualRow {...baseProps} editingColumn={null} />);
    expect(document.querySelectorAll('.tv-cell--editing')).toHaveLength(0);
  });
});
