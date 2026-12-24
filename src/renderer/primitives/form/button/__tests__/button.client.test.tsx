import { Button } from '@renderer/primitives/form/button/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Behavior-level characterization tests. They pin the observable contract
// (rendering, disabled/loading, event + prop forwarding, size class) rather
// than the styling mechanism, so they stay green across the inline-style →
// utility-class migration.
describe('Button', () => {
  it('renders its children inside a <button>', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('is enabled by default and fires onClick', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Run</Button>);
    const button = screen.getByRole('button', { name: 'Run' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('is disabled when `disabled` is set', () => {
    render(<Button disabled>Nope</Button>);
    expect(screen.getByRole('button', { name: 'Nope' })).toBeDisabled();
  });

  it('is disabled and shows a spinner while loading, keeping its label', () => {
    const { container } = render(<Button loading>Saving…</Button>);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(container.querySelector('svg.animate-spin')).toBeInTheDocument();
    expect(screen.getByText('Saving…')).toBeInTheDocument();
  });

  it('forwards native button props (type, aria-label, data-*)', () => {
    render(
      <Button type="submit" aria-label="submit form" data-testid="submit-btn">
        Go
      </Button>
    );
    const button = screen.getByTestId('submit-btn');
    expect(button).toHaveAttribute('type', 'submit');
    expect(button).toHaveAttribute('aria-label', 'submit form');
  });

  it('applies the height class for each size', () => {
    const { rerender } = render(<Button>x</Button>); // default size = sm
    expect(screen.getByRole('button')).toHaveClass('h-7');
    rerender(<Button size="xs">x</Button>);
    expect(screen.getByRole('button')).toHaveClass('h-6');
    rerender(<Button size="md">x</Button>);
    expect(screen.getByRole('button')).toHaveClass('h-9');
  });

  it('merges a caller-provided className', () => {
    render(<Button className="my-custom-class">x</Button>);
    expect(screen.getByRole('button')).toHaveClass('my-custom-class');
  });

  it.each(['primary', 'secondary', 'danger', 'ghost', 'dangerGhost'] as const)(
    'renders the %s variant',
    (variant) => {
      render(<Button variant={variant}>label</Button>);
      expect(screen.getByRole('button', { name: 'label' })).toBeInTheDocument();
    }
  );

  // These four ARE about the styling mechanism, unlike everything above, because the mechanism
  // is the bug: `disabled:opacity-50` faded a saturated fill and its near-black label together,
  // which no theme can make readable (1.51:1–2.63:1 across the eleven built-ins). Asserting
  // "renders a disabled button" would have stayed green through all of it.
  describe('disabled primary', () => {
    it('drops the fill for a muted surface instead of fading it', () => {
      render(
        <Button variant="primary" disabled>
          Approve
        </Button>
      );
      const btn = screen.getByRole('button', { name: 'Approve' });
      expect(btn).toHaveClass('disabled:bg-background-secondary');
      expect(btn).toHaveClass('disabled:text-foreground-tertiary');
      expect(btn).toHaveClass('disabled:border-border');
      // The base fade is cancelled, not merely overridden by a later colour.
      expect(btn).toHaveClass('disabled:opacity-100');
      expect(btn).not.toHaveClass('disabled:opacity-50');
    });

    it('drops to weight 500 — 700 exists to hold a stroke up against a fill that is gone', () => {
      render(
        <Button variant="primary" disabled>
          Approve
        </Button>
      );
      expect(screen.getByRole('button', { name: 'Approve' })).toHaveClass('disabled:font-medium');
    });

    it('keeps the fill while LOADING — busy is not inert', () => {
      render(
        <Button variant="primary" loading>
          Saving…
        </Button>
      );
      const btn = screen.getByRole('button', { name: 'Saving…' });
      expect(btn).toHaveClass('bg-action');
      expect(btn).toHaveClass('disabled:opacity-100');
      expect(btn).not.toHaveClass('disabled:opacity-50');
      expect(btn).not.toHaveClass('disabled:bg-background-secondary');
    });
  });

  // Same mechanism, same argument, and it went unapplied to `danger` for a year because `danger`
  // has no fill so nothing looked obviously broken. It is: the variant is a saturated STROKE and
  // label on a transparent ground, so fading it moves the border, the text and the ground by the
  // same amount and the control stays legibly red. `ConfirmProvider` defaults to this variant
  // and holds its confirm inert across ~15 destructive dialogs.
  describe('disabled danger', () => {
    it('drops the red rather than fading it', () => {
      render(
        <Button variant="danger" disabled>
          Delete
        </Button>
      );
      const btn = screen.getByRole('button', { name: 'Delete' });
      expect(btn).toHaveClass('disabled:text-foreground-tertiary');
      expect(btn).toHaveClass('disabled:border-border');
      expect(btn).toHaveClass('disabled:opacity-100');
      expect(btn).not.toHaveClass('disabled:opacity-50');
    });

    it('matches the disabled primary, so two inert buttons in one footer read alike', () => {
      render(
        <>
          <Button variant="primary" disabled>
            Save
          </Button>
          <Button variant="danger" disabled>
            Delete
          </Button>
        </>
      );
      for (const name of ['Save', 'Delete']) {
        const btn = screen.getByRole('button', { name });
        expect(btn).toHaveClass('disabled:text-foreground-tertiary');
        expect(btn).toHaveClass('disabled:border-border');
      }
    });

    it('keeps its red while ENABLED', () => {
      render(<Button variant="danger">Delete</Button>);
      const btn = screen.getByRole('button', { name: 'Delete' });
      expect(btn).toHaveClass('text-error');
      expect(btn).toHaveClass('border-error');
    });
  });

  /**
   * The remove control in a row. Quiet at rest and red only under the pointer, so a list of
   * rows does not carry a red mark on every line, and the destructive control still answers
   * the pointer. Its hover is `enabled:`-guarded like every other variant's (the case below).
   */
  it('draws dangerGhost quiet at rest and red under the pointer', () => {
    render(
      <Button variant="dangerGhost" aria-label="Remove privilege">
        <svg />
      </Button>
    );
    const btn = screen.getByRole('button', { name: 'Remove privilege' });
    expect(btn).toHaveClass('text-foreground-tertiary');
    expect(btn).toHaveClass('enabled:hover:text-error');
    expect(btn).not.toHaveClass('text-error');
  });

  /**
   * THE LOADING WRAPPER IS A FLEX ROW, and a plain span here puts the label on a second line.
   *
   * Tailwind's preflight sets `svg { display: block }`. That costs nothing when an icon is a
   * direct child of the `inline-flex` button, because a flex item is blockified anyway — but the
   * loading branch wraps the children to dim them, and inside a plain span the icon becomes a
   * block box in a block container with the label in an anonymous block under it.
   *
   * Measured in Storybook at `sm` before the fix: the wrapper was 53x29 inside a 28px button, and
   * Report Issue's Download button showed the arrow ABOVE "Collecting...". After: 71x15, one
   * line. At `xs` the wrapper was 27px inside a 24px button and overflowed it.
   *
   * happy-dom computes no styles, so this cannot be a layout assertion — it is a claim about the
   * class that produces the layout, which is the same instrument `primitiveTypeLadder.client.test.ts`
   * uses and for the same reason. `gap-[inherit]` is asserted with it: without it the wrapper
   * falls back to no gap and the icon touches the label at every size.
   */
  it('lays the loading label out as a flex row, so an icon child stays beside its text', () => {
    const { container } = render(
      <Button loading size="sm">
        <svg data-testid="icon" />
        Collecting...
      </Button>
    );

    const wrapper = container.querySelector('span.opacity-75');
    expect(wrapper).not.toBeNull();
    expect(wrapper).toHaveClass('inline-flex');
    expect(wrapper).toHaveClass('items-center');
    expect(wrapper).toHaveClass('gap-[inherit]');
    // The icon is inside the wrapper, which is what makes the wrapper's display matter at all.
    expect(wrapper?.querySelector('[data-testid="icon"]')).not.toBeNull();
  });

  /**
   * A LINK HAS NO BOX OF ITS OWN. It sits in a line of text ("View in AI Activity" in a log's
   * detail), so it drops every size's height, padding and text size and takes the line's.
   */
  it('draws link as text in the primary colour, with no height of its own at any size', () => {
    for (const size of ['2xs', 'xs', 'sm', 'md'] as const) {
      const { unmount } = render(
        <Button variant="link" size={size}>
          Open it
        </Button>
      );
      const btn = screen.getByRole('button', { name: 'Open it' });
      expect(btn).toHaveClass('text-primary', 'h-auto', 'min-h-0', 'px-0', 'text-[length:inherit]');
      expect(btn).toHaveClass('enabled:hover:underline', 'font-normal');
      for (const cls of [
        'h-5',
        'h-6',
        'h-7',
        'h-9',
        'px-1.5',
        'px-2',
        'px-3',
        'text-10',
        'text-12'
      ]) {
        expect(btn, `${size} keeps ${cls}`).not.toHaveClass(cls);
      }
      expect(btn).not.toHaveClass('font-medium');
      unmount();
    }
  });

  // `:hover` matches a disabled button — it is only inert for activation — so an unqualified
  // hover rule repaints a control the user cannot press. Harmless while everything disabled was
  // a 50% fade; not harmless once the primary fill is gone, since the hover would put it back.
  it.each(['primary', 'secondary', 'danger', 'ghost', 'dangerGhost', 'link'] as const)(
    'guards the %s variant hover rule with `enabled:`',
    (variant) => {
      render(<Button variant={variant}>label</Button>);
      const classes = screen.getByRole('button', { name: 'label' }).className.split(/\s+/);
      const unguarded = classes.filter((c) => c.startsWith('hover:'));
      expect(unguarded).toEqual([]);
    }
  );
});
