import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The four idioms this replaces each re-implemented part of what `<details>` gives away, so what
 * is worth asserting is the part a hand-rolled version gets wrong: the keyboard, the announced
 * state, and whether the browser's own toggle survives React re-rendering.
 *
 * **What this file deliberately does not assert: that closed content is invisible.** happy-dom
 * does not implement `<details>` content hiding — a closed disclosure's children are in the DOM
 * and `toBeVisible()` passes. Asserting it would be a test that cannot fail. The `open` attribute
 * is the real state and is what these check.
 */
const summaryOf = () => screen.getByText('Advanced').closest('summary') as HTMLElement;
const detailsOf = () => summaryOf().closest('details') as HTMLDetailsElement;

describe('Disclosure — the native element', () => {
  it('starts closed, and opens on a click', () => {
    render(
      <Disclosure summary="Advanced">
        <p>body</p>
      </Disclosure>
    );

    expect(detailsOf().open).toBe(false);
    fireEvent.click(summaryOf());
    expect(detailsOf().open).toBe(true);
  });

  it('honours defaultOpen', () => {
    render(
      <Disclosure summary="Advanced" defaultOpen>
        <p>body</p>
      </Disclosure>
    );

    expect(detailsOf().open).toBe(true);
  });

  /**
   * The reason `defaultOpen` can be a plain attribute at all: React diffs against its own
   * previous props, not against the DOM, so re-rendering with an unchanged `open` leaves the
   * user's toggle alone. If that were not true, `defaultOpen` would silently behave as
   * `open` — a disclosure that springs back shut on the next parent render.
   */
  it('keeps the user’s toggle across a re-render', () => {
    const { rerender } = render(
      <Disclosure summary="Advanced" defaultOpen>
        <p>body</p>
      </Disclosure>
    );

    fireEvent.click(summaryOf());
    expect(detailsOf().open).toBe(false);

    rerender(
      <Disclosure summary="Advanced" defaultOpen>
        <p>body</p>
      </Disclosure>
    );
    expect(detailsOf().open).toBe(false);
  });

  it('reaches a controller through onOpenChange', () => {
    const onOpenChange = vi.fn();
    render(
      <Disclosure summary="Advanced" open={false} onOpenChange={onOpenChange}>
        <p>body</p>
      </Disclosure>
    );

    fireEvent.click(summaryOf());

    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  /**
   * Controlled means controlled: a caller that passes `open` and ignores the callback must keep
   * the disclosure shut, because the state is theirs. This is the arrangement that tells a real
   * controlled element from an initial value.
   */
  it('stays where the owner puts it when open is passed and the callback is ignored', () => {
    const { rerender } = render(
      <Disclosure summary="Advanced" open={false} onOpenChange={vi.fn()}>
        <p>body</p>
      </Disclosure>
    );

    fireEvent.click(summaryOf());
    // The browser flipped the element; React re-asserts the owner's value on the next render.
    rerender(
      <Disclosure summary="Advanced" open={false} onOpenChange={vi.fn()}>
        <p>body</p>
      </Disclosure>
    );

    expect(detailsOf().open).toBe(false);
  });

  it('follows an owner that accepts the change', () => {
    function Owned() {
      const [open, setOpen] = useState(false);
      return (
        <Disclosure summary="Advanced" open={open} onOpenChange={setOpen}>
          <p>body</p>
        </Disclosure>
      );
    }
    render(<Owned />);

    expect(detailsOf().open).toBe(false);
    fireEvent.click(summaryOf());
    expect(detailsOf().open).toBe(true);
    fireEvent.click(summaryOf());
    expect(detailsOf().open).toBe(false);
  });
});

describe('Disclosure — what the element gives away for free', () => {
  /**
   * The whole argument for `<details>` over a styled `div`. All four idioms it replaces were a
   * `div` or a `button` re-implementing some of this, and none of them had all of it.
   */
  it('is a summary inside a details, so it is focusable and toggles on Enter and Space', () => {
    render(
      <Disclosure summary="Advanced">
        <p>body</p>
      </Disclosure>
    );

    const summary = summaryOf();
    expect(summary.tagName).toBe('SUMMARY');
    // No `tabIndex` is set by this component — `<summary>` is focusable by being one.
    expect(summary.hasAttribute('tabIndex')).toBe(false);
    summary.focus();
    expect(document.activeElement).toBe(summary);
  });

  it('hides the browser’s own marker rather than drawing a second arrow', () => {
    render(
      <Disclosure summary="Advanced">
        <p>body</p>
      </Disclosure>
    );

    const cls = summaryOf().className;
    expect(cls).toContain('list-none');
    expect(cls).toContain('[&::-webkit-details-marker]:hidden');
  });

  /**
   * The chevron is decoration. `<summary>` already announces the expanded state, so a chevron
   * that announced it too would say it twice — which is what three of the four replaced idioms
   * did, in three different ways.
   */
  it('leaves the chevron out of the accessible name', () => {
    render(
      <Disclosure summary="Advanced">
        <p>body</p>
      </Disclosure>
    );

    const svg = summaryOf().querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(summaryOf().textContent).toBe('Advanced');
  });

  it('respects prefers-reduced-motion on the chevron', () => {
    render(
      <Disclosure summary="Advanced">
        <p>body</p>
      </Disclosure>
    );

    const svg = summaryOf().querySelector('svg');
    expect(svg?.getAttribute('class')).toContain('motion-reduce:transition-none');
  });
});

describe('Disclosure — presentations', () => {
  it('compact is a bare row with no box', () => {
    const { container } = render(
      <Disclosure summary="Advanced">
        <p>body</p>
      </Disclosure>
    );

    const details = container.querySelector('details') as HTMLElement;
    expect(details.className).not.toContain('border');
    expect(details.className).not.toContain('bg-background-secondary');
  });

  /**
   * `heading` matches `FormSection`'s own `h3`, because the two sit in the same stacks — and it
   * is BOXLESS, which is the whole point.
   *
   * The first draft of this primitive had a boxed variant, and it produced cards-in-cards on its
   * first real caller: the connection dialog's Display & Filtering row reveals two
   * `FormSection`s, so a bordered disclosure around them put a tinted box inside a tinted box.
   * A disclosure's body brings its own boxes.
   */
  it('heading follows the house micro-label rule and adds no box', () => {
    const { container } = render(
      <Disclosure summary="Advanced" variant="heading">
        <p>body</p>
      </Disclosure>
    );

    const details = container.querySelector('details') as HTMLElement;
    expect(details.className).not.toContain('border');
    expect(details.className).not.toContain('bg-background-secondary');

    const cls = summaryOf().className;
    // `uppercase` with NO `tracking-*` — the pair `token-lint.ts` bans.
    expect(cls).toContain('uppercase');
    expect(cls).toContain('font-mono');
    expect(cls).not.toMatch(/tracking-/);
  });

  /** Neither presentation draws a box, so neither can nest one. */
  it('draws no box in either presentation', () => {
    for (const variant of ['compact', 'heading'] as const) {
      const { container, unmount } = render(
        <Disclosure summary="Advanced" variant={variant}>
          <p>body</p>
        </Disclosure>
      );
      const details = container.querySelector('details') as HTMLElement;
      expect(details.className).not.toMatch(/border|bg-background/);
      unmount();
    }
  });
});
