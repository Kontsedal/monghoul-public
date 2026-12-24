import { ColorPicker } from '@renderer/components/colorPicker/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Behavior-level tests. They pin the observable contract (trigger label per selection kind,
// open/close, preset select, clear, custom hex entry, root className) rather than the styling
// mechanism.
describe('ColorPicker', () => {
  it('labels the trigger "No Color" when nothing is selected', () => {
    render(<ColorPicker onChange={() => {}} />);
    expect(screen.getByText('No Color')).toBeInTheDocument();
  });

  it('labels the trigger "Preset Color" for a predefined value', () => {
    render(<ColorPicker value="#ef4444" onChange={() => {}} />);
    expect(screen.getByText('Preset Color')).toBeInTheDocument();
  });

  it('labels the trigger "Custom Color" for a non-preset value', () => {
    render(<ColorPicker value="#123456" onChange={() => {}} />);
    expect(screen.getByText('Custom Color')).toBeInTheDocument();
  });

  it('opens the palette on click', () => {
    render(<ColorPicker onChange={() => {}} />);
    expect(screen.queryByText('Preset Colors')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('Preset Colors')).toBeInTheDocument();
    expect(screen.getByTitle('#ef4444')).toBeInTheDocument();
  });

  it('selects a preset color, firing onChange and closing', () => {
    const onChange = vi.fn();
    render(<ColorPicker onChange={onChange} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByTitle('#22c55e'));
    expect(onChange).toHaveBeenCalledWith('#22c55e');
    expect(screen.queryByText('Preset Colors')).not.toBeInTheDocument();
  });

  it('clears the color via the No Color option', () => {
    const onChange = vi.fn();
    render(<ColorPicker value="#ef4444" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'No Color' }));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('accepts a custom hex value and reveals the apply button', () => {
    const onChange = vi.fn();
    render(<ColorPicker onChange={onChange} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.change(screen.getByPlaceholderText('#000000'), { target: { value: '#abcdef' } });
    expect(onChange).toHaveBeenCalledWith('#abcdef');
    expect(screen.getByRole('button', { name: 'Apply Custom Color' })).toBeInTheDocument();
  });

  it('paints the selected No Color row as a selected chip, not in the brand colour', () => {
    render(<ColorPicker onChange={() => {}} />);
    fireEvent.click(screen.getAllByRole('button')[0]!);
    // The trigger carries the same label; the row is the second.
    const row = screen.getAllByRole('button', { name: 'No Color' })[1]!;
    expect(row).toHaveClass('bg-selection', 'border-primary', 'text-foreground');
    expect(row).not.toHaveClass('text-primary');
    expect(row.querySelector('svg')).toHaveClass('text-primary');
  });

  it('leaves the No Color row plain when a colour is chosen', () => {
    render(<ColorPicker value="#ef4444" onChange={() => {}} />);
    fireEvent.click(screen.getAllByRole('button')[0]!);
    const row = screen.getByRole('button', { name: 'No Color' });
    expect(row).not.toHaveClass('bg-selection');
    expect(row.querySelector('svg')).toBeNull();
  });

  it('draws Apply Custom Color as the shared primary button', () => {
    render(<ColorPicker onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.change(screen.getByPlaceholderText('#000000'), { target: { value: '#abcdef' } });
    const apply = screen.getByRole('button', { name: 'Apply Custom Color' });
    expect(apply).toHaveClass('bg-action', 'text-action-text');
    expect(apply).not.toHaveClass('bg-selection', 'text-primary');
  });

  it('applies the root className', () => {
    const { container } = render(<ColorPicker onChange={() => {}} className="my-picker" />);
    expect(container.firstChild).toHaveClass('my-picker');
  });
});
