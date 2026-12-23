/**
 * `Menu.focusOnOpen`: a menu opened from the keyboard takes focus on its first item, and gives
 * focus back to the element that held it when it closes.
 *
 * Without it, the element that opened the menu keeps focus and its own key handler, so the first
 * ArrowDown reached that element as well as the menu. The connection tree is the first user:
 * Shift+F10 on a row. A pointer-opened menu is unchanged, which the last case pins.
 */
import { Menu, type MenuItem } from '@renderer/components/menu/index';
import { openMenuOfFocus } from '@renderer/components/menu/menuKey';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/featureVisibility/featureVisibilityContext', () => ({
  useFeatureVisibility: () => ({
    isVisible: () => true,
    isLoaded: true,
    visibility: {},
    setVisible: () => {}
  })
}));

const items: MenuItem[] = [
  { id: 'disabled', label: 'Not now', disabled: true },
  { id: 'refresh', label: 'Refresh', onClick: () => {} },
  { id: 'rename', label: 'Rename', onClick: () => {} }
];

/** The first item takes focus one frame after open. */
const nextFrame = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

function setup(focusOnOpen: boolean) {
  const opener = document.createElement('div');
  opener.tabIndex = 0;
  document.body.appendChild(opener);
  opener.focus();
  const anchor = document.createElement('div');
  document.body.appendChild(anchor);

  const view = render(
    <Menu items={items} anchorEl={anchor} open onClose={() => {}} focusOnOpen={focusOnOpen} />
  );
  const close = () =>
    view.rerender(
      <Menu
        items={items}
        anchorEl={anchor}
        open={false}
        onClose={() => {}}
        focusOnOpen={focusOnOpen}
      />
    );
  return { opener, close };
}

afterEach(() => {
  // Unmount first: the menu is a portal into the body, and clearing the body under it breaks
  // React's own removal.
  cleanup();
  document.body.innerHTML = '';
});

describe('Menu — focusOnOpen', () => {
  it('focuses the first enabled item when it opens', async () => {
    setup(true);
    await nextFrame();

    expect(document.activeElement?.textContent).toContain('Refresh');
  });

  it('hands focus back to the opener when it closes', async () => {
    const { opener, close } = setup(true);
    await nextFrame();

    close();

    expect(document.activeElement).toBe(opener);
  });

  it('leaves focus where an item put it, such as a modal it opened', async () => {
    const { opener, close } = setup(true);
    await nextFrame();
    const modalField = document.createElement('input');
    document.body.appendChild(modalField);
    modalField.focus();

    close();

    expect(document.activeElement).toBe(modalField);
    expect(document.activeElement).not.toBe(opener);
  });

  it('moves no focus at all without it, as a pointer-opened menu always did', async () => {
    const { opener } = setup(false);
    await nextFrame();

    expect(document.activeElement).toBe(opener);
  });

  it('focuses the first item of a menu opened from Shift+F10 or the Menu key', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    // The key sends the focused element a contextmenu; its surface opens a pointer-style menu.
    openMenuOfFocus(document);
    render(<Menu items={items} position={{ x: 10, y: 10 }} open onClose={() => {}} />);
    await nextFrame();

    expect(document.activeElement?.textContent).toContain('Refresh');
  });
});
