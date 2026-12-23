/**
 * The narrow result panel's view switcher, on the REAL `Menu`. A keyboard user must be able to
 * open it with Enter and Space, close it with Escape, and have the focus move into it. These
 * cases drive it with keys, and read roles and `aria-checked` rather than classes, because the
 * claim is about what a keyboard and a screen reader get.
 */
import { CompactViewSelect } from '@renderer/results/components/header/compactViewSelect';
import { ViewType } from '@renderer/results/values/resultTypes';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * ONE object for every call, as the real provider gives. A fresh `isVisible` per render makes
 * `Menu` re-subscribe its key listener on every render, and a key pressed between the unsubscribe
 * and the deferred subscribe reaches nothing.
 */
const featureVisibility = vi.hoisted(() => ({
  isVisible: () => true,
  isLoaded: true,
  visibility: {},
  setVisible: () => {}
}));
vi.mock('@renderer/featureVisibility/featureVisibilityContext', () => ({
  useFeatureVisibility: () => featureVisibility
}));

const VIEWS = [ViewType.TABLE, ViewType.TREE, ViewType.RAW, ViewType.CHART];

/** `Menu` adds its key listener after a timeout and moves focus one frame after open. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

function setup() {
  const onViewChange = vi.fn();
  render(
    <CompactViewSelect views={VIEWS} currentView={ViewType.TABLE} onViewChange={onViewChange} />
  );
  const trigger = screen.getByRole('button', { name: 'Result view: Table' });
  return { onViewChange, trigger };
}

/**
 * Open the menu the way a keyboard user does: focus the button, then press it. Enter or Space on
 * a button fires a click with `detail` 0, which is also what `fireEvent.click` sends.
 */
async function openFromKeyboard(trigger: HTMLElement) {
  trigger.focus();
  fireEvent.click(trigger, { detail: 0 });
  await settle();
}

/** A pointer click counts its clicks from 1. */
async function openWithPointer(trigger: HTMLElement) {
  trigger.focus();
  fireEvent.click(trigger, { detail: 1 });
  await settle();
}

/**
 * Press a key on the focused element, then yield. `Menu` re-attaches its key listener behind a
 * timeout after every focus move, so a second key in the same macrotask would reach nothing.
 */
async function pressKey(key: string) {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
  await settle();
}

afterEach(() => {
  cleanup();
});

describe('CompactViewSelect', () => {
  it('is a menu button that says it is closed, and names the current view', () => {
    const { trigger } = setup();

    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveTextContent('Table');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens a menu of every view, with only the current one checked', async () => {
    const { trigger } = setup();
    await openFromKeyboard(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const rows = screen.getAllByRole('menuitemradio');
    expect(rows.map((row) => row.textContent)).toEqual(['Table', 'Tree', 'JSON', 'Chart']);
    expect(rows.map((row) => row.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
      'false'
    ]);
    // The chosen row is marked by the selection ground, not by a primary label, and it keeps
    // the ground while it has focus, which it has on open.
    const chosen = screen.getByTestId('menu-item-table');
    expect(chosen.className).toContain('bg-selection');
    expect(chosen.className).not.toContain('text-primary');
    expect(screen.getByTestId('menu-item-tree').className).not.toContain('bg-selection');
  });

  it('moves focus into the menu, and picks a view with the arrows and Enter', async () => {
    const { trigger, onViewChange } = setup();
    await openFromKeyboard(trigger);

    expect(document.activeElement).toBe(screen.getAllByRole('menuitemradio')[0]);
    await pressKey('ArrowDown');
    expect(document.activeElement).toHaveTextContent('Tree');
    await pressKey('Enter');

    expect(onViewChange).toHaveBeenCalledWith(ViewType.TREE);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Escape and gives focus back to the button', async () => {
    const { trigger, onViewChange } = setup();
    await openFromKeyboard(trigger);

    await pressKey('Escape');

    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(trigger);
    expect(onViewChange).not.toHaveBeenCalled();
  });

  it('leaves focus on the button when the pointer opens it, as Menu does', async () => {
    const { trigger, onViewChange } = setup();
    await openWithPointer(trigger);

    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'JSON' }));
    expect(onViewChange).toHaveBeenCalledWith(ViewType.RAW);
    expect(screen.queryByRole('menu')).toBeNull();

    await openWithPointer(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
