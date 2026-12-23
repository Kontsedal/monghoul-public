import { FileLocationPicker } from '@renderer/primitives/form/fileLocationPicker/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('FileLocationPicker', () => {
  it('renders an input and a Browse button', () => {
    render(
      <FileLocationPicker value="" onChange={() => {}} onBrowse={() => {}} placeholder="Pick" />
    );
    expect(screen.getByPlaceholderText('Pick')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /browse/i })).toBeInTheDocument();
  });

  it('calls onBrowse when Browse is clicked', () => {
    const onBrowse = vi.fn();
    render(<FileLocationPicker value="" onChange={() => {}} onBrowse={onBrowse} />);
    fireEvent.click(screen.getByRole('button', { name: /browse/i }));
    expect(onBrowse).toHaveBeenCalled();
  });

  it('calls onChange when the input changes', () => {
    const onChange = vi.fn();
    render(
      <FileLocationPicker
        value=""
        onChange={onChange}
        onBrowse={() => {}}
        readOnly={false}
        placeholder="p"
      />
    );
    fireEvent.change(screen.getByPlaceholderText('p'), { target: { value: '/tmp/x' } });
    expect(onChange).toHaveBeenCalledWith('/tmp/x');
  });

  it('renders an error message', () => {
    render(
      <FileLocationPicker value="" onChange={() => {}} onBrowse={() => {}} error="Bad path" />
    );
    // ONCE: the picker leaves the message to the nested `Input`, which already renders it for the
    // same `error`.
    expect(screen.getAllByText('Bad path')).toHaveLength(1);
  });

  it('shows a success check icon when a value is present and there is no error', () => {
    const { container } = render(
      <FileLocationPicker value="/tmp/x" onChange={() => {}} onBrowse={() => {}} />
    );
    // Browse button icon + success check icon.
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);
  });
});
