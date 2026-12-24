import { SectionHeader } from '@renderer/features/sidebar/components/sectionHeader';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const header = () => screen.getByRole('button', { name: /CONNECTIONS/ });

describe('SectionHeader', () => {
  it('reports its expanded state to assistive tech', () => {
    const { rerender } = render(
      <SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={vi.fn()} />
    );
    expect(header()).toHaveAttribute('aria-expanded', 'true');

    rerender(<SectionHeader label="CONNECTIONS" isCollapsed onToggle={vi.fn()} />);
    expect(header()).toHaveAttribute('aria-expanded', 'false');
  });

  it('toggles on click', () => {
    const onToggle = vi.fn();
    render(<SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={onToggle} />);

    fireEvent.click(header());
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  /**
   * The toggle is a real `<button>`, so Enter and Space belong to the platform. happy-dom does not
   * turn a synthetic `keyDown` into a click, and there is no `user-event` here, so the test
   * asserts the invariant that carries the keyboard: the element is a `<button type="button">`.
   * `useSemanticElements` and `useButtonType` are both at `error`, so the invariant has a second
   * gate.
   */
  it('is a real button, which is what handles Enter and Space', () => {
    render(<SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={vi.fn()} />);
    const toggle = header();
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).not.toBeDisabled();
  });

  it('is reachable in the tab order without needing a tabindex', () => {
    render(<SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={vi.fn()} />);
    // A `<button>` is focusable by default, so the test states that directly instead of asserting
    // `tabindex === '0'`, which would require a redundant attribute.
    expect(header()).not.toHaveAttribute('tabindex');
    header().focus();
    expect(header()).toHaveFocus();
  });

  it('shows a count when there is something to count', () => {
    const { rerender } = render(
      <SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={vi.fn()} count={7} />
    );
    expect(screen.getByText('7')).toBeInTheDocument();

    // Subordinate to the label by weight, not by dimming it below legibility: tertiary text at 0.7
    // opacity is about 2.3:1 on the dark background.
    expect(screen.getByText('7')).toHaveClass('font-normal');
    expect(screen.getByText('7')).not.toHaveAttribute('style');

    // An empty section says nothing rather than "0".
    rerender(
      <SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={vi.fn()} count={0} />
    );
    expect(screen.queryByText('0')).toBeNull();

    rerender(<SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={vi.fn()} />);
    expect(screen.queryByText(/^\d+$/)).toBeNull();
  });

  /**
   * The action slot is a sibling of the toggle button, not a child, so a click on it never reaches
   * the toggle and needs no `stopPropagation` guard.
   */
  it('keeps a click on its action slot from collapsing the section', () => {
    const onToggle = vi.fn();
    const onAdd = vi.fn();
    render(
      <SectionHeader
        label="CONNECTIONS"
        isCollapsed={false}
        onToggle={onToggle}
        right={
          <button type="button" onClick={onAdd}>
            Add
          </button>
        }
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  /**
   * The label is spaced caps in the UI sans, the one exception in the Casing section of
   * `.wiki/guides/ui-guide.md`. The component's own header
   * gives the reasons. Each clause below has no other gate:
   *
   * - **casing**: a sweep back to `lowercase` is invisible to `token-lint.ts`, whose grep
   *   only sees the `uppercase tracking-wider` pair;
   * - **`font-mono`**: mono plus tracking double-spaces the caps, so the label reads as stretched;
   * - **the colour classes**: `--color-foreground-tertiary` is 2.93:1 on the dark background,
   *   under the 4.5:1 floor, and an inline `style` would silently kill the hover, because inline
   *   beats any class selector.
   *
   * `token-lint.ts` still allowlists this file by count, so a second spaced-caps label
   * in this component fails there rather than here.
   */
  it('sets its label in spaced caps, in the UI sans, at a legible contrast', () => {
    const { container } = render(
      <SectionHeader label="Connections" isCollapsed={false} onToggle={vi.fn()} />
    );
    const label = container.querySelector('span');
    expect(label).toHaveClass('uppercase');
    expect(label).toHaveClass('tracking-wider');
    expect(label).not.toHaveClass('lowercase');
    // Spaced caps belong to a proportional face — see the component header.
    expect(label).not.toHaveClass('font-mono');
    expect(label).toHaveClass('font-semibold');
    // A class, not an inline `style`, so the hover below can win.
    expect(label).toHaveClass('text-[var(--color-foreground-secondary)]');
    expect(label).not.toHaveAttribute('style');
    // The text itself is untouched — the casing is presentation, so a screen reader and every
    // `getByRole` query still see "Connections".
    expect(label).toHaveTextContent('Connections');
  });

  it('swaps the chevron with the collapsed state', () => {
    const { container, rerender } = render(
      <SectionHeader label="CONNECTIONS" isCollapsed={false} onToggle={vi.fn()} />
    );
    const expandedIcon = container.querySelector('svg')!.innerHTML;

    rerender(<SectionHeader label="CONNECTIONS" isCollapsed onToggle={vi.fn()} />);
    expect(container.querySelector('svg')!.innerHTML).not.toBe(expandedIcon);
  });
});
