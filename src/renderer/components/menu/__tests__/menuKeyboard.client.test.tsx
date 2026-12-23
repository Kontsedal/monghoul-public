/**
 * `Menu`'s keyboard navigation, sections, debloater filtering and row actions. `menu.client.test.tsx`
 * covers the plain behaviour; this file covers what it does not reach.
 *
 * Two things about the harness are load-bearing:
 *
 * - The `keydown` listener is attached inside a `setTimeout(…, 0)`, so that a context menu opened
 *   by a click does not immediately eat the same event. Every keyboard case therefore has to
 *   yield a macrotask after render, or it fires into a document with no listener on it and would
 *   pass or fail for the wrong reason.
 * - Focus is moved imperatively through `itemRefs`, not by React state alone, so the assertions
 *   read `document.activeElement` rather than a class.
 *
 * The index alignment is the subtle invariant here. `allItems`, which the arrow keys walk,
 * filters separators out, while `renderContent` hands each rendered row an index from a counter
 * that only advances on non-separators. Those two have to agree or every arrow press past a
 * separator focuses the wrong row; "steps over a separator" is the case that pins it.
 */

import { Menu, type MenuItem, type MenuSection } from '@renderer/components/menu/index';
import {
  buildContextMenuSections,
  type ContextMenuActions
} from '@renderer/features/sidebar/menu/sidebar.menu';
import type { ContextMenuTarget } from '@renderer/features/sidebar/sidebar.types';
import { __resetEscapeClaimsForTest, runEscapeClaims } from '@renderer/keybindings/escapeClaims';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ hidden: new Set<string>() }));

vi.mock('@renderer/featureVisibility/featureVisibilityContext', () => ({
  useFeatureVisibility: () => ({
    isVisible: (id: string) => !mocks.hidden.has(id),
    isLoaded: true,
    visibility: {},
    setVisible: () => {}
  })
}));

beforeEach(() => {
  mocks.hidden.clear();
});

/** The listener is registered a macrotask after open; without this, keys go nowhere. */
const listenersAttached = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

/**
 * `handleKeyDown` is a `useCallback` over `focusedIndex`, and the effect that registers it
 * lists it as a dependency — so every focus change tears the listener down and re-attaches it
 * behind the same `setTimeout(…, 0)`. Two presses in one macrotask would put the second into
 * that gap and silently do nothing, so each press yields before returning.
 */
const press = async (key: string) => {
  act(() => {
    fireEvent.keyDown(document, { key });
  });
  await listenersAttached();
};

const focusedLabel = () => document.activeElement?.textContent ?? '';

const renderMenu = async (props: {
  items?: MenuItem[];
  sections?: MenuSection[];
  onClose?: () => void;
}) => {
  const onClose = props.onClose ?? vi.fn();
  const view = render(
    <Menu items={props.items} sections={props.sections} open onClose={onClose} />
  );
  await listenersAttached();
  return { ...view, onClose };
};

describe('Menu — arrow-key navigation', () => {
  const items: MenuItem[] = [
    { id: 'a', label: 'Alpha', onClick: vi.fn() },
    { id: 'b', label: 'Bravo', onClick: vi.fn() },
    { id: 'c', label: 'Charlie', onClick: vi.fn() }
  ];

  it('ArrowDown focuses the first item, then walks down', async () => {
    await renderMenu({ items });

    await press('ArrowDown');
    expect(focusedLabel()).toContain('Alpha');

    await press('ArrowDown');
    expect(focusedLabel()).toContain('Bravo');
  });

  it('wraps from the last item back to the first', async () => {
    await renderMenu({ items });

    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown');
    expect(focusedLabel()).toContain('Charlie');

    await press('ArrowDown');
    expect(focusedLabel()).toContain('Alpha');
  });

  it('ArrowUp from the closed state wraps to the last item', async () => {
    await renderMenu({ items });

    await press('ArrowUp');

    expect(focusedLabel()).toContain('Charlie');
  });

  it('ArrowUp walks back up', async () => {
    await renderMenu({ items });
    await press('ArrowDown');
    await press('ArrowDown');

    await press('ArrowUp');

    expect(focusedLabel()).toContain('Alpha');
  });

  it('stops on a disabled item on the way down, as the WAI-ARIA menu pattern asks', async () => {
    await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'Bravo', disabled: true },
        { id: 'c', label: 'Charlie' }
      ]
    });

    await press('ArrowDown');
    await press('ArrowDown');

    expect(focusedLabel()).toContain('Bravo');
    await press('ArrowDown');
    expect(focusedLabel()).toContain('Charlie');
  });

  it('stops on a disabled item on the way up, also when wrapping', async () => {
    await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'Bravo' },
        { id: 'c', label: 'Charlie', disabled: true }
      ]
    });

    await press('ArrowUp');

    // The last row is disabled: the wrap lands on it, and it runs nothing.
    expect(focusedLabel()).toContain('Charlie');
  });

  it('steps over a separator rather than focusing a blank row', async () => {
    await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        { id: 'sep', label: '', separator: true },
        { id: 'c', label: 'Charlie' }
      ]
    });

    await press('ArrowDown');
    expect(focusedLabel()).toContain('Alpha');

    // A separator is absent from `allItems` AND does not consume a render index; if those
    // two disagreed, this would focus nothing or land back on Alpha.
    await press('ArrowDown');
    expect(focusedLabel()).toContain('Charlie');
  });

  it('Home and End jump to the ends, disabled rows included', async () => {
    await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'Bravo' },
        { id: 'c', label: 'Charlie', disabled: true }
      ]
    });

    await press('End');
    expect(focusedLabel()).toContain('Charlie');

    await press('Home');
    expect(focusedLabel()).toContain('Alpha');
  });
});

describe('Menu — activating with the keyboard', () => {
  it('Enter fires the focused item and closes', async () => {
    const onClick = vi.fn();
    const { onClose } = await renderMenu({ items: [{ id: 'a', label: 'Alpha', onClick }] });
    await press('ArrowDown');

    await press('Enter');

    expect(onClick).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('Space fires it too', async () => {
    const onClick = vi.fn();
    await renderMenu({ items: [{ id: 'a', label: 'Alpha', onClick }] });
    await press('ArrowDown');

    await press(' ');

    expect(onClick).toHaveBeenCalled();
  });

  it('does not fire a disabled item', async () => {
    const onClick = vi.fn();
    const { onClose } = await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'Bravo', disabled: true, onClick }
      ]
    });

    await press('ArrowDown');
    await press('Enter');

    expect(onClick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Menu — submenus by keyboard', () => {
  const items: MenuItem[] = [
    { id: 'a', label: 'Alpha' },
    { id: 'more', label: 'More', children: [{ id: 'sub', label: 'Sub One', onClick: vi.fn() }] }
  ];

  it('ArrowRight opens the focused item’s submenu', async () => {
    await renderMenu({ items });
    await press('ArrowDown');
    await press('ArrowDown');

    await press('ArrowRight');

    expect(screen.getByText('Sub One')).toBeInTheDocument();
  });

  it('ArrowLeft closes it again', async () => {
    await renderMenu({ items });
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowRight');

    await press('ArrowLeft');

    expect(screen.queryByText('Sub One')).not.toBeInTheDocument();
  });

  it('Enter opens the submenu instead of activating the parent, and a second Enter runs its row', async () => {
    const onSub = vi.fn();
    const withHandler: MenuItem[] = [
      { id: 'a', label: 'Alpha' },
      { id: 'more', label: 'More', children: [{ id: 'sub', label: 'Sub One', onClick: onSub }] }
    ];
    const { onClose } = await renderMenu({ items: withHandler });
    await press('ArrowDown');
    await press('ArrowDown');

    await press('Enter');
    expect(screen.getByText('Sub One')).toBeInTheDocument();
    // The parent is a container, not a command: opening it must not close the menu.
    expect(onClose).not.toHaveBeenCalled();
    expect(focusedLabel()).toBe('Sub One');

    await press('Enter');
    expect(onSub).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ArrowRight on an item with no children does nothing', async () => {
    await renderMenu({ items });
    await press('ArrowDown');

    await press('ArrowRight');

    expect(screen.queryByText('Sub One')).not.toBeInTheDocument();
  });

  it('Escape closes the submenu first, and only then the menu', async () => {
    const { onClose } = await renderMenu({ items });
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowRight');

    await press('Escape');
    expect(screen.queryByText('Sub One')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await press('Escape');
    expect(onClose).toHaveBeenCalled();
  });

  it('a submenu child fires its own onClick and closes the whole menu', async () => {
    const onClick = vi.fn();
    const { onClose } = await renderMenu({
      items: [{ id: 'more', label: 'More', children: [{ id: 'sub', label: 'Sub One', onClick }] }]
    });
    fireEvent.mouseEnter(screen.getByTestId('menu-item-more'));

    fireEvent.click(screen.getByText('Sub One'));

    expect(onClick).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('a disabled submenu child fires nothing', async () => {
    const onClick = vi.fn();
    const { onClose } = await renderMenu({
      items: [
        {
          id: 'more',
          label: 'More',
          children: [{ id: 'sub', label: 'Sub One', onClick, disabled: true }]
        }
      ]
    });
    fireEvent.mouseEnter(screen.getByTestId('menu-item-more'));

    fireEvent.click(screen.getByText('Sub One'));

    expect(onClick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Menu — sections', () => {
  const sections: MenuSection[] = [
    {
      id: 'file',
      items: [
        { id: 'new', label: 'New' },
        { id: 'open', label: 'Open' }
      ]
    },
    { id: 'edit', items: [{ id: 'copy', label: 'Copy' }] }
  ];

  it('renders each section as a labelled group', async () => {
    await renderMenu({ sections });

    const groups = screen.getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['file', 'edit']);
  });

  it('navigates across a section boundary as one list', async () => {
    await renderMenu({ sections });

    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown');

    expect(focusedLabel()).toContain('Copy');
  });
});

describe('Menu — the debloater filter', () => {
  it('drops an item whose feature is hidden', async () => {
    mocks.hidden.add('feature.copy');
    await renderMenu({
      items: [
        { id: 'new', label: 'New' },
        { id: 'copy', label: 'Copy', featureId: 'feature.copy' }
      ]
    });

    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.queryByText('Copy')).not.toBeInTheDocument();
  });

  it('skips a hidden item during keyboard navigation too', async () => {
    mocks.hidden.add('feature.bravo');
    await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        { id: 'b', label: 'Bravo', featureId: 'feature.bravo' },
        { id: 'c', label: 'Charlie' }
      ]
    });

    await press('ArrowDown');
    await press('ArrowDown');

    expect(focusedLabel()).toContain('Charlie');
  });

  it('drops a section left with nothing but separators', async () => {
    mocks.hidden.add('feature.copy');
    await renderMenu({
      sections: [
        { id: 'file', items: [{ id: 'new', label: 'New' }] },
        {
          id: 'edit',
          items: [
            { id: 'copy', label: 'Copy', featureId: 'feature.copy' },
            { id: 'sep', label: '', separator: true }
          ]
        }
      ]
    });

    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['file']);
  });

  it('renders nothing at all rather than an empty floating box', async () => {
    mocks.hidden.add('feature.only');
    render(
      <Menu
        items={[{ id: 'only', label: 'Only', featureId: 'feature.only' }]}
        open
        onClose={vi.fn()}
      />
    );

    expect(screen.queryByTestId('context-menu')).not.toBeInTheDocument();
  });
});

describe('Menu — a row’s trailing action', () => {
  const action = { icon: <span>x</span>, onClick: vi.fn(), label: 'Remove' };

  it('fires the action and closes, without firing the row itself', async () => {
    const onClick = vi.fn();
    const actionClick = vi.fn();
    const { onClose } = await renderMenu({
      items: [{ id: 'a', label: 'Alpha', onClick, action: { ...action, onClick: actionClick } }]
    });

    fireEvent.click(screen.getByLabelText('Remove'));

    expect(actionClick).toHaveBeenCalled();
    // The action sits inside the row; without stopPropagation this would also run the row.
    expect(onClick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe('Menu — closing', () => {
  it('closes on a click outside', async () => {
    const { onClose } = await renderMenu({ items: [{ id: 'a', label: 'Alpha' }] });

    fireEvent.mouseDown(document.body);

    expect(onClose).toHaveBeenCalled();
  });

  it('does not close on a click inside', async () => {
    const { onClose } = await renderMenu({ items: [{ id: 'a', label: 'Alpha' }] });

    fireEvent.mouseDown(screen.getByTestId('context-menu'));

    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores keys entirely once closed', async () => {
    const onClose = vi.fn();
    render(<Menu items={[{ id: 'a', label: 'Alpha' }]} open={false} onClose={onClose} />);
    await listenersAttached();

    await press('Escape');

    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Menu — inside a submenu by keyboard', () => {
  const run = vi.fn();
  const items: MenuItem[] = [
    { id: 'a', label: 'Alpha' },
    {
      id: 'snippets',
      label: 'Snippets',
      children: [
        { id: 's1', label: 'First snippet', onClick: run },
        { id: 's2', label: 'Off snippet', disabled: true, onClick: run },
        { id: 's3', label: 'Third snippet', onClick: run }
      ]
    }
  ];

  it('ArrowRight moves the focus to the first row; the arrows move inside; Enter runs the row', async () => {
    run.mockClear();
    const { onClose } = await renderMenu({ items });
    await press('ArrowDown');
    await press('ArrowDown');

    await press('ArrowRight');
    expect(focusedLabel()).toBe('First snippet');
    // The disabled row takes the focus too, and runs nothing.
    await press('ArrowDown');
    expect(focusedLabel()).toBe('Off snippet');
    await press('Enter');
    expect(run).not.toHaveBeenCalled();
    await press('ArrowDown');
    expect(focusedLabel()).toBe('Third snippet');
    await press('ArrowDown');
    expect(focusedLabel()).toBe('First snippet');
    await press('End');
    expect(focusedLabel()).toBe('Third snippet');

    await press('Enter');
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ArrowLeft and Escape close the submenu and give the focus back to its parent', async () => {
    const { onClose } = await renderMenu({ items });
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowRight');

    await press('ArrowLeft');
    expect(screen.queryByText('First snippet')).not.toBeInTheDocument();
    expect(focusedLabel()).toBe('Snippets');

    await press('ArrowRight');
    await press('Escape');
    expect(screen.queryByText('First snippet')).not.toBeInTheDocument();
    expect(focusedLabel()).toBe('Snippets');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Menu — a disabled row that says why', () => {
  it('stays reachable by the arrows, says why to a pointer and a screen reader, and does not run', async () => {
    const onClick = vi.fn();
    const { onClose } = await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        {
          id: 'edit',
          label: 'Edit Value',
          disabled: true,
          disabledReason: 'Run the query again to edit',
          onClick
        },
        { id: 'b', label: 'Bravo', disabled: true }
      ]
    });

    await press('ArrowDown');
    await press('ArrowDown');
    expect(focusedLabel()).toContain('Edit Value');
    const row = screen.getByRole('menuitem', { name: 'Edit Value' });
    // The reason shows under the label, so no title repeats it.
    expect(row).not.toHaveAttribute('title');
    expect(row).toHaveTextContent('Run the query again to edit');
    expect(row).toHaveAccessibleDescription('Run the query again to edit');
    expect(row).toHaveAttribute('aria-disabled', 'true');
    const described = document.getElementById(row.getAttribute('aria-describedby') ?? '');
    expect(described).toHaveTextContent('Run the query again to edit');

    await press('Enter');
    expect(onClick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // The disabled row with no reason takes the focus too.
    await press('ArrowDown');
    expect(focusedLabel()).toBe('Bravo');
  });
});

describe('Menu — a disabled row shows its reason under its label, once', () => {
  it('shows the reason to everyone, and a reason it showed is not shown again', async () => {
    await renderMenu({
      sections: [
        {
          id: 'edit',
          items: [
            {
              id: 'edit',
              label: 'Edit Value',
              disabled: true,
              disabledReason: 'A key column is read only.'
            }
          ]
        },
        {
          id: 'null',
          items: [
            {
              id: 'null',
              label: 'Set NULL',
              disabled: true,
              disabledReason: 'A key column is read only.'
            },
            { id: 'other', label: 'Other', disabled: true, disabledReason: 'Another reason.' }
          ]
        }
      ]
    });
    expect(screen.getByTestId('menu-reason-edit')).toHaveTextContent('A key column is read only.');
    expect(screen.queryByTestId('menu-reason-null')).toBeNull();
    expect(screen.getByTestId('menu-reason-other')).toHaveTextContent('Another reason.');
    // The second row still says why to a screen reader.
    expect(screen.getByRole('menuitem', { name: 'Set NULL' })).toHaveAccessibleDescription(
      'A key column is read only.'
    );
    // Each off row's description names a real element, not only the title.
    for (const name of ['Edit Value', 'Set NULL', 'Other']) {
      const id = screen.getByRole('menuitem', { name }).getAttribute('aria-describedby') ?? '';
      expect(document.getElementById(id)?.textContent, name).toBeTruthy();
    }
  });
});

describe('Menu — a row with its own hint below shows its reason each time', () => {
  it("two of Explain's options that need the same version both say so", async () => {
    const reason = 'Needs PostgreSQL 17. This server runs 15.';
    await renderMenu({
      items: [
        {
          id: 'serialize',
          label: 'Serialization',
          hint: 'a',
          hintBelow: true,
          disabled: true,
          disabledReason: reason
        },
        {
          id: 'memory',
          label: 'Planner memory',
          hint: 'b',
          hintBelow: true,
          disabled: true,
          disabledReason: reason
        }
      ]
    });
    expect(screen.getByTestId('menu-reason-serialize')).toHaveTextContent(reason);
    expect(screen.getByTestId('menu-reason-memory')).toHaveTextContent(reason);
  });
});

describe('Menu — the debloater filters submenu rows', () => {
  it('drops a hidden child, and a submenu with no child left', async () => {
    mocks.hidden.add('feature.hidden');
    await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        {
          id: 'mixed',
          label: 'Mixed',
          children: [
            { id: 'shown', label: 'Shown child' },
            { id: 'gone', label: 'Hidden child', featureId: 'feature.hidden' }
          ]
        },
        {
          id: 'empty',
          label: 'All hidden',
          children: [{ id: 'gone2', label: 'Hidden two', featureId: 'feature.hidden' }]
        }
      ]
    });

    expect(screen.queryByText('All hidden')).not.toBeInTheDocument();
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowRight');
    expect(screen.getByText('Shown child')).toBeInTheDocument();
    expect(screen.queryByText('Hidden child')).not.toBeInTheDocument();
  });
});

describe('Menu — a disabled submenu row that says why', () => {
  it('the arrows stop on it, and Enter on it runs nothing', async () => {
    const onOff = vi.fn();
    const onFind = vi.fn();
    const { onClose } = await renderMenu({
      items: [
        {
          id: 'snippets',
          label: 'Snippets',
          children: [
            { id: 'find', label: 'Find', onClick: onFind },
            {
              id: 'off',
              label: 'Insert Many',
              disabled: true,
              disabledReason: 'The collection is read-only',
              onClick: onOff
            }
          ]
        }
      ]
    });
    await press('ArrowDown');
    await press('ArrowRight');
    await press('ArrowDown');
    expect(focusedLabel()).toContain('Insert Many');
    expect(screen.getByRole('menuitem', { name: 'Insert Many' })).toHaveAccessibleDescription(
      'The collection is read-only'
    );

    await press('Enter');

    expect(onOff).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Menu', () => {
  const sub = (id: string, onClick = vi.fn()): MenuItem => ({ id, label: `Row ${id}`, onClick });

  it("Escape through the app's Escape claim closes the submenu and focuses its parent", async () => {
    __resetEscapeClaimsForTest();
    await renderMenu({
      items: [{ id: 'more', label: 'More', children: [sub('a'), sub('b')] }]
    });
    await press('ArrowDown');
    await press('ArrowRight');
    expect(focusedLabel()).toBe('Row a');

    act(() => {
      runEscapeClaims(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await listenersAttached();

    expect(screen.queryByText('Row a')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'More' }));
  });

  it('keeps the focus on the same row when a row before it goes, and closes when none is left', async () => {
    const runB = vi.fn();
    const runC = vi.fn();
    const items = (children: MenuItem[]): MenuItem[] => [{ id: 'more', label: 'More', children }];
    const onClose = vi.fn();
    const view = await renderMenu({
      items: items([sub('a'), sub('b', runB), sub('c', runC)]),
      onClose
    });
    await press('ArrowDown');
    await press('ArrowRight');
    await press('ArrowDown');
    expect(focusedLabel()).toBe('Row b');

    view.rerender(<Menu items={items([sub('b', runB), sub('c', runC)])} open onClose={onClose} />);
    await listenersAttached();
    await press('Enter');
    expect(runB).toHaveBeenCalledTimes(1);
    expect(runC).not.toHaveBeenCalled();
  });

  it('a submenu that loses every row closes and gives the focus back', async () => {
    const onClose = vi.fn();
    const view = await renderMenu({
      items: [
        { id: 'a', label: 'Alpha' },
        { id: 'more', label: 'More', children: [sub('x')] }
      ],
      onClose
    });
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowRight');
    expect(focusedLabel()).toBe('Row x');

    view.rerender(
      <Menu
        items={[
          { id: 'a', label: 'Alpha' },
          { id: 'more', label: 'More', children: [] }
        ]}
        open
        onClose={onClose}
      />
    );
    await listenersAttached();

    expect(screen.queryByText('Row x')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'More' }));
  });

  it('a hover on another submenu starts with no submenu row focused, so the arrows move the menu', async () => {
    await renderMenu({
      items: [
        { id: 'one', label: 'One', children: [sub('a')] },
        { id: 'two', label: 'Two', children: [sub('b')] }
      ]
    });
    await press('ArrowDown');
    await press('ArrowRight');
    expect(focusedLabel()).toBe('Row a');

    act(() => {
      fireEvent.mouseEnter(screen.getByTestId('menu-item-two'));
    });
    await listenersAttached();
    expect(screen.getByText('Row b')).toBeInTheDocument();
    await press('ArrowDown');

    expect(focusedLabel()).toContain('Two');
  });

  it('a disabled parent opens no submenu on a hover', async () => {
    await renderMenu({
      items: [{ id: 'more', label: 'More', disabled: true, children: [sub('a')] }]
    });

    act(() => {
      fireEvent.mouseEnter(screen.getByTestId('menu-item-more'));
    });

    expect(screen.queryByText('Row a')).not.toBeInTheDocument();
  });

  it('Tab closes the menu and lets the focus move on', async () => {
    const { onClose } = await renderMenu({ items: [sub('a'), sub('b')] });
    await press('ArrowDown');

    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => {
      document.dispatchEvent(tab);
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(tab.defaultPrevented).toBe(false);
  });

  it('keeps a submenu on the screen when neither side fits', async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 260 });
    try {
      await renderMenu({ items: [{ id: 'more', label: 'More', children: [sub('a')] }] });
      await press('ArrowDown');
      await press('ArrowRight');

      const submenu = screen.getAllByRole('menu').at(-1)!;
      expect(Number.parseFloat(submenu.style.left)).toBeGreaterThanOrEqual(8);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    }
  });

  it("a disabled submenu row's reason is its described-by text", async () => {
    await renderMenu({
      items: [
        {
          id: 'more',
          label: 'More',
          children: [{ id: 'off', label: 'Off', disabled: true, disabledReason: 'Not on a view' }]
        }
      ]
    });
    await press('ArrowDown');
    await press('ArrowRight');

    const row = screen.getByRole('menuitem', { name: 'Off' });
    const described = document.getElementById(row.getAttribute('aria-describedby') ?? '');
    expect(described).toHaveTextContent('Not on a view');
  });
});

/**
 * The highlight over a real MongoDB menu runs nothing. The sidebar's menus are built with handlers
 * that record each call, drawn by the real `Menu`, and walked by the arrows over every row, into
 * each submenu and out, and by a hover over every row. No handler runs and the menu stays open: a
 * handler is the only way a row reaches the server.
 */
describe('Menu — the highlight over a MongoDB menu runs no action', () => {
  const base = { connectionId: 'c1', dbName: 'shop', collectionName: 'orders' };
  const TARGETS: ContextMenuTarget[] = [
    { type: 'connection', connectionId: 'c1', connectionName: 'Local' },
    { type: 'database', connectionId: 'c1', dbName: 'shop' },
    { type: 'collection', ...base },
    { type: 'indexes', ...base },
    { type: 'index', ...base, indexName: 'name_1' },
    { type: 'favorite', favoriteId: 'f1', favoriteType: 'query', name: 'Orders' }
  ];

  it.each(TARGETS.map((target) => [target.type, target] as const))(
    'walks every row of the %s menu by the arrows and the pointer with no action',
    async (_type, target) => {
      const ran: string[] = [];
      const actions = new Proxy({} as ContextMenuActions, {
        get:
          (_actions, name) =>
          (..._args: unknown[]) => {
            ran.push(String(name));
          }
      });
      const sections = toMenuSections(
        buildContextMenuSections(
          target,
          {
            isOnline: true,
            isPinned: false,
            snippets: [{ id: 'find', name: 'Find', code: 'db.orders.find()' }]
          },
          actions
        )
      );
      const rows = sections.flatMap((section) => section.items).filter((item) => !item.separator);
      expect(rows.length).toBeGreaterThan(1);
      const { onClose } = await renderMenu({ sections });

      let visited = 0;
      for (const row of rows) {
        await press('ArrowDown');
        expect(focusedLabel()).toContain(typeof row.label === 'string' ? row.label : '');
        visited += 1;
        const children = (row.children ?? []).filter((child) => !child.separator);
        if (children.length > 0 && !row.disabled) {
          await press('ArrowRight');
          for (let i = 1; i < children.length; i += 1) await press('ArrowDown');
          visited += children.length;
          await press('ArrowLeft');
        }
      }
      // The pointer moves over each row: the row's button and the box around it.
      for (const item of screen.getAllByRole('menuitem')) {
        for (const element of [item, item.parentElement]) {
          if (!element) continue;
          fireEvent.mouseEnter(element);
          fireEvent.mouseOver(element);
          fireEvent.mouseMove(element);
        }
      }
      await listenersAttached();

      expect(visited).toBeGreaterThanOrEqual(rows.length);
      expect(ran).toEqual([]);
      expect(onClose).not.toHaveBeenCalled();
    }
  );
});
