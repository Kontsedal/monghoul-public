import { TreeHeader, type TreeHeaderProps } from '@renderer/results/views/treeView/treeHeader';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const baseProps = (): TreeHeaderProps => ({
  keyColWidth: 200,
  isNarrow: false,
  showSearch: false,
  stickyHeaders: false,
  onExpandAll: vi.fn(),
  onCollapseAll: vi.fn(),
  onToggleSearch: vi.fn(),
  onToggleStickyHeaders: vi.fn(),
  onResizeStart: vi.fn(),
  onResizeKey: vi.fn(),
  keyColMin: 120,
  keyColMax: 460
});

describe('TreeHeader', () => {
  it('renders the Key/Value/Type column labels', () => {
    render(<TreeHeader {...baseProps()} />);
    expect(screen.getByText('Key')).toBeInTheDocument();
    expect(screen.getByText('Value')).toBeInTheDocument();
    expect(screen.getByText('Type')).toBeInTheDocument();
  });

  it('hides the Type label in narrow mode', () => {
    render(<TreeHeader {...baseProps()} isNarrow />);
    expect(screen.queryByText('Type')).not.toBeInTheDocument();
  });

  it('fires the toolbar actions', () => {
    const p = baseProps();
    render(<TreeHeader {...p} />);
    fireEvent.click(screen.getByTitle('Expand All'));
    expect(p.onExpandAll).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle('Collapse All'));
    expect(p.onCollapseAll).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('result-search-btn'));
    expect(p.onToggleSearch).toHaveBeenCalled();
    fireEvent.click(screen.getByTitle('Enable sticky headers'));
    expect(p.onToggleStickyHeaders).toHaveBeenCalled();
  });

  /**
   * The handle is a focus stop, so it has to say what it is and what it is set to, and it has to
   * forward the key press.
   */
  it('exposes the resize handle as a splitter and forwards its key presses', () => {
    const p = baseProps();
    render(<TreeHeader {...p} />);
    const handle = screen.getByRole('separator', { name: 'Resize key column' });

    expect(handle).toHaveAttribute('aria-orientation', 'vertical');
    expect(handle).toHaveAttribute('aria-valuenow', '200');
    expect(handle).toHaveAttribute('aria-valuemin', '120');
    expect(handle).toHaveAttribute('aria-valuemax', '460');
    expect(handle).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(p.onResizeKey).toHaveBeenCalled();
    fireEvent.mouseDown(handle);
    expect(p.onResizeStart).toHaveBeenCalled();
  });

  it('reserves the checkbox gutter only in selection mode', () => {
    const { rerender } = render(<TreeHeader {...baseProps()} />);
    expect(screen.queryByTestId('tree-header-select-spacer')).not.toBeInTheDocument();

    rerender(<TreeHeader {...baseProps()} selectionMode />);
    expect(screen.getByTestId('tree-header-select-spacer')).toBeInTheDocument();
  });
});
