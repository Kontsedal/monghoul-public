import type { RowEntry } from '@renderer/results/views/tableView/tableView.types';
import { editedRowEntries } from '@renderer/results/views/tableView/useTableEditLayer';
import { describe, expect, it } from 'vitest';

/**
 * The MongoDB table keeps the edited document's entries drawn: its row, and the expanded object's
 * panel under it where a node edit is.
 */

const row = (originalIndex: number): RowEntry => ({
  type: 'data',
  doc: {},
  originalIndex,
  displayIndex: originalIndex
});
const ENTRIES: RowEntry[] = [
  row(50),
  row(51),
  { type: 'expanded', originalIndex: 51, column: 'meta', value: {} },
  row(52)
];

describe('editedRowEntries', () => {
  it('names the row and the open panel of the edited document', () => {
    expect(editedRowEntries(ENTRIES, 'doc[51].meta.tier')).toEqual([1, 2]);
    expect(editedRowEntries(ENTRIES, 'doc[52].name')).toEqual([3]);
  });

  it('names nothing with no edit, or for a document the page does not draw', () => {
    expect(editedRowEntries(ENTRIES, null)).toEqual([]);
    expect(editedRowEntries(ENTRIES, 'doc[7].name')).toEqual([]);
  });
});
