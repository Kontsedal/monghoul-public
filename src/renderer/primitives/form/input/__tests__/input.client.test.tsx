import { Input } from '@renderer/primitives/form/input/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('Input', () => {
  it('renders a label', () => {
    render(<Input label="Name" />);
    expect(screen.getByText('Name')).toBeInTheDocument();
  });

  it('renders an error message', () => {
    render(<Input error="Required" placeholder="p" />);
    expect(screen.getByText('Required')).toBeInTheDocument();
  });

  it('forwards value and fires onChange', () => {
    const onChange = vi.fn();
    render(<Input value="" onChange={onChange} placeholder="type here" />);
    fireEvent.change(screen.getByPlaceholderText('type here'), { target: { value: 'hi' } });
    expect(onChange).toHaveBeenCalled();
  });

  it('forwards native input props (type, disabled)', () => {
    render(<Input type="email" disabled placeholder="p" />);
    const input = screen.getByPlaceholderText('p');
    expect(input).toHaveAttribute('type', 'email');
    expect(input).toBeDisabled();
  });

  /**
   * The three validity states, and the only place these tests assert on a CLASS: it is the one
   * observable difference between them, and the alternative is that three props silently do the
   * same thing. `Textarea`'s `invalid` case says the same.
   *
   * `invalid` is the border half of `error` for a field whose message the `FormField` around it
   * already prints — without it the field a red caption was ABOUT looked exactly like the fields
   * it was not. `valid` is the other end: a value the app has ACCEPTED, which the colour
   * picker's hex box had hand-rolled because `error` was a boolean and had no name for green.
   */
  it('takes the error border from `invalid` without printing a message', () => {
    render(<Input invalid placeholder="p" />);
    expect(screen.getByPlaceholderText('p').className).toContain('border-error');
    expect(screen.queryByRole('paragraph')).toBeNull();
  });

  it('takes a success border from `valid`', () => {
    render(<Input valid placeholder="p" />);
    expect(screen.getByPlaceholderText('p').className).toContain('border-success');
  });

  it('shows the failure when a field is somehow both', () => {
    render(<Input invalid valid placeholder="p" />);
    const field = screen.getByPlaceholderText('p');
    expect(field.className).toContain('border-error');
    expect(field.className).not.toContain('border-success');
  });

  it('leaves an ordinary field on the control border', () => {
    render(<Input placeholder="p" />);
    const field = screen.getByPlaceholderText('p');
    expect(field.className).not.toContain('border-error');
    expect(field.className).not.toContain('border-success');
  });
});
