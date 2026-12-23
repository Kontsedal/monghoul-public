/**
 * `Tabs`' pointer interface and its overflow menu: everything the strip does besides a plain left
 * click. Each mechanism fails silently (the tab does not close, the menu opens empty, the strip
 * does not move).
 *
 * - Middle click closes on `auxclick`, so a press that ends elsewhere does not close the tab. The
 *   `preventDefault` that suppresses autoscroll is on `mousedown`, because that is when autoscroll
 *   begins.
 * - The context menu and double click forward to per-tab callbacks. With no callback the event is
 *   left alone, so an enclosing handler still sees it.
 * - The overflow menu lists every tab. Its labels fall back from `text` to a string `label` to the
 *   id, because `label` is a `ReactNode` and cannot go in a menu.
 * - The wheel-to-horizontal scroll is registered with `passive: false` so it can `preventDefault`.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  useTheme: () => ({ currentTheme: { colors: { background: '#1e1e1e' } } })
}));

import { type TabItem, Tabs } from '@renderer/components/tabs/index';

function setup(tabs: TabItem[], value: string | false = 'a') {
  const onChange = vi.fn();
  const { container } = render(<Tabs value={value} tabs={tabs} onChange={onChange} />);
  return {
    onChange,
    container,
    tab: (label: string) => screen.getByRole('tab', { name: label }),
    overflow: () => within(container).getByRole('button', { name: 'All tabs' })
  };
}

const TABS: TabItem[] = [
  { id: 'a', label: 'Tab A' },
  { id: 'b', label: 'Tab B' }
];

/**
 * Testing Library has no `fireEvent.auxClick` shorthand, so the event is named explicitly.
 * `bubbles` matters: React delegates at the root, so a non-bubbling event reaches no handler.
 */
const auxClick = (el: Element, button: number) =>
  fireEvent(el, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button }));

describe('Tabs — which clicks activate a tab', () => {
  it('activates on a left click', () => {
    const t = setup(TABS);

    fireEvent.click(t.tab('Tab B'), { button: 0 });

    expect(t.onChange).toHaveBeenCalledWith(expect.anything(), 'b');
  });

  it('does not activate on a right click', () => {
    // A right click opens a context menu. Activating the tab underneath it would move the user
    // somewhere they did not ask to go before the menu appears.
    const t = setup(TABS);

    fireEvent.click(t.tab('Tab B'), { button: 2 });

    expect(t.onChange).not.toHaveBeenCalled();
  });

  it('does not activate on a middle click', () => {
    // Middle click closes; it must not also switch to the tab on the way out.
    const t = setup(TABS);

    fireEvent.click(t.tab('Tab B'), { button: 1 });

    expect(t.onChange).not.toHaveBeenCalled();
  });
});

describe('Tabs — closing with the wheel button', () => {
  const withClose = () => {
    const onClose = vi.fn();
    const t = setup([
      { id: 'a', label: 'Tab A' },
      { id: 'b', label: 'Tab B', onClose }
    ]);
    return { ...t, onClose };
  };

  it('closes the tab that was clicked', () => {
    const { tab, onClose } = withClose();

    auxClick(tab('Tab B'), 1);

    expect(onClose).toHaveBeenCalledWith('b');
  });

  it('suppresses the autoscroll on mousedown, where it actually starts', () => {
    // The half that has to be on `mousedown`: Chrome begins its middle-click autoscroll there, so a
    // `preventDefault` on `auxclick` is too late to stop the cursor appearing.
    const { tab } = withClose();

    const notCancelled = fireEvent.mouseDown(tab('Tab B'), { button: 1 });

    expect(notCancelled).toBe(false);
  });

  it('leaves a left mousedown alone, so the drag sensor still sees it', () => {
    // `preventDefault` on every mousedown would stop dnd-kit's pointer sensor from ever starting a
    // tab drag.
    const { tab } = withClose();

    const notCancelled = fireEvent.mouseDown(tab('Tab B'), { button: 0 });

    expect(notCancelled).toBe(true);
  });

  it('does not close on a mousedown — the press has to complete', () => {
    // The close stays on `auxclick`: pressing the wheel on a tab and releasing somewhere else
    // is not a click, and closing on the press would make that gesture destructive.
    const { tab, onClose } = withClose();

    fireEvent.mouseDown(tab('Tab B'), { button: 1 });

    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores anything that is not the middle button', () => {
    // `auxclick` also fires for the RIGHT button, where closing the tab would be a destructive
    // surprise on the way to a context menu.
    const { tab, onClose } = withClose();

    auxClick(tab('Tab B'), 2);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('does nothing for a tab that has no close callback', () => {
    // A tab that cannot be closed this way simply is not.
    const t = setup(TABS);

    const notCancelled = auxClick(t.tab('Tab A'), 1);

    // Still prevented (the branch runs), but there is nothing to call.
    expect(notCancelled).toBe(false);
    expect(t.onChange).not.toHaveBeenCalled();
  });

  it('leaves a disabled tab alone', () => {
    const onClose = vi.fn();
    const t = setup([
      { id: 'a', label: 'Tab A' },
      { id: 'b', label: 'Tab B', disabled: true, onClose }
    ]);

    auxClick(t.tab('Tab B'), 1);

    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Tabs — a tab’s own context menu and rename gesture', () => {
  it('forwards a right click with the event and the tab id', () => {
    const onContextMenu = vi.fn();
    const t = setup([{ id: 'a', label: 'Tab A', onContextMenu }]);

    fireEvent.contextMenu(t.tab('Tab A'));

    expect(onContextMenu).toHaveBeenCalledWith(expect.anything(), 'a');
  });

  it('suppresses the native menu only when a tab claims the event', () => {
    // A tab with no handler must NOT preventDefault, or an enclosing surface that wants to show its
    // own menu never gets one.
    const claimed = setup([{ id: 'a', label: 'Tab A', onContextMenu: vi.fn() }]);
    expect(fireEvent.contextMenu(claimed.tab('Tab A'))).toBe(false);

    const unclaimed = setup([{ id: 'b', label: 'Tab B' }]);
    expect(fireEvent.contextMenu(unclaimed.tab('Tab B'))).toBe(true);
  });

  it('starts a rename on a double click', () => {
    // `onRename`, not `onDoubleClick`: `F2` on the focused tab calls the same thing, so the
    // callback is named for what it does.
    const onRename = vi.fn();
    const t = setup([{ id: 'a', label: 'Tab A', onRename }]);

    fireEvent.doubleClick(t.tab('Tab A'));

    expect(onRename).toHaveBeenCalledWith('a');
  });

  it('does not throw on a double click for a tab that has no handler', () => {
    const t = setup(TABS);

    expect(() => fireEvent.doubleClick(t.tab('Tab A'))).not.toThrow();
  });
});

describe('Tabs — the overflow menu', () => {
  it('lists every tab', () => {
    // The narrow-window route to a tab that has scrolled out of the strip, so it has to hold
    // ALL of them rather than only the overflowing ones.
    const t = setup(TABS);

    fireEvent.click(t.overflow());

    const menu = screen.getByRole('dialog', { name: 'All tabs' });
    expect(within(menu).getByText('Tab A')).toBeInTheDocument();
    expect(within(menu).getByText('Tab B')).toBeInTheDocument();
  });

  it('activates the tab picked from it', () => {
    const t = setup(TABS);
    fireEvent.click(t.overflow());

    fireEvent.click(within(screen.getByRole('dialog', { name: 'All tabs' })).getByText('Tab B'));

    expect(t.onChange).toHaveBeenCalledWith(expect.anything(), 'b');
  });

  it('toggles closed on a second click of the same button', () => {
    // Without the toggle the button only ever opens, and the menu's own outside-click never fires
    // for a click on its anchor.
    const t = setup(TABS);
    fireEvent.click(t.overflow());
    expect(screen.getByRole('dialog', { name: 'All tabs' })).toBeInTheDocument();

    fireEvent.click(t.overflow());

    expect(screen.queryByRole('dialog', { name: 'All tabs' })).not.toBeInTheDocument();
  });

  it('offers a close action for a tab that can be closed, and not for one that cannot', () => {
    const onClose = vi.fn();
    const t = setup([
      { id: 'a', label: 'Tab A' },
      { id: 'b', label: 'Tab B', onClose }
    ]);

    fireEvent.click(t.overflow());

    const menu = screen.getByRole('dialog', { name: 'All tabs' });
    expect(within(menu).getAllByRole('button', { name: /^Close / })).toHaveLength(1);
    expect(within(menu).getByRole('button', { name: 'Close Tab B' })).toBeInTheDocument();
  });

  it('closes the tab from the menu without activating it', () => {
    // The action stops propagation. Otherwise the row's `onClick` also fires, so closing a tab from
    // the menu would switch to it first: a visible flash of a tab that is on its way out.
    const onClose = vi.fn();
    const t = setup([
      { id: 'a', label: 'Tab A' },
      { id: 'b', label: 'Tab B', onClose }
    ]);
    fireEvent.click(t.overflow());

    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'All tabs' })).getByRole('button', {
        name: 'Close Tab B'
      })
    );

    expect(onClose).toHaveBeenCalledWith('b');
    expect(t.onChange).not.toHaveBeenCalled();
  });

  it('prefers a tab’s plain-text label over its rendered one', () => {
    // `label` is a ReactNode — in the real tab strip it carries an icon and a dirty marker — so
    // a menu row cannot use it. `text` is the plain-text twin, and it wins when present.
    const t = setup([{ id: 'a', label: <span>rendered</span>, text: 'Plain Text' }]);

    fireEvent.click(t.overflow());

    expect(
      within(screen.getByRole('dialog', { name: 'All tabs' })).getByText('Plain Text')
    ).toBeInTheDocument();
  });

  it('falls back to a string label when there is no text', () => {
    const t = setup([{ id: 'a', label: 'Just A String' }]);

    fireEvent.click(t.overflow());

    expect(
      within(screen.getByRole('dialog', { name: 'All tabs' })).getByText('Just A String')
    ).toBeInTheDocument();
  });

  it('falls back to the tab id when the label is not a string', () => {
    // The last resort, and the reason it is not blank: a menu row with no text is unclickable
    // in practice, so the id — ugly but real — is shown instead.
    const t = setup([{ id: 'tab-42', label: <span>icon only</span> }]);

    fireEvent.click(t.overflow());

    expect(
      within(screen.getByRole('dialog', { name: 'All tabs' })).getByText('tab-42')
    ).toBeInTheDocument();
  });

  it('marks the current tab in the menu and carries a tab’s disabled state into it', () => {
    const t = setup(
      [
        { id: 'a', label: 'Tab A' },
        { id: 'b', label: 'Tab B', disabled: true }
      ],
      'a'
    );

    fireEvent.click(t.overflow());

    const menu = screen.getByRole('dialog', { name: 'All tabs' });
    expect(within(menu).getByRole('option', { name: /Tab A/ })).toHaveAttribute(
      'aria-current',
      'page'
    );
    // The disabled row cannot be activated from the menu either — the state travels with it
    // rather than being a property of the strip alone.
    expect(within(menu).getByRole('option', { name: /Tab B/ })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    fireEvent.click(within(menu).getByText('Tab B'));
    expect(t.onChange).not.toHaveBeenCalled();
  });
});

describe('Tabs — the wheel scrolls the strip sideways', () => {
  /** SimpleBar's scrollable node, which is what the effect attaches to. */
  const strip = (container: HTMLElement) =>
    container.querySelector('.simplebar-content-wrapper') as HTMLElement;

  it('turns a vertical wheel into horizontal scroll', () => {
    // A tab strip is one row tall, so a vertical wheel over it can only sensibly mean "move
    // along the strip" — and the strip is the one place in the window where that is true.
    const { container } = setup(TABS);
    const el = strip(container);
    el.scrollLeft = 0;

    fireEvent.wheel(el, { deltaY: 120 });

    expect(el.scrollLeft).toBe(120);
  });

  it('accumulates successive wheel events', () => {
    const { container } = setup(TABS);
    const el = strip(container);
    el.scrollLeft = 0;

    fireEvent.wheel(el, { deltaY: 40 });
    fireEvent.wheel(el, { deltaY: -10 });

    expect(el.scrollLeft).toBe(30);
  });

  it('prevents the default, which is what stops the page scrolling instead', () => {
    // The listener is registered `{ passive: false }` precisely so this call is allowed. Under
    // the default passive listener the browser ignores it and the page scrolls vertically while
    // the strip stays put.
    const { container } = setup(TABS);

    expect(fireEvent.wheel(strip(container), { deltaY: 120 })).toBe(false);
  });

  it('leaves a purely horizontal wheel to the browser', () => {
    // A trackpad swipe sideways already scrolls the strip natively, and adding `deltaX` to
    // `scrollLeft` on top of that doubles the movement.
    const { container } = setup(TABS);
    const el = strip(container);
    el.scrollLeft = 50;

    const notCancelled = fireEvent.wheel(el, { deltaY: 0, deltaX: 80 });

    expect(el.scrollLeft).toBe(50);
    expect(notCancelled).toBe(true);
  });
});
