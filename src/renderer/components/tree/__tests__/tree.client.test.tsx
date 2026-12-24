import { Tree, type TreeNode } from '@renderer/components/tree/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Behavior-level tests: they pin the observable contract (label rendering, expand/collapse,
// onClick, onExpandedChange, role/className) rather than the styling mechanism. Rendered in
// non-sortable mode so no dnd-kit context is required.
const nodes: TreeNode[] = [
  { id: 'a', label: 'Alpha', children: [{ id: 'b', label: 'Beta' }] },
  { id: 'c', label: 'Gamma' }
];

describe('Tree', () => {
  it('renders root node labels', () => {
    render(<Tree nodes={nodes} />);
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Gamma')).toBeInTheDocument();
  });

  it('hides collapsed children and shows them after toggling', () => {
    render(<Tree nodes={nodes} defaultExpandedIds={[]} />);
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('tree-toggle-a'));
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('shows children when expandedIds includes the parent', () => {
    render(<Tree nodes={nodes} expandedIds={['a']} />);
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('calls onClick with the node id when a row is clicked', () => {
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} />);
    fireEvent.click(screen.getByText('Alpha'));
    expect(onClick).toHaveBeenCalledWith(expect.anything(), 'a');
  });

  it('calls onExpandedChange when toggling a controlled tree', () => {
    const onExpandedChange = vi.fn();
    render(<Tree nodes={nodes} expandedIds={[]} onExpandedChange={onExpandedChange} />);
    fireEvent.click(screen.getByTestId('tree-toggle-a'));
    expect(onExpandedChange).toHaveBeenCalledWith(['a']);
  });

  it('exposes the tree role and applies the container className', () => {
    render(<Tree nodes={nodes} className="my-tree" />);
    expect(screen.getByRole('tree')).toHaveClass('my-tree');
  });
});
