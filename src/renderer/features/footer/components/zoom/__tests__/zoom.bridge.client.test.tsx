/**
 * Why this bridge gets a test when most do not.
 *
 * Zoom is the one control whose state is changed from OUTSIDE its own view more often than from
 * inside it: ctrl+scroll and ctrl+± go through the keybinding system and the `window` wheel
 * listener, never through this component. `ZoomView` is `memo()`-wrapped, so the status-bar
 * readout is correct only if those external writes cross the memo boundary, and nothing else in
 * the stack notices if they stop:
 *
 * - **The controller test can't.** `api.percent.value` is right either way; what breaks is a
 *   re-render two layers up.
 * - **The view test can't.** It is handed a plain object and never subscribes to anything.
 * - **Types and lint can't.** `percent: string` matches a live value and a frozen one.
 *
 * What the cases guard:
 *
 * 1. `use(api.level)`. Reading `api.level.value` freezes the segment on the level it mounted with
 *    while ctrl+scroll goes on rescaling the app around it ("repaints on a step that changes
 *    nothing but the level").
 * 2. `level` in the `useMemo` dependency list. Without it the bridge re-renders, hands back the
 *    previous object, and `memo()` bails out. Same case.
 * 3. `use(api.isOpen)`. Without it the popover never paints; all six popover cases catch it.
 * 4. The click-outside listener is `'mousedown'`, not `'click'`, which is why that case uses
 *    `fireEvent.mouseDown`.
 *
 * Nothing is mocked. `deps.platform.setZoom` is the real service, which swallows the absent Tauri
 * host, and `deps.kv` is the real one over the headless `localStorage`, cleared between cases so
 * one test's level cannot seed the next one's.
 */
import { ZoomControl } from '@renderer/features/footer/components/zoom/index';
import { ZOOM_KEY } from '@renderer/features/footer/components/zoom/zoom.constants';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

function renderControl(storedLevel?: number) {
  // Seeded before the root is built, because the controller reads `deps.kv` at construction.
  if (storedLevel !== undefined) localStorage.setItem(ZOOM_KEY, String(storedLevel));
  const harness = testHarness();
  render(<ZoomControl />, { wrapper: harness.wrapper });
  // The same instance the App bridge's `useZoom()` drives, which is the point of attaching to the
  // root rather than to the Footer.
  return { zoom: harness.root.api.ensureZoom() };
}

const trigger = () => screen.getByTestId('footer-zoom-btn');
const readout = () => screen.getByTestId('zoom-readout');

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('useZoomBridge', () => {
  it('repaints the segment when the level is changed from outside React', () => {
    const { zoom } = renderControl();
    expect(trigger()).toHaveTextContent('100%');

    // What ctrl+scroll and ctrl+= do: a write on the controller, with no React event
    // anywhere near it.
    act(() => {
      zoom.zoomIn();
      zoom.zoomIn();
    });

    expect(trigger()).toHaveTextContent('110%');
  });

  /**
   * The case above is NOT enough on its own: leaving 100% also flips `isDefault`, whose own
   * subscription re-renders the bridge and re-runs its `useMemo`, so a `level` read straight off
   * the signal still happens to be fresh. Stepping *between two non-default rungs* moves `level`
   * and nothing else, which is the only shape that isolates it.
   */
  it('repaints on a step that changes nothing but the level', () => {
    const { zoom } = renderControl(1.05);
    expect(trigger()).toHaveTextContent('105%');

    act(() => {
      zoom.zoomIn();
    });

    expect(trigger()).toHaveTextContent('110%');
  });

  it('opens and closes the popover from the trigger', () => {
    renderControl();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(trigger());
    expect(screen.getByRole('dialog', { name: 'Interface zoom' })).toBeInTheDocument();

    fireEvent.click(trigger());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('steps the level from the popover and keeps it open', () => {
    renderControl();
    fireEvent.click(trigger());

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));

    expect(readout()).toHaveTextContent('105%');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(localStorage.getItem(ZOOM_KEY)).toBe('1.05');
  });

  it('closes on a preset, and the segment agrees with the choice', () => {
    renderControl();
    fireEvent.click(trigger());

    fireEvent.click(screen.getByRole('button', { name: '150%' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveTextContent('150%');
    expect(localStorage.getItem(ZOOM_KEY)).toBe('1.5');
  });

  it('closes on a click outside, and not on one inside', () => {
    renderControl();
    fireEvent.click(trigger());

    // Inside first: a mousedown in the popover must not dismiss it, or the ± buttons would
    // close it before their own click landed.
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Escape and hands focus back to the trigger', () => {
    renderControl();
    fireEvent.click(trigger());

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger());
  });

  it('drops its listeners once closed', () => {
    // A leaked `document` listener would make an unrelated Escape or click keep calling
    // `closeMenu` on a popover nobody can see.
    const { zoom } = renderControl();
    fireEvent.click(trigger());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(zoom.isOpen.value).toBe(false);

    act(() => {
      zoom.openMenu();
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
