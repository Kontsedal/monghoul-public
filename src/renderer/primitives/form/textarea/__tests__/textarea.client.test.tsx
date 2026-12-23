import { Textarea } from '@renderer/primitives/form/textarea/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('Textarea', () => {
  it('renders a label bound to the field', () => {
    render(<Textarea label="Notes" />);
    // `htmlFor` → `id` is the whole reason this beats a caption: clicking the label focuses it.
    expect(screen.getByLabelText('Notes')).toBe(screen.getByRole('textbox'));
  });

  it('keeps a caller-supplied id rather than generating one', () => {
    render(<Textarea id="report-issue-description" label="What happened?" />);
    expect(screen.getByLabelText('What happened?')).toHaveAttribute(
      'id',
      'report-issue-description'
    );
  });

  it('renders an error message', () => {
    render(<Textarea error="Required" placeholder="p" />);
    expect(screen.getByText('Required')).toBeInTheDocument();
  });

  it('forwards value and fires onChange', () => {
    const onChange = vi.fn();
    render(<Textarea value="" onChange={onChange} placeholder="type here" />);
    fireEvent.change(screen.getByPlaceholderText('type here'), { target: { value: 'hi' } });
    expect(onChange).toHaveBeenCalled();
  });

  it('forwards native textarea props (rows, disabled)', () => {
    render(<Textarea rows={3} disabled placeholder="p" />);
    const field = screen.getByPlaceholderText('p');
    expect(field).toHaveAttribute('rows', '3');
    expect(field).toBeDisabled();
  });

  /**
   * `invalid` is the border half of `error`, for a field whose message the `FormField` around it
   * is already printing — the connection modal's URI box. Asserting on the class is asserting on
   * the mechanism, which these tests otherwise avoid; it is the only observable difference, and
   * the alternative is that the two props silently do the same thing.
   */
  it('takes the error border from `invalid` without printing a message', () => {
    render(<Textarea invalid placeholder="p" />);
    const field = screen.getByPlaceholderText('p');
    expect(field.className).toContain('border-error');
    expect(screen.queryByRole('paragraph')).toBeNull();
  });

  it('is not sized by a height, so `rows` decides the box', () => {
    // The one thing this primitive may not inherit from `Input`: `h-9` would fight `rows`.
    render(<Textarea placeholder="p" />);
    expect(screen.getByPlaceholderText('p').className).not.toMatch(/\bh-\d/);
  });
});
