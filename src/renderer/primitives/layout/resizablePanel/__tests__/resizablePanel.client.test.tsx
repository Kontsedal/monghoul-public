/**
 * The panel resize handle, which was the last primitive in the tree doing colour
 * in JavaScript: two `onMouseEnter`/`onMouseLeave` handlers writing
 * `style.backgroundColor`. The blocker on migrating it was an open question about
 * whether `react-resizable-panels@4`'s `Separator` forwards `className` at all,
 * so that is what the first case measures — the answer is what made the change
 * safe, and it is a third-party behaviour that a version bump could take away.
 */
import { ResizablePanelHandle } from '@renderer/primitives/layout/resizablePanel';
import { render } from '@testing-library/react';
import { Group, Panel } from 'react-resizable-panels';
import { describe, expect, it } from 'vitest';

function renderHandle(direction: 'horizontal' | 'vertical') {
  // `Separator` must be a direct DOM child of its `Group`, so the handle cannot be
  // rendered on its own — the library warns about exactly this arrangement.
  const { container } = render(
    <Group orientation={direction}>
      <Panel id="a">a</Panel>
      <ResizablePanelHandle direction={direction} />
      <Panel id="b">b</Panel>
    </Group>
  );
  const handle = container.querySelector('[data-separator]');
  if (!(handle instanceof HTMLElement)) throw new Error('no separator rendered');
  return handle;
}

describe('ResizablePanelHandle', () => {
  it('forwards its className to the separator element', () => {
    const handle = renderHandle('horizontal');

    expect(handle.className).toContain('bg-border');
    expect(handle.className).toContain('hover:bg-primary');
    expect(handle.className).toContain('transition-colors');
  });

  it('does no colour work in JavaScript', () => {
    const handle = renderHandle('horizontal');

    // The hover is a CSS utility now. An inline `background-color` here means the
    // JS handlers came back — and inline would win over the utility, so the hover
    // would silently stop working rather than look broken.
    expect(handle.style.backgroundColor).toBe('');
    expect(handle.getAttribute('style')).not.toContain('background');
  });

  it('keeps its 4px cross-axis size and its cursor per direction', () => {
    // Dimensions stay inline: `Separator` merges its own layout style into the same
    // attribute, and an inline width cannot be lost to one.
    const horizontal = renderHandle('horizontal');
    expect(horizontal.style.width).toBe('4px');
    expect(horizontal.style.height).toBe('');
    expect(horizontal.style.cursor).toBe('col-resize');

    const vertical = renderHandle('vertical');
    expect(vertical.style.height).toBe('4px');
    expect(vertical.style.width).toBe('');
    expect(vertical.style.cursor).toBe('row-resize');
  });
});
