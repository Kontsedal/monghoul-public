import {
  buildParentMap,
  buildScopeEndMap,
  computeStickyChain,
  StickyOverlay
} from '@renderer/results/views/treeView/treeStickyOverlay';
import type { FlatRow } from '@renderer/results/views/treeView/treeView.types';
import { fireEvent, render, screen } from '@testing-library/react';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

const row = (over: Partial<FlatRow>): FlatRow => ({
  id: 'x',
  kind: 'field',
  level: 0,
  keyName: 'k',
  value: 1,
  path: 'p',
  expandable: false,
  expanded: false,
  documentIndex: 0,
  document: {},
  highlighted: false,
  dimmed: false,
  ...over
});

// A doc header (level 0, expanded) with three level-1 fields under it.
const rows: FlatRow[] = [
  row({ id: 'd', kind: 'document-header', level: 0, expanded: true, documentIndex: 0 }),
  row({ id: 'a', level: 1, keyName: 'a' }),
  row({ id: 'b', level: 1, keyName: 'b' }),
  row({ id: 'c', level: 1, keyName: 'c' })
];

describe('buildParentMap', () => {
  it('maps each child index to its expanded ancestor', () => {
    const map = buildParentMap(rows);
    expect(map.get(1)).toBe(0);
    expect(map.get(2)).toBe(0);
    expect(map.get(3)).toBe(0);
    expect(map.has(0)).toBe(false); // the root header has no parent
  });
});

describe('buildScopeEndMap', () => {
  it('records where an expanded row subtree ends', () => {
    const map = buildScopeEndMap(rows);
    // header at 0 expands over the rest; nothing at level <= 0 follows, so scope
    // end is the row count.
    expect(map.get(0)).toBe(rows.length);
  });
});

describe('computeStickyChain', () => {
  const parentMap = buildParentMap(rows);
  const scopeEndMap = buildScopeEndMap(rows);

  it('is empty when scrolled to the top', () => {
    expect(computeStickyChain(0, rows, parentMap, scopeEndMap)).toEqual([]);
  });

  it('sticks the ancestor header once it scrolls above the viewport', () => {
    // ROW_HEIGHT is 24; scrollTop 30 => first visible row is index 1, whose
    // parent (index 0) has scrolled above.
    const chain = computeStickyChain(30, rows, parentMap, scopeEndMap);
    expect(chain).toEqual([{ rowIdx: 0, offset: 0 }]);
  });
});

describe('StickyOverlay', () => {
  it('renders nothing when there is no sticky chain', () => {
    const scrollRef = { current: { scrollTop: 0 } as HTMLDivElement };
    const { container } = render(
      <StickyOverlay
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        flatRows={rows}
        keyColWidth={200}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders the sticky ancestor header when scrolled', () => {
    const scrollRef = { current: { scrollTop: 30 } as HTMLDivElement };
    render(
      <StickyOverlay
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        flatRows={rows}
        keyColWidth={200}
      />
    );
    expect(screen.getByText(/Document 1/)).toBeInTheDocument();
  });

  /**
   * The pinned rows are ANCESTORS scrolled above the viewport; the rows underneath them are the
   * first VISIBLE ones. So an overlay that lets clicks through is not neutral: it sends every click
   * in the band to a row the user cannot see, focusing it and toggling it if it is expandable. Each
   * pinned row takes its own click and acts on the row it NAMES.
   */
  it('acts on the row it names rather than letting the click reach the row underneath', () => {
    const onHeaderClick = vi.fn();
    const scrollRef = { current: { scrollTop: 30 } as HTMLDivElement };
    render(
      <StickyOverlay
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        flatRows={rows}
        keyColWidth={200}
        onHeaderClick={onHeaderClick}
      />
    );

    fireEvent.click(screen.getByText(/Document 1/));

    expect(onHeaderClick).toHaveBeenCalledWith(0);
  });

  it('pins a real button, not a tab stop, inside an aria-hidden overlay', () => {
    // The overlay duplicates rows the treegrid already exposes, so it is hidden from assistive
    // tech — which means nothing in it may be tabbable. The wrapper stays pointer-transparent so
    // the gaps between pinned rows still pass clicks to the list; the row itself does not.
    const scrollRef = { current: { scrollTop: 30 } as HTMLDivElement };
    const { container } = render(
      <StickyOverlay
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        flatRows={rows}
        keyColWidth={200}
        onHeaderClick={vi.fn()}
      />
    );

    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect((container.firstElementChild as HTMLElement).style.pointerEvents).toBe('none');
    const stuck = container.querySelector('.tree-row') as HTMLElement;
    expect(stuck.tagName).toBe('BUTTON');
    expect(stuck).toHaveAttribute('tabindex', '-1');
    expect(stuck.style.pointerEvents).toBe('auto');
  });

  it('tints a stuck header whose document is selected', () => {
    const scrollRef = { current: { scrollTop: 30 } as HTMLDivElement };
    const { container, rerender } = render(
      <StickyOverlay
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        flatRows={rows}
        keyColWidth={200}
        selectionMode
        selectedDocs={new Set<number>()}
      />
    );
    const stuck = () => container.querySelector('.tree-row') as HTMLElement;
    expect(stuck().className).not.toContain('tree-row--selected');

    rerender(
      <StickyOverlay
        scrollRef={scrollRef as React.RefObject<HTMLDivElement | null>}
        flatRows={rows}
        keyColWidth={200}
        selectionMode
        selectedDocs={new Set([0])}
      />
    );
    expect(stuck().className).toContain('tree-row--selected');
    // The class supplies the tint, so the opaque inline default must step aside.
    expect(stuck().style.backgroundColor).toBe('');
  });
});
