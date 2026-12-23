import {
  installMenuKey,
  isEditableTarget,
  isMenuKey,
  openedFromKeyboard,
  openMenuOfFocus
} from '@renderer/components/menu/menuKey';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Shift+F10 and the Menu key open the focused element's menu, and a text field keeps the native
 * menu.
 */

let uninstall: () => void;

beforeEach(() => {
  document.body.innerHTML = '';
  uninstall = installMenuKey(document);
});

afterEach(() => {
  uninstall();
});

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
};

function focusable(tag = 'button'): HTMLElement {
  const el = document.createElement(tag);
  el.tabIndex = 0;
  document.body.appendChild(el);
  el.focus();
  return el;
}

describe('the menu key', () => {
  it('reads Shift+F10 and the Menu key, and nothing else', () => {
    expect(isMenuKey(new KeyboardEvent('keydown', { key: 'ContextMenu' }))).toBe(true);
    expect(isMenuKey(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true }))).toBe(true);
    expect(isMenuKey(new KeyboardEvent('keydown', { key: 'F10' }))).toBe(false);
    expect(isMenuKey(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }))).toBe(false);
  });

  it("sends the focused element a contextmenu, so its own menu opens, and marks the open as the key's", () => {
    const tab = focusable();
    const onMenu = vi.fn((e: MouseEvent) => e.preventDefault());
    tab.addEventListener('contextmenu', onMenu);

    const keydown = press({ key: 'F10', shiftKey: true });

    expect(keydown.defaultPrevented).toBe(true);
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(openedFromKeyboard()).toBe(true);

    press({ key: 'ContextMenu' });
    expect(onMenu).toHaveBeenCalledTimes(2);
  });

  it('sends it to the element the focused container marks (a table cell)', () => {
    const table = focusable('div');
    const cell = document.createElement('div');
    cell.setAttribute('data-menu-key-target', '');
    table.appendChild(cell);
    const onCell = vi.fn();
    cell.addEventListener('contextmenu', onCell);

    press({ key: 'ContextMenu' });

    expect(onCell).toHaveBeenCalledTimes(1);
  });

  it('stays out of a key a surface already handled (the connection tree)', () => {
    const tree = focusable();
    const onMenu = vi.fn();
    tree.addEventListener('contextmenu', onMenu);
    tree.addEventListener('keydown', (e) => e.preventDefault());

    press({ key: 'ContextMenu' });

    expect(onMenu).not.toHaveBeenCalled();
  });
});

describe('the native text menu', () => {
  it('names a text field: an input, a textarea, editable content', () => {
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    document.body.append(input, area, editable);
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(area)).toBe(true);
    expect(isEditableTarget(editable)).toBe(true);
    expect(isEditableTarget(document.createElement('button'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('keeps the native menu on a text field and stops it elsewhere', () => {
    const input = document.createElement('input');
    const button = document.createElement('button');
    document.body.append(input, button);
    const onInput = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const onButton = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });

    input.dispatchEvent(onInput);
    button.dispatchEvent(onButton);

    expect(onInput.defaultPrevented).toBe(false);
    expect(onButton.defaultPrevented).toBe(true);
  });

  it('leaves the key to a focused text field, which shows the native menu', () => {
    const input = focusable('input');
    const onMenu = vi.fn();
    input.addEventListener('contextmenu', onMenu);

    const keydown = press({ key: 'F10', shiftKey: true });

    expect(keydown.defaultPrevented).toBe(false);
    expect(onMenu).not.toHaveBeenCalled();
  });
});

describe("the key's echo", () => {
  /** A `contextmenu` as the platform sends it: trusted. */
  const trusted = () => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'isTrusted', { value: true });
    return event;
  };

  it('stops the one echo on the element the key opened, and lets a right-click elsewhere through', () => {
    const tab = focusable();
    const other = document.createElement('button');
    document.body.appendChild(other);
    const onTab = vi.fn();
    const onOther = vi.fn();
    tab.addEventListener('contextmenu', onTab);
    other.addEventListener('contextmenu', onOther);

    press({ key: 'ContextMenu' });
    expect(onTab).toHaveBeenCalledTimes(1);

    tab.dispatchEvent(trusted());
    expect(onTab).toHaveBeenCalledTimes(1);

    other.dispatchEvent(trusted());
    expect(onOther).toHaveBeenCalledTimes(1);
    // The echo is spent: a second right-click on the tab goes through.
    tab.dispatchEvent(trusted());
    expect(onTab).toHaveBeenCalledTimes(2);
  });

  it('places the menu at the lower left of the focused element', () => {
    const tab = focusable();
    tab.getBoundingClientRect = () =>
      ({ left: 100, top: 50, bottom: 70, right: 300, width: 200, height: 20 }) as DOMRect;
    const onTab = vi.fn();
    tab.addEventListener('contextmenu', onTab);

    openMenuOfFocus(document);

    const event = onTab.mock.calls[0]?.[0] as MouseEvent;
    expect([event.clientX, event.clientY]).toEqual([132, 70]);
  });
});
