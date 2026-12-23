import { useAnchorRect } from '@renderer/results/grid/anchoredEditor/useAnchorRect';
import { act, render } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The anchor's measure follows a scroll anywhere in the grid: an expanded object's panel scrolls
 * on its own inside the grid, and its node moves with it.
 */

function Probe({ find }: { find: () => Element | null }) {
  const host = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  useAnchorRect({ hostRef: host, scrollerRef: scroller, layerRef: layer, findAnchor: find });
  return (
    <div ref={host}>
      <div ref={scroller} data-testid="scroller">
        <div data-testid="panel" className="tv-nested-viewer-content">
          <div data-node-path="a.b">node</div>
        </div>
      </div>
      <div ref={layer} />
    </div>
  );
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

describe('useAnchorRect', () => {
  it('a scroll inside the expanded panel measures the anchor again', async () => {
    // A scroll does not bubble, so a listener on the grid alone would miss the panel's own scroll.
    const find = vi.fn(() => document.querySelector('[data-node-path="a.b"]'));
    const { getByTestId } = render(<Probe find={find} />);
    const before = find.mock.calls.length;
    await act(async () => {
      getByTestId('panel').dispatchEvent(new Event('scroll'));
      await nextFrame();
    });
    expect(find.mock.calls.length).toBeGreaterThan(before);
  });
});
