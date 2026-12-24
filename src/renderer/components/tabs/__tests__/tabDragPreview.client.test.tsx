import { TabDragPreview } from '@renderer/components/tabs/tabDragPreview';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('TabDragPreview', () => {
  /**
   * The preview wears the tab's mark, which is the type glyph tinted by the connection. A bare
   * connection dot would lift a markdown tab and a JSON viewer as untyped boxes, and a query tab
   * would lose its glyph the moment you picked it up. The preview is built from `text` rather than
   * from the strip's `label`, so both facts have to reach it as raw props.
   */
  it('wears the type glyph, tinted by the connection when there is one', () => {
    const { container, rerender } = render(
      <TabDragPreview text="orders" color="#ef4444" tabType="query" />
    );
    expect(screen.getByText('orders')).toBeInTheDocument();
    expect(container.querySelector('svg')).toHaveStyle({ color: '#ef4444' });

    // No connection: the same glyph, at the tier every unconnected mark in the strip takes.
    rerender(<TabDragPreview text="README.md" tabType="markdown" />);
    expect(container.querySelector('svg')?.getAttribute('style')).toContain(
      'var(--color-foreground-tertiary)'
    );

    // There is no connection dot.
    expect(container.querySelector('.connection-dot')).toBeNull();
  });

  it('falls back to a generic label rather than rendering an empty chip', () => {
    render(<TabDragPreview />);
    expect(screen.getByText('Tab')).toBeInTheDocument();
  });

  /**
   * A class assertion, deliberately: happy-dom does no layout, so the failure this guards cannot be
   * reproduced by measuring anything here.
   *
   * `DragOverlay` sizes its wrapper from the dragged node's rect, and that node is the tab in the
   * strip, which collapses to `w-0` while the drag is in flight so the strip closes up behind it.
   * Without an intrinsic width the preview inherits that zero and renders as a bare box of its own
   * padding. The coupling is invisible from either file alone, so it gets a test that names it.
   */
  it('sizes itself, because the overlay wrapper it sits in is zero-width during a drag', () => {
    const { container } = render(<TabDragPreview text="orders" />);
    const chip = container.firstElementChild;
    expect(chip).toHaveClass('w-max');
    expect(chip).toHaveClass('max-w-[220px]');
  });
});
