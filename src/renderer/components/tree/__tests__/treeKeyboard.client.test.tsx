/**
 * `Tree`'s keyboard navigation and its controlled/uncontrolled expansion contract, which
 * `tree.client.test.tsx` does not reach.
 *
 * Navigation walks `flattenVisibleNodes`, the *visible* order: a collapsed parent's children are
 * not in the list, so collapsing changes what ArrowDown does next. That coupling is what these
 * cases pin, so several of them collapse or expand a node mid-sequence.
 *
 * The handler lives on the container, not on the document, so keys are fired at the `tree`
 * element. `scrollIntoViewIfNeeded` runs inside a `requestAnimationFrame` and calls
 * `scrollIntoView`, which happy-dom does not implement, so it is stubbed below.
 *
 * The cursor is a Tailwind ring class on the row, and asserting that class would pin the styling
 * mechanism. So `expectFocused` presses Enter and checks which id `onClick` was handed. The
 * container's `aria-activedescendant` names the same row, and one case asserts it directly,
 * because `base.css` keys the suppression of the container's own focus ring on it.
 */
import { Tree, type TreeNode } from '@renderer/components/tree/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

beforeAll(() => {
  // happy-dom has no layout, so Element.prototype.scrollIntoView is absent.
  Element.prototype.scrollIntoView = vi.fn();
});

/**
 * alpha
 * ├── beta
 * └── gamma
 * delta
 */
const nodes: TreeNode[] = [
  {
    id: 'alpha',
    label: 'Alpha',
    children: [
      { id: 'beta', label: 'Beta' },
      { id: 'gamma', label: 'Gamma' }
    ]
  },
  { id: 'delta', label: 'Delta' }
];

const tree = () => screen.getByRole('tree');
const press = (key: string) => fireEvent.keyDown(tree(), { key });

/**
 * Arrive at the tree the way a keyboard user does, which is the only arrival that seeds a cursor.
 *
 * The Tab keydown is fired at `document.body` because that is where it really lands: the key is
 * pressed while the PREVIOUS element still holds focus, and the tree reads it from a document
 * capture listener. A bare `fireEvent.focus(tree())` is one of the pointerless arrivals instead
 * (the window re-activating, a menu closing, a modal restoring focus), and those seed nothing.
 */
const tabInto = () => {
  fireEvent.keyDown(document.body, { key: 'Tab' });
  fireEvent.focus(tree());
};

/**
 * Renders with an `onClick` spy so the cursor position is observable through Enter.
 * `expectFocused(null)` asserts that nothing is focused — Enter then fires nothing.
 */
const renderTree = (props: Partial<React.ComponentProps<typeof Tree>> = {}) => {
  const onClick = vi.fn();
  const view = render(<Tree nodes={nodes} onClick={onClick} {...props} />);

  const expectFocused = (id: string | null) => {
    onClick.mockClear();
    press('Enter');
    if (id === null) {
      expect(onClick).not.toHaveBeenCalled();
      return;
    }
    expect(onClick).toHaveBeenCalledWith(expect.anything(), id);
  };

  return { ...view, onClick, expectFocused };
};

describe('Tree — keyboard navigation', () => {
  it('ArrowDown starts at the first visible row', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: [] });

    press('ArrowDown');

    expectFocused('alpha');
  });

  it('walks past a collapsed parent’s hidden children', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: [] });

    press('ArrowDown');
    press('ArrowDown');

    // Beta and Gamma are collapsed, so they are not in the visible order at all.
    expectFocused('delta');
  });

  it('walks into an expanded parent’s children', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: ['alpha'] });

    press('ArrowDown');
    press('ArrowDown');

    expectFocused('beta');
  });

  it('wraps from the last row to the first', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: [] });

    press('ArrowDown');
    press('ArrowDown');
    press('ArrowDown');

    expectFocused('alpha');
  });

  it('ArrowUp from nothing focused wraps to the last row', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: [] });

    press('ArrowUp');

    expectFocused('delta');
  });

  it('ArrowUp walks back up', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: [] });
    press('ArrowDown');
    press('ArrowDown');

    press('ArrowUp');

    expectFocused('alpha');
  });

  it('Home and End jump to the ends of the visible order', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: ['alpha'] });

    press('End');
    expectFocused('delta');

    press('Home');
    expectFocused('alpha');
  });

  it('does nothing at all on an empty tree', () => {
    const { expectFocused } = renderTree({ nodes: [] });

    press('ArrowDown');

    expectFocused(null);
  });
});

describe('Tree — expanding with the keyboard', () => {
  it('ArrowRight expands the focused parent', () => {
    render(<Tree nodes={nodes} defaultExpandedIds={[]} />);
    press('ArrowDown');

    press('ArrowRight');

    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('the newly revealed children join the walk order immediately', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: [] });
    press('ArrowDown');
    press('ArrowRight');

    press('ArrowDown');

    expectFocused('beta');
  });

  it('ArrowLeft collapses the focused parent', () => {
    render(<Tree nodes={nodes} defaultExpandedIds={['alpha']} />);
    press('ArrowDown');

    press('ArrowLeft');

    expect(screen.queryByText('Beta')).not.toBeInTheDocument();
  });

  it('ArrowRight on an already-expanded node leaves it expanded', () => {
    render(<Tree nodes={nodes} defaultExpandedIds={['alpha']} />);
    press('ArrowDown');

    press('ArrowRight');

    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('ArrowLeft on a leaf does nothing', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: [] });
    press('End');

    press('ArrowLeft');

    expectFocused('delta');
  });

  it('expands a lazily-loaded node declared expandable with no children yet', () => {
    const onExpandedChange = vi.fn();
    render(
      <Tree
        nodes={[{ id: 'lazy', label: 'Lazy', expandable: true }]}
        defaultExpandedIds={[]}
        onExpandedChange={onExpandedChange}
      />
    );
    press('ArrowDown');

    press('ArrowRight');

    expect(onExpandedChange).toHaveBeenCalledWith(['lazy']);
  });
});

describe('Tree — Enter', () => {
  it('activates the focused row', () => {
    const onClick = vi.fn();
    render(<Tree nodes={nodes} defaultExpandedIds={[]} onClick={onClick} />);
    press('ArrowDown');

    press('Enter');

    expect(onClick).toHaveBeenCalledWith(expect.anything(), 'alpha');
  });

  it('does nothing when no row is focused', () => {
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} />);

    press('Enter');

    expect(onClick).not.toHaveBeenCalled();
  });

  it('prefers onActivate over onClick, which is the whole reason it exists', () => {
    // The seam documented on `TreeProps.onActivate`: in the connection tree a single click on a
    // collection only focuses it, so routing Enter through `onClick` would leave the key doing
    // nothing on the row type with the most children to reveal. A consumer that supplies both gets
    // the keyboard answer, not the pointer one.
    const onActivate = vi.fn();
    const onClick = vi.fn();
    render(
      <Tree nodes={nodes} defaultExpandedIds={[]} onActivate={onActivate} onClick={onClick} />
    );
    press('ArrowDown');

    press('Enter');

    expect(onActivate).toHaveBeenCalledWith('alpha');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('reaches a nested row, not only the roots', () => {
    // Enter resolves the focused id through `findNode`, which recurses into children. A
    // root-only lookup would leave every child unactivatable from the keyboard.
    const onActivate = vi.fn();
    render(<Tree nodes={nodes} expandedIds={['alpha']} onActivate={onActivate} />);
    press('ArrowDown');
    press('ArrowDown');

    press('Enter');

    expect(onActivate).toHaveBeenCalledWith('beta');
  });
});

describe('Tree — controlled vs uncontrolled expansion', () => {
  it('uncontrolled: toggling updates the tree itself and reports the change', () => {
    const onExpandedChange = vi.fn();
    render(<Tree nodes={nodes} defaultExpandedIds={[]} onExpandedChange={onExpandedChange} />);

    fireEvent.click(screen.getByTestId('tree-toggle-alpha'));

    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(onExpandedChange).toHaveBeenCalledWith(['alpha']);
  });

  it('controlled: the tree reports the change but does not move on its own', () => {
    const onExpandedChange = vi.fn();
    render(<Tree nodes={nodes} expandedIds={[]} onExpandedChange={onExpandedChange} />);

    fireEvent.click(screen.getByTestId('tree-toggle-alpha'));

    expect(onExpandedChange).toHaveBeenCalledWith(['alpha']);
    // The parent owns the state; until it passes a new `expandedIds`, nothing opens.
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();
  });

  it('controlled: collapsing reports the id removed', () => {
    const onExpandedChange = vi.fn();
    render(<Tree nodes={nodes} expandedIds={['alpha']} onExpandedChange={onExpandedChange} />);

    fireEvent.click(screen.getByTestId('tree-toggle-alpha'));

    expect(onExpandedChange).toHaveBeenCalledWith([]);
  });

  it('a controlled tree re-renders against a new expandedIds', () => {
    const { rerender } = render(<Tree nodes={nodes} expandedIds={[]} />);
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();

    rerender(<Tree nodes={nodes} expandedIds={['alpha']} />);

    expect(screen.getByText('Beta')).toBeInTheDocument();
  });
});

/**
 * Reaching the tree at all, which the cases above assume. They fire keys straight at the
 * container, so they pass whether or not a keyboard user can get there. Sortable wrappers must
 * not claim `tabIndex={0}`, and the container must seed a cursor on focus, or ArrowRight (the
 * natural expand key) does nothing.
 */
describe('Tree — keyboard entry', () => {
  it('seeds the cursor on the first row when tabbed into', () => {
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);

    tabInto();
    press('Enter');

    expect(onClick).toHaveBeenCalledWith(expect.anything(), 'alpha');
  });

  it('prefers the active row over the first one', () => {
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} activeItemId="delta" defaultExpandedIds={[]} />);

    tabInto();
    press('Enter');

    expect(onClick).toHaveBeenCalledWith(expect.anything(), 'delta');
  });

  it('does not seed a cursor when the focus came from a click', () => {
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);

    // A row is not focusable, so clicking one focuses the container. Painting a keyboard cursor
    // on the top row in response to a click further down would be nonsense.
    //
    // The Tab press first is what makes this case prove something. The seed flag reads the LAST
    // input, so without an arm the click case passes on a flag that was never set.
    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.pointerDown(tree());
    fireEvent.focus(tree());
    press('Enter');

    expect(onClick).not.toHaveBeenCalled();
  });

  it('does not seed a cursor when the click landed on a row inside a sortable root', async () => {
    // The sidebar's real shape: every root row is a dnd-kit sortable whose wrapper contains the
    // whole subtree. `pointerdown` on a nested row has to survive that wrapper to reach the
    // container, or the container reads the click as a Tab and scrolls the active row into view
    // — under the pointer, mid-click.
    const onClick = vi.fn();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(
      <Tree
        nodes={nodes}
        onClick={onClick}
        activeItemId="delta"
        expandedIds={['alpha']}
        sortableIds={['alpha', 'delta']}
        onRootDragEnd={() => {}}
      />
    );

    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.pointerDown(screen.getByText('Beta'));
    fireEvent.focus(tree());
    await new Promise((resolve) => requestAnimationFrame(resolve));

    expect(scrollIntoView).not.toHaveBeenCalled();
    press('Enter');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('a pointerdown does not disarm the Tab that comes after it', () => {
    // The flag reads the last input, so a click followed by a Tab is a Tab. A flag that stayed
    // armed after a pointerdown that moved no focus would eat the next real Tab.
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);

    fireEvent.pointerDown(tree());
    fireEvent.blur(tree());
    tabInto();
    press('Enter');

    expect(onClick).toHaveBeenCalledWith(expect.anything(), 'alpha');
  });

  it('ArrowRight expands the seeded row, which is the reported failure', () => {
    const onExpandedChange = vi.fn();
    render(<Tree nodes={nodes} expandedIds={[]} onExpandedChange={onExpandedChange} />);

    tabInto();
    press('ArrowRight');

    expect(onExpandedChange).toHaveBeenCalledWith(['alpha']);
  });

  it('keeps the cursor where it was when the tree is focused again', () => {
    // Tab out and back in, and the cursor must not jump home. The guard is what makes the
    // seeding a one-time thing rather than something that fights the arrow keys.
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);

    tabInto();
    press('ArrowDown');
    tabInto();
    press('Enter');

    expect(onClick).toHaveBeenCalledWith(expect.anything(), 'delta');
  });

  it('ignores a focus that bubbled up from a control inside a row', () => {
    // The chevron is a real button, so clicking it fires a focus event that bubbles to the
    // container. Seeding on that would put the cursor on the FIRST row every time a user
    // clicked any chevron in the tree.
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);

    fireEvent.focus(screen.getByTestId('tree-toggle-alpha'));
    press('Enter');

    expect(onClick).not.toHaveBeenCalled();
  });

  /**
   * The three ways focus arrives with no pointerdown and no Tab. None may seed a cursor or call
   * `scrollIntoViewIfNeeded`, or the list jumps to the active tab's collection while the user is
   * doing something else.
   */
  describe('a focus that is neither a click nor a Tab', () => {
    it('seeds nothing when the window is re-activated', () => {
      // The window regaining focus re-fires `focus` on the last-focused element, with no key and
      // no pointer in front of it.
      const onClick = vi.fn();
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      render(<Tree nodes={nodes} onClick={onClick} activeItemId="delta" defaultExpandedIds={[]} />);

      fireEvent.focus(tree());
      press('Enter');

      expect(onClick).not.toHaveBeenCalled();
      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it('seeds nothing when a modal hands focus back on Escape', () => {
      // Escape is a keydown, and any key that is not Tab disarms. Without that, closing a dialog
      // scrolled the sidebar.
      const onClick = vi.fn();
      render(<Tree nodes={nodes} onClick={onClick} activeItemId="delta" defaultExpandedIds={[]} />);

      fireEvent.keyDown(document.body, { key: 'Escape' });
      fireEvent.focus(tree());
      press('Enter');

      expect(onClick).not.toHaveBeenCalled();
    });

    it('seeds nothing on a second arrival after the first Tab was consumed', () => {
      // A Tab arms once. Leaving the tree and coming back some other way must not re-use it.
      const onClick = vi.fn();
      render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);

      tabInto();
      fireEvent.blur(tree());
      fireEvent.focus(tree());
      press('Enter');

      expect(onClick).not.toHaveBeenCalled();
    });
  });

  it('seeds nothing when there are no rows to seed', () => {
    const onClick = vi.fn();
    render(<Tree nodes={[]} onClick={onClick} />);

    tabInto();
    press('Enter');

    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps the cursor when focus moves to a chevron inside the tree', () => {
    // The chevron is a real `<button>`, so clicking one moves focus off the container and fires a
    // bubbling focusout. That must not wipe the cursor while focus is still INSIDE the tree, or the
    // next ArrowDown restarts from row one instead of resuming.
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);
    tabInto();
    press('ArrowDown'); // move off the seeded row, so a reset would be visible

    fireEvent.blur(tree(), { relatedTarget: screen.getByTestId('tree-toggle-alpha') });
    press('Enter');

    expect(onClick).toHaveBeenCalledWith(expect.anything(), 'delta');
  });

  it('clears the cursor when focus moves out of the tree', () => {
    const onClick = vi.fn();
    render(
      <>
        <Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />
        <button type="button" data-testid="outside">
          elsewhere
        </button>
      </>
    );
    tabInto();

    fireEvent.blur(tree(), { relatedTarget: screen.getByTestId('outside') });
    press('Enter');

    expect(onClick).not.toHaveBeenCalled();
  });

  it('clears the cursor when focus goes nowhere at all', () => {
    // `relatedTarget` is null for a click on the page background or the window losing focus.
    // `contains(null)` is false, so that still counts as leaving.
    const onClick = vi.fn();
    render(<Tree nodes={nodes} onClick={onClick} defaultExpandedIds={[]} />);
    tabInto();

    fireEvent.blur(tree());
    press('Enter');

    expect(onClick).not.toHaveBeenCalled();
  });

  it('names the cursor row in aria-activedescendant, which is what hides the container ring', () => {
    // Not a duplicate of the seeding cases: they read the cursor through Enter, and this reads the
    // attribute `base.css` keys on. Without it the browser paints a 1.5px rectangle around the
    // whole tree — around every connection at once in the sidebar — on top of the row's own ring.
    render(<Tree nodes={nodes} activeItemId="delta" defaultExpandedIds={[]} />);

    expect(tree()).not.toHaveAttribute('aria-activedescendant');

    tabInto();

    expect(tree().getAttribute('aria-activedescendant')).toContain('delta');
  });

  it('leaves the container as the tree\u2019s only tab stop', () => {
    // dnd-kit hands every sortable a `role="button"` `tabIndex={0}` wrapper by default; one per
    // root row is one per connection in the sidebar.
    const { container } = render(
      <Tree
        nodes={nodes}
        expandedIds={[]}
        sortableIds={['alpha', 'delta']}
        onRootDragEnd={() => {}}
      />
    );

    const tabStops = [...container.querySelectorAll('[tabindex]')].filter(
      (el) => el.getAttribute('tabindex') === '0'
    );

    expect(tabStops).toHaveLength(1);
    expect(tabStops[0]).toHaveAttribute('role', 'tree');
  });
});

/**
 * Space is the row's PRIMARY action. Enter is spoken for (this tree uses it to expand/collapse),
 * so without Space, opening a collection would be double-click only.
 *
 * It routes through `onDoubleClick` rather than a verb of its own: tab reuse, the default
 * snippet and write protection all live behind that one handler, and a separate keyboard path
 * would be a second place to keep them right.
 */
describe('Tree — Space performs the row’s primary action', () => {
  it('fires onDoubleClick for the focused row, with the same id a double click would send', () => {
    const onDoubleClick = vi.fn();
    render(<Tree nodes={nodes} expandedIds={['alpha']} onDoubleClick={onDoubleClick} />);

    tabInto();
    press('ArrowDown');
    press(' ');

    expect(onDoubleClick).toHaveBeenCalledTimes(1);
    expect(onDoubleClick).toHaveBeenCalledWith(expect.anything(), 'beta');
  });

  it('does not expand or collapse — that is still Enter’s job', () => {
    const onExpandedChange = vi.fn();
    const onDoubleClick = vi.fn();
    render(
      <Tree
        nodes={nodes}
        expandedIds={[]}
        onExpandedChange={onExpandedChange}
        onActivate={() => onExpandedChange(['alpha'])}
        onDoubleClick={onDoubleClick}
      />
    );

    tabInto();
    press(' ');

    expect(onDoubleClick).toHaveBeenCalledWith(expect.anything(), 'alpha');
    expect(onExpandedChange).not.toHaveBeenCalled();
  });

  it('prevents the default, so a bare Space cannot page-scroll the container', () => {
    render(<Tree nodes={nodes} expandedIds={[]} onDoubleClick={vi.fn()} />);
    tabInto();

    // `fireEvent` returns false when a handler called preventDefault.
    expect(fireEvent.keyDown(tree(), { key: ' ' })).toBe(false);
  });

  it('ignores a modified Space, which belongs to whatever else claims it', () => {
    const onDoubleClick = vi.fn();
    render(<Tree nodes={nodes} expandedIds={[]} onDoubleClick={onDoubleClick} />);

    tabInto();
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'] as const) {
      fireEvent.keyDown(tree(), { key: ' ', [modifier]: true });
    }

    expect(onDoubleClick).not.toHaveBeenCalled();
  });

  it('does nothing when no consumer claims the primary action', () => {
    const onClick = vi.fn();
    const onActivate = vi.fn();
    render(<Tree nodes={nodes} expandedIds={[]} onClick={onClick} onActivate={onActivate} />);

    tabInto();
    press(' ');

    // Space must not fall back to click or activate: a tree whose rows have no primary action
    // should not silently borrow another verb for the key.
    expect(onClick).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });
});

/**
 * Right and Left between levels, F5, and the keyboard's right click.
 *
 * Right and Left follow the ARIA tree pattern. F5 and Shift+F10 are the connection tree's
 * keyboard routes to Refresh and to the row's menu.
 */
describe('Tree — moving between levels', () => {
  it('ArrowRight on an open row moves to its first child', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: ['alpha'] });
    press('ArrowDown');

    press('ArrowRight');

    expectFocused('beta');
  });

  it('ArrowLeft on a child moves to its parent', () => {
    const { expectFocused } = renderTree({ defaultExpandedIds: ['alpha'] });
    press('ArrowDown');
    press('ArrowDown');
    press('ArrowDown');

    press('ArrowLeft');

    expectFocused('alpha');
    // Moving to the parent does not close it.
    expect(screen.getByText('Gamma')).toBeInTheDocument();
  });
});

describe('Tree — F5 and the menu key', () => {
  it('F5 refreshes the cursor’s row, and always stops the key', () => {
    const onRefresh = vi.fn();
    render(<Tree nodes={nodes} onRefresh={onRefresh} />);

    // With no cursor there is nothing to refresh, but the key must not reload the app.
    expect(fireEvent.keyDown(tree(), { key: 'F5' })).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();

    press('ArrowDown');
    press('F5');
    expect(onRefresh).toHaveBeenCalledWith('alpha');
  });

  it('Shift+F5 asks for the wider refresh, and F5 still the row’s (2.1.0)', () => {
    const onRefresh = vi.fn();
    const onRefreshAll = vi.fn();
    render(<Tree nodes={nodes} onRefresh={onRefresh} onRefreshAll={onRefreshAll} />);
    press('ArrowDown');
    expect(fireEvent.keyDown(tree(), { key: 'F5', shiftKey: true })).toBe(false);
    expect(onRefreshAll).toHaveBeenCalledWith('alpha');
    expect(onRefresh).not.toHaveBeenCalled();
    press('F5');
    expect(onRefresh).toHaveBeenCalledWith('alpha');
  });

  it('Shift+F10 and the Menu key open the cursor’s menu, and a bare F10 does not', () => {
    const onMenuKey = vi.fn();
    render(<Tree nodes={nodes} onMenuKey={onMenuKey} />);
    press('ArrowDown');

    fireEvent.keyDown(tree(), { key: 'F10' });
    expect(onMenuKey).not.toHaveBeenCalled();

    fireEvent.keyDown(tree(), { key: 'F10', shiftKey: true });
    fireEvent.keyDown(tree(), { key: 'ContextMenu' });
    expect(onMenuKey).toHaveBeenCalledTimes(2);
    expect(onMenuKey).toHaveBeenCalledWith('alpha', expect.objectContaining({ x: 32 }));
  });

  it('stops the context-menu event the menu key fires after it', () => {
    // `Menu` closes on any `contextmenu` outside itself, so the echo would close the menu the
    // moment it opened.
    const onDocument = vi.fn();
    document.addEventListener('contextmenu', onDocument);
    render(<Tree nodes={nodes} onMenuKey={vi.fn()} />);
    press('ArrowDown');

    press('ContextMenu');
    const notPrevented = fireEvent.contextMenu(tree());

    expect(notPrevented).toBe(false);
    expect(onDocument).not.toHaveBeenCalled();
    document.removeEventListener('contextmenu', onDocument);
  });

  it('keeps the cursor while the menu has focus, and after the menu hands focus back', () => {
    const { expectFocused } = renderTree({ onMenuKey: vi.fn() });
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('button');
    menu.appendChild(item);
    document.body.appendChild(menu);

    press('ArrowDown');
    press('ContextMenu');
    fireEvent.blur(tree(), { relatedTarget: item });
    fireEvent.focusIn(item);
    fireEvent.focus(tree());

    expectFocused('alpha');
    menu.remove();
  });

  it('drops the cursor when focus leaves the menu for somewhere else', () => {
    const { expectFocused } = renderTree({ onMenuKey: vi.fn() });
    const elsewhere = document.createElement('input');
    document.body.appendChild(elsewhere);

    press('ArrowDown');
    press('ContextMenu');
    fireEvent.blur(tree(), { relatedTarget: elsewhere });
    fireEvent.focusIn(elsewhere);

    expectFocused(null);
    elsewhere.remove();
  });
});
