import { openMenuOfFocus } from '@renderer/components/menu/menuKey';
import { TreeRow, type TreeRowProps } from '@renderer/results/views/treeView/treeRow';
import type { FlatRow } from '@renderer/results/views/treeView/treeView.types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const fieldRow = (over: Partial<FlatRow> = {}): FlatRow => ({
  id: 'r1',
  kind: 'field',
  level: 1,
  keyName: 'name',
  value: 'Alice',
  path: '0.name',
  expandable: false,
  expanded: false,
  documentIndex: 0,
  document: { name: 'Alice' },
  highlighted: false,
  dimmed: false,
  ...over
});

const baseProps: Omit<TreeRowProps, 'row'> = {
  isFocused: false,
  isCurrentMatch: false,
  keyColWidth: 200,
  isEditable: false,
  rowIndex: 0,
  searchTerm: '',
  onToggle: () => {},
  onClick: () => {},
  onContextMenu: () => {}
};

describe('TreeRow', () => {
  it('the focused row is the target of Shift+F10 and the Menu key', () => {
    const onContextMenu = vi.fn();
    const { rerender } = render(
      // The treegrid holds the focus; the key finds the focused row inside it.
      <div role="treegrid" tabIndex={0} data-testid="grid">
        <TreeRow row={fieldRow()} {...baseProps} onContextMenu={onContextMenu} />
      </div>
    );
    expect(screen.getByRole('row')).not.toHaveAttribute('data-menu-key-target');

    rerender(
      <div role="treegrid" tabIndex={0} data-testid="grid">
        <TreeRow row={fieldRow()} {...baseProps} isFocused onContextMenu={onContextMenu} />
      </div>
    );
    expect(screen.getByRole('row')).toHaveAttribute('data-menu-key-target', '');
    screen.getByTestId('grid').focus();
    openMenuOfFocus(document);
    expect(onContextMenu).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'field', path: '0.name', value: 'Alice' })
    );
  });

  // The layer's frame over the value is the edit's mark, so the row has no outline of its own; the
  // value column is the layer's anchor.
  it("marks its value column as the anchored editor's anchor", () => {
    render(<TreeRow row={fieldRow()} {...baseProps} />);
    expect(screen.getByRole('row').querySelector('[data-tree-value]')).toHaveTextContent('Alice');
  });

  it('renders a field row with its key name', () => {
    render(<TreeRow row={fieldRow()} {...baseProps} />);
    expect(screen.getByText('name')).toBeInTheDocument();
    expect(screen.getByRole('row')).toBeInTheDocument();
  });

  it('renders a document-header row label', () => {
    render(
      <TreeRow row={fieldRow({ kind: 'document-header', documentIndex: 2 })} {...baseProps} />
    );
    expect(screen.getByText(/Document 3/)).toBeInTheDocument();
  });

  it('fires onClick with the row index when clicked', () => {
    const onClick = vi.fn();
    render(<TreeRow row={fieldRow()} {...baseProps} rowIndex={5} onClick={onClick} />);
    fireEvent.click(screen.getByRole('row'));
    expect(onClick).toHaveBeenCalledWith(5);
  });

  /**
   * A row's index changes with NOTHING else changing every time a node above it is expanded or
   * collapsed: same `row` object, same value, same widths, same focus. `rowIndex` is not part of
   * the memo comparator's 14 props, so the render would be skipped and the row would keep the index
   * it was mounted with. `rowIndex` is what the click reports as the row to focus, and what the
   * zebra stripe reads its parity from. Without the update, expanding a node and then clicking a
   * leaf below it puts the focus ring on another cell, as many rows away as the expansion inserted.
   */
  it('reports its NEW index after the rows above it shift', () => {
    const onClick = vi.fn();
    const row = fieldRow();
    const { rerender } = render(
      <TreeRow row={row} {...baseProps} rowIndex={5} onClick={onClick} />
    );

    rerender(<TreeRow row={row} {...baseProps} rowIndex={9} onClick={onClick} />);
    fireEvent.click(screen.getByRole('row'));

    expect(onClick).toHaveBeenCalledWith(9);
  });

  it('restripes when the shift flips its index parity', () => {
    const row = fieldRow();
    const { rerender } = render(<TreeRow row={row} {...baseProps} rowIndex={2} />);
    expect(screen.getByRole('row').className).toContain('tree-row--alt');

    rerender(<TreeRow row={row} {...baseProps} rowIndex={3} />);

    expect(screen.getByRole('row').className).not.toContain('tree-row--alt');
  });

  it('toggles an expandable row on click', () => {
    const onToggle = vi.fn();
    render(
      <TreeRow row={fieldRow({ expandable: true, path: '0' })} {...baseProps} onToggle={onToggle} />
    );
    fireEvent.click(screen.getByRole('row'));
    expect(onToggle).toHaveBeenCalledWith('0');
  });

  const docRow = (over: Partial<FlatRow> = {}) =>
    fieldRow({
      kind: 'document-header',
      expandable: true,
      documentIndex: 2,
      path: 'doc[2]',
      ...over
    });

  // The select box is a toggle <button aria-pressed> rather than a `div role="checkbox"`: a button
  // gets Enter and Space from the platform. Queried by its label so the case does not depend on
  // which of the two spellings the box uses.
  it('shows no checkbox until selection mode is on', () => {
    const { rerender } = render(<TreeRow row={docRow()} {...baseProps} />);
    expect(screen.queryByRole('button', { name: 'Select document 3' })).not.toBeInTheDocument();

    rerender(<TreeRow row={docRow()} {...baseProps} selectionMode />);
    expect(screen.getByRole('button', { name: 'Select document 3' })).toBeInTheDocument();
  });

  it('renders only a spacer for field rows in selection mode', () => {
    render(<TreeRow row={fieldRow()} {...baseProps} selectionMode />);
    expect(screen.queryByRole('button', { name: 'Select document 3' })).not.toBeInTheDocument();
  });

  it('reflects the selected state on the checkbox', () => {
    render(<TreeRow row={docRow()} {...baseProps} selectionMode isSelected />);
    expect(screen.getByRole('button', { name: 'Select document 3' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('checkbox clicks toggle the document without expanding the row', () => {
    const onCheckboxClick = vi.fn();
    const onToggle = vi.fn();
    const onClick = vi.fn();
    render(
      <TreeRow
        row={docRow()}
        {...baseProps}
        selectionMode
        onCheckboxClick={onCheckboxClick}
        onToggle={onToggle}
        onClick={onClick}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Select document 3' }));
    expect(onCheckboxClick).toHaveBeenCalledWith(2);
    expect(onToggle).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('a consumed select gesture suppresses expand and focus', () => {
    const onSelectGesture = vi.fn().mockReturnValue(true);
    const onToggle = vi.fn();
    const onClick = vi.fn();
    render(
      <TreeRow
        row={docRow()}
        {...baseProps}
        onSelectGesture={onSelectGesture}
        onToggle={onToggle}
        onClick={onClick}
      />
    );

    fireEvent.click(screen.getByRole('row'), { ctrlKey: true });
    expect(onSelectGesture).toHaveBeenCalledWith(expect.anything(), 2);
    expect(onToggle).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('an unconsumed gesture falls through to expand and focus', () => {
    const onSelectGesture = vi.fn().mockReturnValue(false);
    const onToggle = vi.fn();
    const onClick = vi.fn();
    render(
      <TreeRow
        row={docRow()}
        {...baseProps}
        rowIndex={4}
        onSelectGesture={onSelectGesture}
        onToggle={onToggle}
        onClick={onClick}
      />
    );

    fireEvent.click(screen.getByRole('row'));
    expect(onToggle).toHaveBeenCalledWith('doc[2]');
    expect(onClick).toHaveBeenCalledWith(4);
  });

  it('tints a selected document header', () => {
    render(<TreeRow row={docRow()} {...baseProps} selectionMode isSelected />);
    expect(screen.getByRole('row').className).toContain('tree-row--selected');
  });

  it('does not tint nested field rows of a selected document', () => {
    render(<TreeRow row={fieldRow()} {...baseProps} selectionMode isSelected />);
    expect(screen.getByRole('row').className).not.toContain('tree-row--selected');
  });
});
