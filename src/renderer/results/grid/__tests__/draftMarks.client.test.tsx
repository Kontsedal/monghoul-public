/**
 * The staged edits' marks on MongoDB's three views, and the shared title (`draftMarks.ts`): a
 * staged cell, field or node is tinted with its title, every cell of a document marked for
 * deletion is struck, a conflict draws its line, and a mark change repaints a memoized row. The
 * SQL grid's titles keep their words.
 */
import {
  CONFLICT_CELL,
  DELETED_CELL,
  editTitle,
  STAGED_CELL
} from '@renderer/results/grid/draftMarks';
import type { DocumentDraftMark } from '@renderer/results/values/mongoDraftMarks';
import { NestedDataViewer } from '@renderer/results/views/tableView/nestedDataViewer';
import { VirtualRow } from '@renderer/results/views/tableView/virtualRow';
import { TreeRow, type TreeRowProps } from '@renderer/results/views/treeView/treeRow';
import type { FlatRow } from '@renderer/results/views/treeView/treeView.types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const firstClass = (classes: string) => classes.split(' ')[0]!;

const mark = (over: Partial<DocumentDraftMark> = {}): DocumentDraftMark => ({
  deleted: false,
  conflict: false,
  paths: new Set(['meta.tier']),
  columns: new Set(['meta']),
  ...over
});

const DOC = { _id: 'a', name: 'Alice', meta: { tier: 'silver' } };

const rowProps = {
  document: DOC as Record<string, unknown>,
  columns: ['name', 'meta'],
  index: 0,
  displayIndex: 0,
  columnWidths: new Map<string, number>(),
  numericColumns: new Set<string>(),
  pinnedLeftOffsets: new Map<string, number>(),
  lastPinnedColumn: null,
  isSmall: false
};

const cellOf = (container: HTMLElement, column: string) =>
  container.querySelector<HTMLElement>(`[data-column="${column}"]`)!;

describe('editTitle', () => {
  it("keeps SQL's words for a row", () => {
    expect(editTitle(undefined, { conflict: true })).toBe(
      'Another session changed this row, so the changes were rolled back.'
    );
    expect(editTitle(undefined, { deleted: true, writing: true })).toBe(
      'This row is being deleted.'
    );
  });

  it("says document for MongoDB, with no rollback, which MongoDB's apply has not", () => {
    expect(editTitle('String', { conflict: true }, 'document')).toBe(
      'String\nAnother client changed this document, or it is gone, so its change was not applied.'
    );
    expect(editTitle(undefined, { deleted: true }, 'document')).toBe('Marked for deletion.');
  });
});

describe('the table row', () => {
  it('tints the cell of a staged path and titles it', () => {
    const { container } = render(<VirtualRow {...rowProps} draftMark={mark()} />);
    expect(cellOf(container, 'meta').className).toContain(firstClass(STAGED_CELL));
    expect(cellOf(container, 'meta').title).toContain('Staged change.');
    expect(cellOf(container, 'name').className).not.toContain(firstClass(STAGED_CELL));
  });

  it('strikes every cell of a deleted document and lines a conflict', () => {
    const { container } = render(
      <VirtualRow {...rowProps} draftMark={mark({ deleted: true, conflict: true })} />
    );
    for (const column of ['name', 'meta']) {
      expect(cellOf(container, column).className).toContain(firstClass(DELETED_CELL));
      expect(cellOf(container, column).className).toContain(firstClass(CONFLICT_CELL));
    }
    expect(cellOf(container, 'name').title).toContain('Marked for deletion.');
  });

  it('a new mark repaints the memoized row; no mark draws none', () => {
    const { container, rerender } = render(<VirtualRow {...rowProps} />);
    expect(cellOf(container, 'meta').className).not.toContain(firstClass(STAGED_CELL));
    rerender(<VirtualRow {...rowProps} draftMark={mark()} />);
    expect(cellOf(container, 'meta').className).toContain(firstClass(STAGED_CELL));
  });
});

const treeRow = (over: Partial<FlatRow>): FlatRow => ({
  id: 'r',
  kind: 'field',
  level: 1,
  keyName: 'tier',
  value: 'silver',
  path: 'doc[0].meta.tier',
  expandable: false,
  expanded: false,
  documentIndex: 0,
  document: DOC,
  highlighted: false,
  dimmed: false,
  ...over
});

const treeProps: Omit<TreeRowProps, 'row'> = {
  isFocused: false,
  isCurrentMatch: false,
  keyColWidth: 200,
  isEditable: true,
  rowIndex: 0,
  searchTerm: '',
  onToggle: () => {},
  onClick: () => {},
  onContextMenu: () => {}
};

/** The tree row's value cell, which a staged field tints. */
const valueCell = () => screen.getByRole('row').querySelector<HTMLElement>('[data-tree-value]')!;

describe('the tree row', () => {
  it('tints a staged field and its parent, not a sibling', () => {
    const { rerender } = render(<TreeRow row={treeRow({})} {...treeProps} draftMark={mark()} />);
    expect(valueCell().className).toContain(firstClass(STAGED_CELL));
    expect(screen.getByRole('row').title).toContain('Staged change.');
    rerender(
      <TreeRow
        row={treeRow({ id: 'm', path: 'doc[0].meta', expandable: true, value: DOC.meta })}
        {...treeProps}
        draftMark={mark()}
      />
    );
    expect(valueCell().className).toContain(firstClass(STAGED_CELL));
    rerender(
      <TreeRow
        row={treeRow({ id: 'n', path: 'doc[0].name', value: 'Alice' })}
        {...treeProps}
        draftMark={mark()}
      />
    );
    expect(valueCell().className).not.toContain(firstClass(STAGED_CELL));
  });

  it("strikes a deleted document's rows and lines the header of a conflict", () => {
    const deleted = mark({ deleted: true, conflict: true, paths: new Set(), columns: new Set() });
    const { rerender } = render(<TreeRow row={treeRow({})} {...treeProps} draftMark={deleted} />);
    expect(screen.getByRole('row').className).toContain(firstClass(DELETED_CELL));
    expect(screen.getByRole('row').className).not.toContain(firstClass(CONFLICT_CELL));
    rerender(
      <TreeRow
        row={treeRow({ id: 'h', kind: 'document-header', path: 'doc[0]', expandable: true })}
        {...treeProps}
        draftMark={deleted}
      />
    );
    expect(screen.getByRole('row').className).toContain(firstClass(CONFLICT_CELL));
  });
});

describe('the nested viewer', () => {
  it('tints a staged node by its path, and strikes a deleted document', () => {
    const { container, rerender } = render(
      <NestedDataViewer
        value={DOC.meta}
        field="meta"
        rowIndex={0}
        document={DOC}
        draftMark={mark()}
      />
    );
    const tier = container.querySelector<HTMLElement>('[data-node-path="meta.tier"]')!;
    expect(tier.className).toContain(firstClass(STAGED_CELL));
    rerender(
      <NestedDataViewer
        value={DOC.meta}
        field="meta"
        rowIndex={0}
        document={DOC}
        draftMark={mark({ deleted: true })}
      />
    );
    expect(container.querySelector('.tv-nested-viewer-content')?.className).toContain(
      firstClass(DELETED_CELL)
    );
  });
});
