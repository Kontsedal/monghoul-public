import {
  EDITOR_TOP_PADDING_PX,
  FORMAT_BUTTON_CLEAR_RIGHT_PX,
  FORMAT_BUTTON_RIGHT_PX,
  FORMAT_HINT,
  FORMATTING_TEXT,
  FormatButton
} from '@renderer/editor/formatButton';
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/** The editor's Format button, shared by MongoDB's editor and a SQL draft's. */

const opacityOf = (button: HTMLElement) =>
  Number(/(?:^| )opacity-(\d+)(?: |$)/.exec(button.className)?.[1]);

describe('FormatButton', () => {
  it('names the command and its key, and formats on the click, not the press', () => {
    const onFormat = vi.fn();
    render(<FormatButton busy={false} focused={true} onFormat={onFormat} />);
    const button = screen.getByRole('button', { name: FORMAT_HINT });
    expect(FORMAT_HINT).toMatch(/^Format code \(.+S\)$/);
    const down = createEvent.mouseDown(button);
    fireEvent(button, down);
    // The press keeps the editor's focus and formats nothing: a press that moves away is no click.
    expect(down.defaultPrevented).toBe(true);
    expect(onFormat).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onFormat).toHaveBeenCalledTimes(1);
  });

  it('is off while a format runs, and dimmer then than idle', () => {
    render(<FormatButton busy={true} focused={false} onFormat={vi.fn()} />);
    const button = screen.getByRole('button', { name: FORMAT_HINT });
    expect(button).toBeDisabled();
    expect(button.style.cursor).toBe('wait');
    const disabled = Number(/disabled:opacity-(\d+)/.exec(button.className)?.[1]);
    expect(disabled).toBe(40);
    expect(disabled).toBeLessThan(opacityOf(button));
  });

  it('says Formatting while a format runs, and keeps the command as its name', () => {
    const { rerender } = render(<FormatButton busy={false} focused={false} onFormat={vi.fn()} />);
    const button = screen.getByRole('button', { name: FORMAT_HINT });
    expect(button).toHaveAttribute('title', FORMAT_HINT);
    expect(button).not.toHaveAttribute('aria-describedby');
    rerender(<FormatButton busy={true} focused={false} onFormat={vi.fn()} />);
    expect(FORMATTING_TEXT).toBe('Formatting…');
    expect(button).toHaveAttribute('title', FORMATTING_TEXT);
    expect(button).toHaveAccessibleName(FORMAT_HINT);
    expect(button).toHaveAccessibleDescription(FORMATTING_TEXT);
  });

  it('shows at 70 % with no focus, 85 % with it, full on hover', () => {
    const { rerender } = render(<FormatButton busy={false} focused={false} onFormat={vi.fn()} />);
    const button = screen.getByRole('button', { name: FORMAT_HINT });
    expect(opacityOf(button)).toBe(70);
    expect(button.dataset['focused']).toBe('false');
    rerender(<FormatButton busy={false} focused={true} onFormat={vi.fn()} />);
    expect(opacityOf(button)).toBe(85);
    expect(button.className).toContain('enabled:hover:opacity-100');
  });

  it('floats over the code, clear of the scrollbar, with room for a badge on its left', () => {
    render(<FormatButton busy={false} focused={false} onFormat={vi.fn()} />);
    const button = screen.getByRole('button', { name: FORMAT_HINT });
    const top = Number.parseFloat(button.style.top);
    const height = Number.parseFloat(button.style.height);
    // No row of its own: the editor's margin is smaller than the button.
    expect(top + height).toBeGreaterThan(EDITOR_TOP_PADDING_PX);
    expect(Number.parseFloat(button.style.right)).toBe(FORMAT_BUTTON_RIGHT_PX);
    // The 8 px vertical scrollbar of both editors.
    expect(FORMAT_BUTTON_RIGHT_PX).toBeGreaterThanOrEqual(8);
    expect(FORMAT_BUTTON_CLEAR_RIGHT_PX).toBeGreaterThanOrEqual(
      FORMAT_BUTTON_RIGHT_PX + Number.parseFloat(button.style.width)
    );
  });
});
