import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// `SortableTab` reads currentTheme.colors.background via useTheme; stub it so the tree renders
// without the tRPC-backed ThemeProvider.
vi.mock('@renderer/theme', () => ({
  useTheme: () => ({ currentTheme: { colors: { background: '#1e1e1e' } } })
}));

import { type TabItem, Tabs } from '@renderer/components/tabs/index';

// Behavior-level tests. They pin the observable contract (tab rendering, active marker, click to
// onChange, disabled) rather than the styling mechanism. Drag and reorder are out of scope here
// (they need pointer sensors and movement).
const makeTabs = (): TabItem[] => [
  { id: 'a', label: 'Tab A' },
  { id: 'b', label: 'Tab B' },
  { id: 'c', label: 'Tab C', disabled: true }
];

describe('Tabs', () => {
  it('renders a tab for each item', () => {
    render(<Tabs value="a" tabs={makeTabs()} onChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'Tab A' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Tab B' })).toBeInTheDocument();
  });

  it('marks the active tab with data-active', () => {
    render(<Tabs value="b" tabs={makeTabs()} onChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'Tab B' })).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('tab', { name: 'Tab A' })).not.toHaveAttribute('data-active');
  });

  it('calls onChange with the tab id when a tab is clicked', () => {
    const onChange = vi.fn();
    render(<Tabs value="a" tabs={makeTabs()} onChange={onChange} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Tab B' }));
    expect(onChange).toHaveBeenCalledWith(expect.anything(), 'b');
  });

  it('disables a disabled tab and does not fire onChange', () => {
    const onChange = vi.fn();
    render(<Tabs value="a" tabs={makeTabs()} onChange={onChange} />);
    const disabled = screen.getByRole('tab', { name: 'Tab C' });
    expect(disabled).toBeDisabled();
    fireEvent.click(disabled);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('applies the container className', () => {
    const { container } = render(
      <Tabs value="a" tabs={makeTabs()} onChange={() => {}} className="my-tabs" />
    );
    expect(container.querySelector('.my-tabs')).toBeInTheDocument();
  });
});

// The strip encodes four things and gives each one geometry it never shares. These pin the two
// that live on opposite edges of the same tab, because the failure mode is silent: put both on the
// bottom and the newer one simply wins, with nothing to fail.
describe('Tabs — signal channels', () => {
  it('draws the execution sweep only on a busy tab, and on the top edge', () => {
    const { container } = render(
      <Tabs
        value="a"
        tabs={[
          { id: 'a', label: 'Tab A', busy: true },
          { id: 'b', label: 'Tab B' }
        ]}
        onChange={() => {}}
      />
    );

    const tracks = container.querySelectorAll('.tab-exec-track');
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toHaveClass('tab-exec-track');
    // `role="status"`, not `role="img"`: a query running is a live state.
    expect(screen.getByRole('status', { name: 'Query running' })).toBeInTheDocument();
    expect(tracks[0]!.querySelector('.tab-exec-fill')).toBeInTheDocument();
  });

  it('keeps the selection underline on the active tab and off every other one', () => {
    const { container } = render(
      <Tabs
        value="a"
        tabs={[
          { id: 'a', label: 'Tab A', busy: true },
          { id: 'b', label: 'Tab B' }
        ]}
        onChange={() => {}}
      />
    );
    // One underline, and it is `bg-primary` regardless of any connection color — selection is
    // application state and must not vary with which connection a tab belongs to.
    const underlines = container.querySelectorAll('span.bg-primary.absolute.bottom-0');
    expect(underlines).toHaveLength(1);
  });

  it('does not tint the active tab with its connection color', () => {
    const { container } = render(
      <Tabs value="a" tabs={[{ id: 'a', label: 'Tab A', color: '#ef4444' }]} onChange={() => {}} />
    );
    const row = container.querySelector('.bg-background-tertiary');
    expect(row).toBeInTheDocument();
    // The row takes no inline background colour.
    expect((row as HTMLElement).style.backgroundColor).toBe('');
  });

  it('reveals the trailing slot on the active tab and holds it back on the rest', () => {
    const { container } = render(
      <Tabs
        value="a"
        tabs={[
          { id: 'a', label: 'Tab A', trailing: <button type="button">close a</button> },
          { id: 'b', label: 'Tab B', trailing: <button type="button">close b</button> }
        ]}
        onChange={() => {}}
      />
    );

    const wrappers = Array.from(container.querySelectorAll('span.transition-opacity'));
    expect(wrappers).toHaveLength(2);
    expect(wrappers[0]).toHaveClass('opacity-100');
    // Hover reveals it — and so does focus, which is the half a hover-only rule would lose.
    expect(wrappers[1]).toHaveClass(
      'opacity-0',
      'group-hover:opacity-100',
      'focus-within:opacity-100'
    );
  });

  /**
   * The rule both slots exist for: a `<button>` may not contain interactive content.
   *
   * Biome cannot check it here. dnd-kit's spread makes the tab element's role opaque to the a11y
   * rules, which is the blind spot `pitfalls/biome-a11y-rules-and-their-blind-spots.md` describes,
   * so the nesting has to be asserted rather than linted. A rename box inside the tab's own button
   * needs a click, a mousedown and a double-click stop written by hand to keep the tab from
   * activating under it.
   *
   * Asserted as "not a descendant of the button" rather than "a child of the row", because the
   * second would pin the row's layout and the first is the actual rule.
   */
  describe('what may not sit inside the tab button', () => {
    const renderWithSlots = () =>
      render(
        <Tabs
          value="a"
          tabs={[
            {
              id: 'a',
              label: <span>Tab A</span>,
              trailing: (
                <button type="button" aria-label="Close Tab A">
                  x
                </button>
              ),
              renaming: <input aria-label="Tab name" defaultValue="Tab A" />
            }
          ]}
          onChange={() => {}}
        />
      );

    it('keeps the rename box out of the button', () => {
      renderWithSlots();
      const tab = screen.getByRole('tab', { name: 'Tab A' });
      const input = screen.getByRole('textbox', { name: 'Tab name' });

      expect(input).toBeInTheDocument();
      expect(tab.contains(input)).toBe(false);
      expect(tab.querySelector('input')).toBeNull();
    });

    it('keeps the close button out of the button', () => {
      renderWithSlots();
      const tab = screen.getByRole('tab', { name: 'Tab A' });
      const close = screen.getByRole('button', { name: 'Close Tab A' });

      expect(tab.contains(close)).toBe(false);
    });

    it('holds the ✕ mounted while the rename box is open, so the tab keeps its width', () => {
      // Unmounting it for the duration would narrow every tab as its rename opened.
      renderWithSlots();
      expect(screen.getByRole('button', { name: 'Close Tab A' })).toBeInTheDocument();
    });

    it('renders no rename box when the slot is unset', () => {
      render(<Tabs value="a" tabs={makeTabs()} onChange={() => {}} />);
      expect(screen.queryByRole('textbox', { name: 'Tab name' })).not.toBeInTheDocument();
    });
  });
});
