import { signal } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { ReferenceLinksApi } from '@renderer/results/resultViewer.references';
import { useMemo } from 'react';
import { NO_KEY_VALUES } from './providerResultGrid.helpers';

/**
 * The SQL grid's reads of the grid controller, the draft's edit and the reference links, as the
 * plain values one render draws.
 */
export function useGridSignals(
  grid: ProviderGrid,
  edit: GridEdit | undefined,
  references: ReferenceLinksApi | undefined
) {
  const noMarks = useMemo(() => signal<null>(null), []);
  const draft = useValue(edit?.draft ?? noMarks);
  const facts = useValue(edit?.facts ?? noMarks);
  const conflict = useValue(edit?.conflictToken ?? noMarks);
  const held = useValue(edit?.held ?? noMarks);
  // The draft's marks redraw the rows as the draft changes: `marks` is the memoized rows' token
  // for them (`SqlGridRow`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the four are TRIGGERS: the token is new when any of them is, and the rows read them through `edit.markOf`.
  const marks = useMemo(() => ({}), [draft, facts, conflict, held]);
  const expansion = grid.expansion;
  return {
    marks,
    // The cell under edit carries the mark, also under a JSON node's edit.
    editing: useValue(edit?.active ?? noMarks),
    canDelete: useValue(edit?.canDelete ?? noMarks) === true,
    headers: useValue(grid.headers),
    shown: useValue(grid.displayColumns),
    pinned: useValue(grid.pinned),
    rows: useValue(grid.rows),
    rowOffset: useValue(grid.rowOffset),
    indexes: useValue(grid.pageIndexes),
    startIndex: useValue(grid.startIndex),
    page: useValue(grid.page),
    widths: useValue(grid.widths),
    sort: useValue(grid.sort),
    search: useValue(grid.search),
    searchInput: useValue(grid.searchInput),
    showSearch: useValue(grid.showSearch),
    matchCount: useValue(grid.matchCount),
    dimmed: useValue(grid.dimmed),
    pageMatches: useValue(grid.pageMatches),
    matchesBefore: useValue(grid.matchesBefore),
    selectedRows: useValue(grid.rowSelection.selected),
    selectionCount: useValue(grid.rowSelection.count),
    selectionAnchor: useValue(grid.rowSelection.anchor),
    expansion,
    entries: useValue(expansion.entries),
    jsonCells: useValue(expansion.jsonCells),
    expanded: useValue(expansion.expanded),
    expandedHeights: useValue(expansion.heights),
    keyValueOf: useValue(references?.keyValueOf ?? NO_KEY_VALUES)
  };
}

export type GridSignals = ReturnType<typeof useGridSignals>;
