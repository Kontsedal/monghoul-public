/** The rows the table draws: a page's documents, each with its expanded object, and their lookups. */
import { computed, type ReadSignal } from '@kontsedal/olas-core';
import type { RowEntry } from '../tableView.types';

export interface TableRowsInputs {
  /** The page's documents after the sort, each with its offset on the page. */
  sortedIndexedDocs: ReadSignal<{ doc: Record<string, unknown>; pageOffset: number }[]>;
  startIndex: ReadSignal<number>;
  expandedRows: ReadSignal<Map<number, { column: string; value: unknown }>>;
}

export function createTableRowEntries(inputs: TableRowsInputs) {
  const { sortedIndexedDocs, startIndex, expandedRows } = inputs;

  const rowEntries = computed<RowEntry[]>(() => {
    const entries: RowEntry[] = [];
    const si = startIndex.value;
    const expanded = expandedRows.value;
    const rows = sortedIndexedDocs.value;
    for (let i = 0; i < rows.length; i++) {
      const { doc, pageOffset } = rows[i]!;
      const originalIndex = si + pageOffset;
      const displayIndex = si + i;
      entries.push({ type: 'data', doc, originalIndex, displayIndex });
      const exp = expanded.get(originalIndex);
      if (exp) {
        entries.push({
          type: 'expanded',
          originalIndex,
          column: exp.column,
          value: doc[exp.column] ?? exp.value
        });
      }
    }
    return entries;
  });

  const displayToVirtualIndex = computed<Map<number, number>>(() => {
    const map = new Map<number, number>();
    const entries = rowEntries.value;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      if (entry.type === 'data') map.set(entry.displayIndex, i);
    }
    return map;
  });

  const displayToOriginalIndex = computed<Map<number, number>>(() => {
    const map = new Map<number, number>();
    for (const entry of rowEntries.value) {
      if (entry.type === 'data') map.set(entry.displayIndex, entry.originalIndex);
    }
    return map;
  });

  return { rowEntries, displayToVirtualIndex, displayToOriginalIndex };
}
