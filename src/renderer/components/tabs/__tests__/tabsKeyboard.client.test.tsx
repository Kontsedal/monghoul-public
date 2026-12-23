/**
 * The strip as a W3C APG `tablist`: the semantics and the keyboard, which are one feature. Every
 * claim here fails silently in a browser (an `aria-controls` pointing at nothing looks exactly
 * like one that resolves).
 *
 * Activation is MANUAL, deliberately: arrows move focus and only Enter or Space commits it.
 * Selecting a tab is a `tab.activate` write to the sidecar, so an automatic arrow sweep across
 * twelve tabs would be twelve writes.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  useTheme: () => ({ currentTheme: { colors: { background: '#1e1e1e' } } })
}));

import { tabDomId, tabPanelDomId } from '@renderer/components/tabs/domIds';
import { type TabItem, Tabs } from '@renderer/components/tabs/index';

const TABS: TabItem[] = [
  { id: 'a', label: 'Tab A' },
  { id: 'b', label: 'Tab B' },
  { id: 'c', label: 'Tab C' }
];

function setup(tabs: TabItem[] = TABS, value: string | false = 'a') {
  const onChange = vi.fn();
  const { container } = render(<Tabs value={value} tabs={tabs} onChange={onChange} />);
  return {
    onChange,
    container,
    tab: (name: string) => screen.getByRole('tab', { name }),
    tablist: () => screen.getByRole('tablist')
  };
}

const focused = () => document.activeElement?.textContent;

describe('Tabs — tablist semantics', () => {
  it('wraps the tabs in a labelled tablist and nothing else', () => {
    const t = setup();

    // The ⋯ overflow trigger is a menu button and sits OUTSIDE: a tablist owns tabs.
    expect(within(t.tablist()).getAllByRole('tab')).toHaveLength(3);
    expect(within(t.tablist()).queryByRole('button', { name: 'All tabs' })).toBeNull();
    expect(t.tablist()).toHaveAccessibleName('Open tabs');
  });

  it('marks selection with aria-selected, not only with a class', () => {
    const t = setup(TABS, 'b');

    expect(t.tab('Tab A')).toHaveAttribute('aria-selected', 'false');
    expect(t.tab('Tab B')).toHaveAttribute('aria-selected', 'true');
  });

  it('points every tab at the panel it controls, and gives that panel a name to cite', () => {
    // Both halves of the APG pair come from `domIds.ts`, so the tab's `aria-controls` and the
    // panel's `aria-labelledby` cannot drift apart. The panel side is pinned in
    // `tabPanel.view.client.test.tsx`.
    const t = setup();

    expect(t.tab('Tab A')).toHaveAttribute('id', tabDomId('a'));
    expect(t.tab('Tab A')).toHaveAttribute('aria-controls', tabPanelDomId('a'));
  });

  it('does not announce itself as "sortable", and carries no aria-pressed', () => {
    // dnd-kit's defaults, both corrected through `useSortable`'s own `attributes` option.
    // `aria-roledescription` REPLACES the announced role, so its default would have every tab
    // read as "sortable" instead of "tab"; `aria-pressed` is emitted only while the role is still
    // dnd-kit's `button`, and `tab` does not support it.
    const t = setup();

    expect(t.tab('Tab A')).toHaveAttribute('aria-roledescription', 'Tab');
    expect(t.tab('Tab A')).not.toHaveAttribute('aria-pressed');
  });

  it('points at instructions that describe a gesture the strip really has', () => {
    /**
     * dnd-kit's `aria-describedby` names its own instructions: pick up with the space bar, move
     * with the arrows, space again to drop, escape to cancel. A false instruction is worse than
     * none, so this case pairs with `forwards Space to dnd-kit` below: the promise and the
     * mechanism have to be present together.
     */
    const t = setup();
    const describedBy = t.tab('Tab A').getAttribute('aria-describedby');

    expect(describedBy).toBeTruthy();
    expect(t.container.ownerDocument.getElementById(describedBy!)?.textContent).toMatch(
      /press the space bar/i
    );
  });
});

describe('Tabs — the roving tabIndex', () => {
  it('puts exactly one tab in the document tab order', () => {
    const t = setup(TABS, 'b');

    expect(t.tab('Tab A')).toHaveAttribute('tabindex', '-1');
    expect(t.tab('Tab B')).toHaveAttribute('tabindex', '0');
    expect(t.tab('Tab C')).toHaveAttribute('tabindex', '-1');
  });

  it('falls back to the first tab when nothing is selected', () => {
    // `value` is `false` between a close and the next activation. With the stop derived from
    // selection alone, the strip would drop out of the tab order entirely for that window.
    const t = setup(TABS, false);

    expect(t.tab('Tab A')).toHaveAttribute('tabindex', '0');
  });

  it('never parks the stop on a disabled tab', () => {
    // A disabled <button> is not focusable, so a stop there is a strip Tab cannot reach.
    const t = setup([{ id: 'a', label: 'Tab A', disabled: true }, ...TABS.slice(1)], 'a');

    expect(t.tab('Tab A')).toHaveAttribute('tabindex', '-1');
    expect(t.tab('Tab B')).toHaveAttribute('tabindex', '0');
  });

  it('follows an arrow-key walk, and returns to the selected tab when focus leaves', () => {
    const t = setup(TABS, 'a');

    t.tab('Tab A').focus();
    fireEvent.keyDown(t.tab('Tab A'), { key: 'ArrowRight' });
    expect(t.tab('Tab B')).toHaveAttribute('tabindex', '0');
    expect(t.tab('Tab A')).toHaveAttribute('tabindex', '-1');

    fireEvent.blur(t.tab('Tab B'), { relatedTarget: document.body });
    expect(t.tab('Tab A')).toHaveAttribute('tabindex', '0');
  });

  it('holds the walk when focus moves to a control inside the strip', () => {
    // The close ✕ is its own focusable button beside the tab. Resetting the stop while focus sits
    // on it would make Shift+Tab skip the `tabIndex={-1}` tab behind it and leave the strip.
    const t = setup(
      TABS.map((tab) => ({ ...tab, trailing: <button type="button">close {tab.id}</button> })),
      'a'
    );

    t.tab('Tab A').focus();
    fireEvent.keyDown(t.tab('Tab A'), { key: 'ArrowRight' });
    const closeB = screen.getByRole('button', { name: 'close b' });
    fireEvent.blur(t.tab('Tab B'), { relatedTarget: closeB });

    expect(t.tab('Tab B')).toHaveAttribute('tabindex', '0');
  });
});

describe('Tabs — arrow, Home and End', () => {
  it('moves focus without selecting — Enter and Space are what commit', () => {
    const t = setup(TABS, 'a');
    t.tab('Tab A').focus();

    fireEvent.keyDown(t.tab('Tab A'), { key: 'ArrowRight' });

    expect(focused()).toBe('Tab B');
    expect(t.onChange).not.toHaveBeenCalled();
  });

  it('wraps at both ends', () => {
    const t = setup();
    t.tab('Tab A').focus();

    fireEvent.keyDown(t.tab('Tab A'), { key: 'ArrowLeft' });
    expect(focused()).toBe('Tab C');

    fireEvent.keyDown(t.tab('Tab C'), { key: 'ArrowRight' });
    expect(focused()).toBe('Tab A');
  });

  it('jumps to the first and last tab', () => {
    const t = setup();
    t.tab('Tab B').focus();

    fireEvent.keyDown(t.tab('Tab B'), { key: 'End' });
    expect(focused()).toBe('Tab C');

    fireEvent.keyDown(t.tab('Tab C'), { key: 'Home' });
    expect(focused()).toBe('Tab A');
  });

  it('steps over a disabled tab rather than onto it', () => {
    const t = setup([
      { id: 'a', label: 'Tab A' },
      { id: 'b', label: 'Tab B', disabled: true },
      { id: 'c', label: 'Tab C' }
    ]);
    t.tab('Tab A').focus();

    fireEvent.keyDown(t.tab('Tab A'), { key: 'ArrowRight' });

    expect(focused()).toBe('Tab C');
  });

  it('leaves Enter to the button', () => {
    // Manual activation rides the native <button>: the strip must not preventDefault it, or the
    // click it generates never happens and a keyboard user can focus a tab but never open it.
    const t = setup();
    t.tab('Tab A').focus();

    expect(fireEvent.keyDown(t.tab('Tab A'), { key: 'Enter', code: 'Enter' })).toBe(true);
  });

  it('forwards Space to dnd-kit, which is what picks the tab up', () => {
    /**
     * Space is the one key the strip hands over, and `preventDefault` is how it is observable:
     * dnd-kit's activator calls it, which is also what stops the button's native Space-to-click
     * from firing under the drag. `fireEvent` returns false for a prevented event.
     *
     * Fired with `code`, not just `key`. dnd-kit reads `KeyboardEvent.code`, so an event carrying
     * only `key: ' '` is not the event a browser sends and would walk straight past the branch
     * under test.
     */
    const t = setup();
    t.tab('Tab A').focus();

    expect(fireEvent.keyDown(t.tab('Tab A'), { key: ' ', code: 'Space' })).toBe(false);
  });

  it('keeps Enter and the arrows out of dnd-kit, so activation and roving still work', () => {
    // The split is the reason `TAB_DRAG_KEYBOARD_CODES` exists: dnd-kit's default starts a drag on
    // Enter as well, which would leave a strip where no key activates a tab.
    const t = setup();
    t.tab('Tab A').focus();

    expect(fireEvent.keyDown(t.tab('Tab A'), { key: 'Enter', code: 'Enter' })).toBe(true);
    // The arrows ARE prevented, by the strip's own roving handler rather than by the sensor.
    expect(fireEvent.keyDown(t.tab('Tab A'), { key: 'ArrowRight', code: 'ArrowRight' })).toBe(
      false
    );
    expect(t.onChange).not.toHaveBeenCalled();
  });
});

describe('Tabs — Delete closes and F2 renames', () => {
  it('closes the focused tab', () => {
    const onClose = vi.fn();
    const t = setup(
      TABS.map((tab) => ({ ...tab, onClose })),
      'a'
    );
    t.tab('Tab B').focus();

    fireEvent.keyDown(t.tab('Tab B'), { key: 'Delete' });

    expect(onClose).toHaveBeenCalledWith('b');
  });

  it('moves focus to the neighbour BEFORE the close, so the strip keeps it', () => {
    // Closing first drops focus to <body>, and a keyboard user clearing a strip would have to tab
    // back into it for every tab. The neighbour is still mounted at this moment, so focusing it is
    // enough — the node survives the close and focus rides along.
    const t = setup(
      TABS.map((tab) => ({ ...tab, onClose: vi.fn() })),
      'a'
    );
    t.tab('Tab A').focus();

    fireEvent.keyDown(t.tab('Tab A'), { key: 'Delete' });

    expect(focused()).toBe('Tab B');
  });

  it('steps BACK when the last tab is the one closing', () => {
    // Not the wrap the arrows use: landing at the far end of the strip after closing its last tab
    // is disorienting in a way that stepping back one is not.
    const t = setup(
      TABS.map((tab) => ({ ...tab, onClose: vi.fn() })),
      'c'
    );
    t.tab('Tab C').focus();

    fireEvent.keyDown(t.tab('Tab C'), { key: 'Delete' });

    expect(focused()).toBe('Tab B');
  });

  it('leaves Delete alone on a tab that cannot be closed', () => {
    // No callback, no preventDefault: the key belongs to whatever else wants it.
    const t = setup();
    t.tab('Tab A').focus();

    expect(fireEvent.keyDown(t.tab('Tab A'), { key: 'Delete' })).toBe(true);
  });

  it('starts a rename on F2, the same callback the double click uses', () => {
    const onRename = vi.fn();
    const t = setup(
      TABS.map((tab) => ({ ...tab, onRename })),
      'a'
    );
    t.tab('Tab B').focus();

    fireEvent.keyDown(t.tab('Tab B'), { key: 'F2' });

    expect(onRename).toHaveBeenCalledWith('b');
  });

  it('ignores keys typed into the rename box inside the tab', () => {
    // The rename `<input>` renders inside the tab's own button, so its keydowns bubble to this
    // handler. Without the target check, Delete would close the tab a user is renaming and the
    // arrows would move focus off the caret they were moving.
    const onClose = vi.fn();
    const onRename = vi.fn();
    setup(
      [
        { id: 'a', label: <input aria-label="Tab name" defaultValue="Tab A" />, onClose, onRename },
        ...TABS.slice(1)
      ],
      'a'
    );

    const input = screen.getByRole('textbox', { name: 'Tab name' });
    fireEvent.keyDown(input, { key: 'Delete' });
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    fireEvent.keyDown(input, { key: 'F2' });

    expect(onClose).not.toHaveBeenCalled();
    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: 'Tab B' })).not.toHaveFocus();
  });
});
