import { Checkbox } from '@renderer/primitives/form/checkbox/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('Checkbox', () => {
  it('renders label and description', () => {
    render(<Checkbox checked={false} onChange={() => {}} label="Accept" description="the terms" />);
    expect(screen.getByText('Accept')).toBeInTheDocument();
    expect(screen.getByText('the terms')).toBeInTheDocument();
  });

  it('reflects the checked state on the underlying input', () => {
    render(<Checkbox checked onChange={() => {}} label="x" />);
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('calls onChange with the toggled value when enabled', () => {
    const onChange = vi.fn();
    render(<Checkbox checked={false} onChange={onChange} label="x" />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('is disabled when disabled', () => {
    render(<Checkbox checked={false} onChange={() => {}} disabled label="x" />);
    expect(screen.getByRole('checkbox')).toBeDisabled();
  });

  /**
   * A disabled checkbox does not fire `onChange` on a click on its `<label>`. The inner control is
   * `disabled`, which is what blocks the click, so the `<label>` needs no handler of its own.
   */
  it('does not fire onChange when the label of a disabled control is clicked', () => {
    const onChange = vi.fn();
    render(
      <Checkbox checked={false} onChange={onChange} disabled label="lbl" data-testid="subject" />
    );
    fireEvent.click(screen.getByTestId('subject'));
    fireEvent.click(screen.getByText('lbl'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows an icon when checked or indeterminate', () => {
    const { container, rerender } = render(<Checkbox checked onChange={() => {}} />);
    expect(container.querySelector('svg')).toBeInTheDocument();
    rerender(<Checkbox checked={false} indeterminate onChange={() => {}} />);
    expect(container.querySelector('svg')).toBeInTheDocument();
  });
});
