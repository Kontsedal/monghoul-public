import { Switch } from '@renderer/primitives/form/switch/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('Switch', () => {
  it('renders label and description', () => {
    render(<Switch checked={false} onChange={() => {}} label="Dark mode" description="theme" />);
    expect(screen.getByText('Dark mode')).toBeInTheDocument();
    expect(screen.getByText('theme')).toBeInTheDocument();
  });

  it('exposes role=switch reflecting aria-checked', () => {
    render(<Switch checked onChange={() => {}} label="x" />);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });

  it('toggles via onChange when enabled', () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="x" />);
    fireEvent.click(screen.getByRole('switch'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  /**
   * A switch whose text lives in a sibling element, such as each row of the interface debloater,
   * has no `label` and takes `ariaLabel`. With neither, a screen reader says "switch" and nothing
   * else. A visible `label` wins, so the name is not given twice.
   */
  it('takes its name from ariaLabel when it has no visible label', () => {
    const { rerender } = render(<Switch checked onChange={() => {}} ariaLabel="Zoom control" />);
    expect(screen.getByRole('switch', { name: 'Zoom control' })).toBeInTheDocument();

    rerender(<Switch checked onChange={() => {}} label="Visible" ariaLabel="Zoom control" />);
    expect(screen.getByRole('switch')).not.toHaveAttribute('aria-label');
  });

  it('is disabled when disabled', () => {
    render(<Switch checked={false} onChange={() => {}} disabled label="x" />);
    expect(screen.getByRole('switch')).toBeDisabled();
  });
  /**
   * A disabled switch does not fire `onChange` on a click on its `<label>`. The inner control is
   * `disabled`, which is what blocks the click, so the `<label>` needs no handler of its own.
   */
  it('does not fire onChange when the label of a disabled control is clicked', () => {
    const onChange = vi.fn();
    render(
      <Switch checked={false} onChange={onChange} disabled label="lbl" data-testid="subject" />
    );
    fireEvent.click(screen.getByTestId('subject'));
    fireEvent.click(screen.getByText('lbl'));
    expect(onChange).not.toHaveBeenCalled();
  });
});
