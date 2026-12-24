import { useGridColumns } from '@renderer/features/sqlQuery/grid/useGridColumns';
import { useGridMenu } from '@renderer/features/sqlQuery/grid/useGridMenu';
import { act, renderHook } from '@testing-library/react';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/results/components/references/referenceLinks', () => ({
  useReferenceMenu: () => ({}),
  referenceMenuSection: () => null
}));

/**
 * Two of the SQL grid's hooks without the grid: the column geometry the memoized rows take, and
 * the one context menu.
 */

const shown = [
  { id: 'a', ordinal: 0, name: 'a', category: 'integer' },
  { id: 'b', ordinal: 1, name: 'b', category: 'text' },
  { id: 'c', ordinal: 2, name: 'c', category: 'text' }
] as never[];

const signals = {
  headers: [] as never[],
  shown,
  pinned: ['a', 'b'],
  widths: { a: 50 } as Record<string, number>,
  entries: [
    { type: 'row', rowIndex: 4, offset: 0 },
    { type: 'expanded', rowIndex: 4, columnId: 'c', value: {} },
    { type: 'row', rowIndex: 2, offset: 1 }
  ] as never[],
  startIndex: 10,
  indexes: [4, 2],
  pageMatches: new Map([[1, new Set([0])]]) as never
};

describe('useGridColumns', () => {
  it('places the pinned columns after the row numbers, and maps the shown order', () => {
    const { result } = renderHook(() =>
      useGridColumns(signals, { payload: undefined, look: () => ({}) as never, isSmall: false })
    );
    const layout = result.current;
    expect([...layout.pinnedLeftOffsets]).toEqual([
      ['a', layout.idxWidth],
      ['b', layout.idxWidth + 50]
    ]);
    expect(layout.lastPinnedColumn).toBe('b');
    expect([...layout.numericColumns]).toEqual(['a']);
    expect([...layout.displayToOriginalIndex]).toEqual([
      [10, 4],
      [11, 2]
    ]);
    // The JSON panel between the rows counts in the virtual index.
    expect([...layout.displayToVirtualIndex]).toEqual([
      [10, 0],
      [11, 2]
    ]);
    expect(layout.matchingDisplayIndices).toEqual([11]);
    expect(layout.maxDisplayIndex).toBe(11);
  });

  it('keeps every map the rows take across a render with the same inputs', () => {
    const look = () => ({}) as never;
    const { result, rerender } = renderHook(() =>
      useGridColumns(signals, { payload: undefined, look, isSmall: false })
    );
    const first = result.current;
    rerender();
    for (const key of [
      'columns',
      'columnWidths',
      'columnById',
      'labelById',
      'looks',
      'numericColumns',
      'pinnedLeftOffsets'
    ] as const) {
      expect(result.current[key], key).toBe(first[key]);
    }
  });
});

describe('useGridMenu', () => {
  const click = { preventDefault: vi.fn(), clientX: 5, clientY: 6 } as unknown as React.MouseEvent;

  it('opens on a target at the pointer, and a new result closes it', () => {
    const { result, rerender } = renderHook(
      ({ operationId }) =>
        useGridMenu({
          operationId,
          signals: { rows: [], keyValueOf: () => null } as never,
          ordinalById: new Map()
        }),
      { initialProps: { operationId: 'op1' } }
    );
    act(() => result.current.headerMenu.open(click, { column: 'a' }));
    expect(result.current.menu).toEqual({
      target: { kind: 'header', operationId: 'op1', columnId: 'a' },
      position: { x: 5, y: 6 }
    });
    rerender({ operationId: 'op2' });
    expect(result.current.menu).toBeNull();
  });
});
