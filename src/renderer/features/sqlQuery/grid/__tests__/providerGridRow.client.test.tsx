import type { CellMark, ProviderEdit } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import { SqlGridRow, type SqlGridRowProps } from '@renderer/features/sqlQuery/grid/providerGridRow';
import type { GridRowProps } from '@renderer/results/grid/gridRow';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The SQL grid's memoized row: the same props draw nothing again, a changed prop draws the row, and
 * the marks, which the row reads untracked, draw again with the `marks` token.
 */

const draws = vi.hoisted(() => ({ count: 0 }));
vi.mock('@renderer/results/grid/gridRow', () => ({
  GridRow: (props: GridRowProps) => {
    draws.count++;
    return (
      <div>
        {props.columns.map((id) => (
          <span key={id} data-testid={props.cellMeta?.(id).attrs?.['data-testid'] ?? id}>
            {props.renderCell(id)}
          </span>
        ))}
      </div>
    );
  }
}));

const COLUMN = {
  id: 'c0',
  ordinal: 0,
  name: 'note',
  typeOid: 25,
  typeName: 'text',
  format: 'postgres-text',
  category: 'text'
} as SqlColumn;

function base(markOf: () => CellMark): SqlGridRowProps {
  const noop = () => {};
  return {
    row: ['read'],
    rowIndex: 0,
    displayIndex: 0,
    columns: ['c0'],
    columnWidths: new Map(),
    numericColumns: new Set(),
    pinnedLeftOffsets: new Map(),
    lastPinnedColumn: null,
    isSmall: false,
    isSelected: false,
    focusedCol: null,
    isDimmed: false,
    matchingCols: undefined,
    checkboxTabStop: false,
    search: '',
    columnById: new Map([['c0', COLUMN]]),
    labelById: new Map([['c0', { name: 'note', ordinal: null }]]),
    looks: new Map(),
    ordinalById: new Map([['c0', 0]]),
    jsonCells: new Map(),
    keyValueOf: () => undefined,
    marks: {},
    editing: null,
    grid: {} as never,
    menus: {} as never,
    edit: { markOf } as unknown as ProviderEdit,
    operationId: 'op',
    setFocusedCell: noop,
    toggleExpansion: noop,
    onHover: noop,
    dismissHover: noop,
    openMenu: noop,
    onRowGesture: () => false,
    onCheckboxClick: noop,
    onCheckboxFocus: noop
  };
}

describe('SqlGridRow', () => {
  it('draws again only for a changed prop; the marks draw again with the marks token', () => {
    let mark: CellMark = { deleted: false };
    const props = base(() => mark);
    const { rerender } = render(<SqlGridRow {...props} />);
    expect(screen.getByText('read')).toBeInTheDocument();
    const start = draws.count;
    // The same props, as when another row takes the focus or the virtualizer moves.
    rerender(<SqlGridRow {...props} />);
    expect(draws.count).toBe(start);
    rerender(<SqlGridRow {...props} focusedCol={0} />);
    expect(draws.count).toBe(start + 1);
    // A staged value is read untracked: the row shows it once the token is new.
    mark = { deleted: false, staged: { kind: 'value', text: 'staged' } };
    rerender(<SqlGridRow {...props} focusedCol={0} marks={{}} />);
    expect(screen.getByText('staged')).toBeInTheDocument();
  });
});
