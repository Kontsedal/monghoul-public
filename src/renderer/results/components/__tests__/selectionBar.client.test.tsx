import { SelectionBar, type SelectionBarProps } from '@renderer/results/components/selectionBar';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const baseProps: SelectionBarProps = {
  count: 1,
  noun: 'document',
  allSelected: false,
  onSelectAll: () => {},
  onCopy: () => {},
  onDiff: () => {},
  onDelete: undefined,
  onCancel: () => {}
};

describe('SelectionBar', () => {
  it('pluralises the count label', () => {
    const { rerender } = render(<SelectionBar {...baseProps} />);
    expect(screen.getByText(/1 document selected/)).toBeInTheDocument();

    rerender(<SelectionBar {...baseProps} count={3} />);
    expect(screen.getByText(/3 documents selected/)).toBeInTheDocument();
  });

  it('hides Diff below two selected', () => {
    const { rerender } = render(<SelectionBar {...baseProps} />);
    expect(screen.queryByText('Diff')).not.toBeInTheDocument();

    rerender(<SelectionBar {...baseProps} count={2} />);
    expect(screen.getByText('Diff')).toBeInTheDocument();
  });

  it('hides Delete when no delete handler is given', () => {
    const { rerender } = render(<SelectionBar {...baseProps} />);
    expect(screen.queryByText('Delete')).not.toBeInTheDocument();

    rerender(<SelectionBar {...baseProps} onDelete={() => {}} />);
    expect(screen.getByText('Delete')).toBeInTheDocument();
  });

  // Off with its reason, as the bulk menu's Delete row.
  it('turns Delete off with the reason as its tooltip', () => {
    const onDelete = vi.fn();
    render(
      <SelectionBar
        {...baseProps}
        onDelete={onDelete}
        deleteDisabledReason="The database is write protected"
      />
    );
    const button = screen.getByTestId('selection-delete-btn');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'The database is write protected');
    fireEvent.click(button);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('fires the action callbacks', () => {
    const onCopy = vi.fn();
    const onDiff = vi.fn();
    const onDelete = vi.fn();
    const onCancel = vi.fn();
    render(
      <SelectionBar
        {...baseProps}
        count={2}
        onCopy={onCopy}
        onDiff={onDiff}
        onDelete={onDelete}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByText('Copy'));
    fireEvent.click(screen.getByText('Diff'));
    fireEvent.click(screen.getByText('Delete'));
    fireEvent.click(screen.getByText('Cancel'));

    expect(onCopy).toHaveBeenCalledOnce();
    expect(onDiff).toHaveBeenCalledOnce();
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('shows the select-all box indeterminate on a partial selection', () => {
    const onSelectAll = vi.fn();
    const { rerender } = render(<SelectionBar {...baseProps} onSelectAll={onSelectAll} />);
    const box = () => screen.getByRole('checkbox') as HTMLInputElement;
    expect(box().indeterminate).toBe(true);
    expect(box().checked).toBe(false);

    rerender(<SelectionBar {...baseProps} allSelected onSelectAll={onSelectAll} />);
    expect(box().indeterminate).toBe(false);
    expect(box().checked).toBe(true);

    fireEvent.click(box());
    expect(onSelectAll).toHaveBeenCalledWith(false);
  });
});
