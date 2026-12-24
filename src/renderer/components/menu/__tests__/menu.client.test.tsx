import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Menu filters items through the feature-visibility registry; stub it all-visible.
vi.mock('@renderer/featureVisibility/featureVisibilityContext', () => ({
  useFeatureVisibility: () => ({
    isVisible: () => true,
    isLoaded: true,
    visibility: {},
    setVisible: () => {}
  })
}));

import { Menu, type MenuItem } from '@renderer/components/menu/index';

// Behavior-level tests. They pin the observable contract (open/closed, item rendering, click to
// onClick/onClose, disabled, submenu on hover) rather than the styling mechanism.
const items: MenuItem[] = [
  { id: 'open', label: 'Open', onClick: () => {} },
  { id: 'sep', label: '', separator: true },
  { id: 'del', label: 'Delete', danger: true, onClick: () => {} },
  { id: 'dis', label: 'Disabled', disabled: true },
  { id: 'more', label: 'More', children: [{ id: 'sub1', label: 'Sub One', onClick: () => {} }] }
];

describe('Menu', () => {
  it('renders nothing when closed', () => {
    render(<Menu items={items} open={false} onClose={() => {}} />);
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });

  it('renders items when open', () => {
    render(<Menu items={items} open onClose={() => {}} />);
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByText('Delete')).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
  });

  /**
   * The height cap is a proportion of the viewport, with a hard bound one margin inside it.
   *
   * A flat 400px cap is too small for the tree view's cell menu: twelve items, two separators and
   * the container's padding come to about 410, so it would draw a scrollbar inside its own rounded
   * corner to hide ten pixels. The cap is four fifths of the window, which is 536 on the default
   * 670px one; `window.innerHeight - 16` still bounds whatever is passed, so no menu can run off
   * the screen.
   */
  it('caps its height at four fifths of the viewport, bounded by the viewport itself', () => {
    vi.stubGlobal('innerHeight', 900);
    const { rerender } = render(<Menu items={items} open onClose={() => {}} />);
    expect(screen.getByTestId('context-menu').style.maxHeight).toBe('720px');

    rerender(<Menu items={items} open onClose={() => {}} maxHeight={600} />);
    expect(screen.getByTestId('context-menu').style.maxHeight).toBe('600px');

    // An explicit value never wins over the window.
    vi.stubGlobal('innerHeight', 400);
    rerender(<Menu items={items} open onClose={() => {}} maxHeight={600} />);
    expect(screen.getByTestId('context-menu').style.maxHeight).toBe('384px');
    vi.unstubAllGlobals();
  });

  it('calls onClick and onClose when an item is clicked', () => {
    const onClick = vi.fn();
    const onClose = vi.fn();
    render(<Menu items={[{ id: 'open', label: 'Open', onClick }]} open onClose={onClose} />);
    fireEvent.click(screen.getByText('Open'));
    expect(onClick).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the menu open for a keepOpen row, by click and by Enter, and boxes its off state', async () => {
    const onClick = vi.fn();
    const onClose = vi.fn();
    render(
      <Menu
        items={[
          {
            id: 'tick',
            label: 'Include extras',
            checkbox: true,
            checked: false,
            keepOpen: true,
            onClick
          },
          { id: 'go', label: 'Go', onClick: vi.fn() }
        ]}
        open
        onClose={onClose}
      />
    );
    const tick = screen.getByRole('menuitemcheckbox', { name: 'Include extras' });
    fireEvent.click(tick);
    // The key listener attaches a macrotask after each focus change.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => {
      fireEvent.keyDown(document, { key: 'Enter' });
    });
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    // The off state draws its box, so the row reads as a setting.
    expect(tick.querySelector('[aria-hidden="true"]')?.className).toContain('border');
    // Any other row still closes the menu.
    fireEvent.click(screen.getByText('Go'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not fire onClick for a disabled item', () => {
    const onClick = vi.fn();
    render(
      <Menu
        items={[{ id: 'dis', label: 'Disabled', disabled: true, onClick }]}
        open
        onClose={() => {}}
      />
    );
    fireEvent.click(screen.getByText('Disabled'));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('opens a submenu when hovering a parent item', () => {
    render(<Menu items={items} open onClose={() => {}} />);
    expect(screen.queryByText('Sub One')).not.toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByTestId('menu-item-more'));
    expect(screen.getByText('Sub One')).toBeInTheDocument();
  });

  /**
   * A row truncates its label, so a long one (a collection name, a tab title) ends in an ellipsis.
   * The `title` is what gives the full text back. Only a string label gets one: a node label,
   * such as a label with a shortcut hint, has no single text to put in it.
   */
  it('gives a truncated string label its full text as a title, in rows and submenus', () => {
    const long = 'orders_archive_2026_by_region_and_customer_tier';
    render(
      <Menu
        items={[
          { id: 'long', label: long, onClick: () => {} },
          {
            id: 'node',
            label: (
              <span>
                Open in New Window <kbd>Ctrl+N</kbd>
              </span>
            ),
            onClick: () => {}
          },
          { id: 'parent', label: 'More', children: [{ id: 'child', label: `${long} child` }] }
        ]}
        open
        onClose={() => {}}
      />
    );

    expect(screen.getByText(long)).toHaveAttribute('title', long);
    expect(screen.getByText('Open in New Window').closest('.truncate')).not.toHaveAttribute(
      'title'
    );
    fireEvent.mouseEnter(screen.getByTestId('menu-item-parent'));
    expect(screen.getByText(`${long} child`)).toHaveAttribute('title', `${long} child`);
  });

  /**
   * `checked` makes a row one choice of several. A screen reader hears which one is current from
   * `aria-checked`, and the eye from the `bg-selection` ground, with a `--color-foreground` label:
   * primary on that ground is under 4.5:1 in five built-in themes. A row with no `checked` stays
   * a plain `menuitem`.
   */
  it('marks a checked row as the current choice, for a screen reader and for the eye', () => {
    render(
      <Menu
        items={[
          { id: 'table', label: 'Table', checked: true, onClick: () => {} },
          { id: 'tree', label: 'Tree', checked: false, onClick: () => {} },
          { id: 'reset', label: 'Reset', onClick: () => {} }
        ]}
        open
        onClose={() => {}}
      />
    );

    expect(screen.getByRole('menuitemradio', { name: 'Table' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByRole('menuitemradio', { name: 'Tree' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(screen.getByRole('menuitem', { name: 'Reset' })).not.toHaveAttribute('aria-checked');

    const chosen = screen.getByTestId('menu-item-table').className;
    expect(chosen).toContain('bg-selection');
    expect(chosen).toContain('text-foreground');
    expect(chosen).not.toContain('text-primary');
    expect(screen.getByTestId('menu-item-tree').className).not.toContain('bg-selection');
  });

  /**
   * An on-off setting is a `menuitemcheckbox`: a radio group of one row reads wrong. Its check mark
   * says it is on, and it takes no chosen row's ground. A row in a submenu is the same kind.
   */
  it('draws an on-off row as a checkbox with a check mark, in a submenu too', () => {
    render(
      <Menu
        items={[
          { id: 'system', label: 'Show system schemas', checked: true, checkbox: true },
          { id: 'empty', label: 'Show empty tables', checked: false, checkbox: true },
          {
            id: 'more',
            label: 'More',
            children: [{ id: 'inner', label: 'Wrap lines', checked: true, checkbox: true }]
          }
        ]}
        open
        onClose={() => {}}
      />
    );
    const on = screen.getByRole('menuitemcheckbox', { name: 'Show system schemas' });
    expect(on).toHaveAttribute('aria-checked', 'true');
    expect(on.querySelector('svg')).not.toBeNull();
    const off = screen.getByRole('menuitemcheckbox', { name: 'Show empty tables' });
    expect(off).toHaveAttribute('aria-checked', 'false');
    expect(off.querySelector('svg')).toBeNull();
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    expect(screen.getByTestId('menu-item-system').className).not.toContain('bg-selection');

    fireEvent.mouseEnter(screen.getByTestId('menu-item-more'));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Wrap lines' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it('draws an active row the same way, without the primary label', () => {
    render(
      <Menu items={[{ id: 'a', label: 'Current tab', active: true }]} open onClose={() => {}} />
    );
    const row = screen.getByTestId('menu-item-a').className;
    expect(row).toContain('bg-selection');
    expect(row).not.toContain('text-primary');
  });
});

describe('Menu: a hint', () => {
  const HINT = 'Exports hold every row of the filter, connections and object loads included';

  it('shows beside the label, on one line at the end of the row, by default', () => {
    render(
      <Menu
        items={[{ id: 'a', label: 'Connect', hint: 'Connects first' }]}
        open
        onClose={() => {}}
      />
    );
    const hint = screen.getByText('Connects first');
    expect(hint.className).toContain('flex-shrink-0');
    // Beside the label's column, not inside it.
    expect(
      screen.getByTestId('menu-item-a').querySelector('[data-testid="menu-hint-a"]')
    ).toBeNull();
  });

  it('shows under the label, wrapping, with `hintBelow`, and the row still names it', () => {
    render(
      <Menu
        items={[{ id: 'a', label: 'Include captured requests', hint: HINT, hintBelow: true }]}
        open
        onClose={() => {}}
      />
    );
    const hint = screen.getByTestId('menu-hint-a');
    const label = screen.getByText('Include captured requests');
    expect(hint).toHaveTextContent(HINT);
    // The same column as the label, so it can wrap against the row.
    expect(hint.parentElement).toBe(label.parentElement);
    expect(hint.className).toContain('whitespace-normal');
    expect(hint.className).not.toContain('flex-shrink-0');
    expect(hint.id).toBe('menuitem-hint-a');
    expect(screen.getByRole('menuitem', { name: 'Include captured requests' })).toHaveAttribute(
      'aria-describedby',
      'menuitem-hint-a'
    );
  });

  it('bounds the menu to the window, less a gutter on each side', () => {
    render(<Menu items={items} open onClose={() => {}} />);
    expect(screen.getByTestId('context-menu').style.maxWidth).toBe('calc(100vw - 16px)');
  });
});
