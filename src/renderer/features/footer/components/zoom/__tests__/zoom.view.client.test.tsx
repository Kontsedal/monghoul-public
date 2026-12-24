/**
 * The zoom control's presentation, over a frozen contract.
 *
 * Beyond "the handlers fire", this pins the *emphasis* rule: the percentage is always on screen
 * and the styling, not the presence, carries "you are not at 100%". That is inline `style`,
 * invisible to a role query, so a revert to a plain label would go unnoticed without the two
 * colour assertions.
 */

import type { ZoomController } from '@renderer/features/footer/components/zoom/zoom.types';
import { ZoomView } from '@renderer/features/footer/components/zoom/zoom.view';
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

function makeController(overrides: Partial<ZoomController> = {}): ZoomController {
  return {
    level: 1,
    isDefault: true,
    canZoomIn: true,
    canZoomOut: true,
    resetShortcut: 'Ctrl+0',
    wheelHint: 'Ctrl + scroll to zoom anywhere',
    isOpen: false,
    buttonRef: createRef<HTMLButtonElement>(),
    menuRef: createRef<HTMLDivElement>(),
    toggleMenu: vi.fn(),
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    onReset: vi.fn(),
    onSelectLevel: vi.fn(),
    ...overrides
  };
}

const trigger = () => screen.getByTestId('footer-zoom-btn');
const preset = (label: string) => screen.getByRole('button', { name: label });
const readout = () => screen.getByTestId('zoom-readout');

describe('ZoomView — the status-bar segment', () => {
  it('shows the level while closed and delegates opening', () => {
    const toggleMenu = vi.fn();
    render(<ZoomView controller={makeController({ toggleMenu })} />);

    expect(trigger()).toHaveTextContent('100%');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(trigger());

    expect(toggleMenu).toHaveBeenCalledOnce();
  });

  it('names the level in its accessible name, not only in the visible digits', () => {
    render(<ZoomView controller={makeController({ level: 1.25, isDefault: false })} />);

    expect(screen.getByRole('button', { name: 'Interface zoom, 125%' })).toBeInTheDocument();
  });

  /**
   * The label gets no accent off 100%: `--color-info` is the MCP unread dot's blue, so an ordinary
   * 90% would look like a warning. The segment is an ordinary footer button at every level, and as
   * it is inline `style`, nothing else in the stack can see a change back.
   */
  it('gives the label the same treatment at 100% and off it', () => {
    // Compared as the raw `style` attribute rather than through `toHaveStyle`: the value is a CSS
    // custom property, and a headless DOM with no stylesheet resolves `var(...)` to the empty
    // string, which would pass against anything.
    const labelStyle = () => trigger().querySelector('span')?.getAttribute('style') ?? '';

    const { unmount } = render(<ZoomView controller={makeController()} />);
    const atDefault = labelStyle();
    // `inherit` is what makes it match every other footer button.
    expect(atDefault).toContain('color: inherit');
    unmount();

    render(<ZoomView controller={makeController({ level: 0.75, isDefault: false })} />);
    expect(labelStyle()).toBe(atDefault);
  });
});

describe('ZoomView — the popover', () => {
  const open = (overrides: Partial<ZoomController> = {}) =>
    render(<ZoomView controller={makeController({ isOpen: true, ...overrides })} />);

  it('steps the level from the ± buttons', () => {
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();
    open({ onZoomIn, onZoomOut, level: 1.1, isDefault: false });

    expect(screen.getByRole('dialog', { name: 'Interface zoom' })).toBeInTheDocument();
    expect(readout()).toHaveTextContent('110%');

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));

    expect(onZoomIn).toHaveBeenCalledOnce();
    expect(onZoomOut).toHaveBeenCalledOnce();
  });

  it('disables the end of the ladder it has reached', () => {
    open({ canZoomIn: false, canZoomOut: true, level: 2, isDefault: false });

    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeEnabled();
  });

  /*
   * The step buttons' fill is near-invisible on the popover, so the edge is the whole button. A
   * disabled step keeps the divider token, as `Button` does.
   */
  it('draws a live step on the control edge token and a disabled one on the divider', () => {
    open({ canZoomIn: false, canZoomOut: true, level: 2, isDefault: false });

    expect(screen.getByRole('button', { name: 'Zoom out' }).style.borderColor).toBe(
      'var(--color-border-control)'
    );
    expect(screen.getByRole('button', { name: 'Zoom in' }).style.borderColor).toBe(
      'var(--color-border)'
    );
  });

  it('offers every preset and marks the active one', () => {
    const onSelectLevel = vi.fn();
    open({ level: 1.25, isDefault: false, onSelectLevel });

    for (const label of ['50%', '75%', '125%', '150%', '200%']) {
      expect(preset(label)).toBeInTheDocument();
    }
    expect(preset('125%')).toHaveAttribute('aria-pressed', 'true');
    expect(preset('150%')).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(preset('200%'));

    expect(onSelectLevel).toHaveBeenCalledWith(2);
  });

  it('offers Reset with the bound chord, and disables it at 100%', () => {
    const onReset = vi.fn();
    const { unmount } = open({ onReset, level: 1.5, isDefault: false });

    const reset = screen.getByRole('button', { name: /Reset to 100%/ });
    expect(reset).toHaveTextContent('Ctrl+0');
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledOnce();
    unmount();

    // At 100% there is nothing to reset to, so the row is dead rather than misleading.
    open();
    expect(screen.getByRole('button', { name: /Reset to 100%/ })).toBeDisabled();
  });

  it('drops the chord chip when the reset command is unbound', () => {
    open({ resetShortcut: '', level: 1.5, isDefault: false });

    expect(screen.getByRole('button', { name: 'Reset to 100%' })).toBeInTheDocument();
    expect(screen.queryByText('Ctrl+0')).not.toBeInTheDocument();
  });

  it('rounds the readout instead of printing binary64 noise', () => {
    // 1.15 * 100 is 114.99999999999999 — the view formats the raw level, so the rounding in
    // `formatZoom` is what stands between the readout and that string.
    open({ level: 1.15, isDefault: false });

    expect(readout()).toHaveTextContent('115%');
  });

  /** The wheel path is the fastest and the least discoverable — the hint is the only sign. */
  it('spells out the wheel modifier', () => {
    open({ wheelHint: '⌘ + scroll to zoom anywhere' });

    expect(screen.getByText('⌘ + scroll to zoom anywhere')).toBeInTheDocument();
  });
});
