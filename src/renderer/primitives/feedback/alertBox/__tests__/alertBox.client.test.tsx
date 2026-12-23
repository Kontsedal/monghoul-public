import { AlertBox } from '@renderer/primitives/feedback/alertBox/index';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

// Behavior-level characterization: pins structure/content, not the styling
// mechanism, so it survives the inline-style → cva/utility migration.
describe('AlertBox', () => {
  /**
   * The icon does NOT depend on the title.
   *
   * Seventeen callouts across the app pass no title (a one-sentence error rarely wants a heading),
   * and without an icon nothing would say whether each is information, a warning or a failure.
   * `title` decides only whether there is a bold lead-in.
   */
  it('renders children with the variant icon and no <strong> when there is no title', () => {
    const { container } = render(<AlertBox>Heads up</AlertBox>);
    expect(container).toHaveTextContent('Heads up');
    expect(container.querySelector('strong')).toBeNull();
    expect(container.querySelector('svg')).toBeInTheDocument();
  });

  it('renders a bold title with the body text and an icon', () => {
    const { container } = render(<AlertBox title="Note:">details here</AlertBox>);
    expect(container.querySelector('strong')).toHaveTextContent('Note:');
    expect(container).toHaveTextContent('Note: details here');
    expect(container.querySelector('svg')).toBeInTheDocument();
  });

  it.each(['info', 'warning', 'error', 'success'] as const)('renders the %s variant', (variant) => {
    const { container } = render(
      <AlertBox variant={variant} title="t">
        body
      </AlertBox>
    );
    expect(container).toHaveTextContent('t body');
  });

  /**
   * The body is the help-text size of a form by default, `text-xs`, the size of a `FormField`
   * label, and the result panel's body role, `text-12`, when it stands in that panel.
   */
  it('sets its body at the form size, or at the panel size when asked', () => {
    const tokens = (node: ChildNode | null) => (node as HTMLElement).className.split(/\s+/);
    const form = render(<AlertBox>a</AlertBox>);
    expect(tokens(form.container.firstChild)).toContain('text-xs');
    form.unmount();
    const panel = render(<AlertBox size="panel">a</AlertBox>);
    expect(tokens(panel.container.firstChild)).toContain('text-12');
    expect(tokens(panel.container.firstChild)).not.toContain('text-xs');
  });
});
