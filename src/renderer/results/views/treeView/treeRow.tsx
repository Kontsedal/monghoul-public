import {
  CONFLICT_CELL,
  DELETED_CELL,
  editTitle,
  STAGED_CELL
} from '@renderer/results/grid/draftMarks';
import { referencePath } from '@renderer/results/resultViewer.references';
import {
  formatDisplayValue,
  formatInlineJSON,
  getTypeName,
  TypeBadge
} from '@renderer/results/values/extendedJSONDisplay';
import { getRawValue } from '@renderer/results/values/extendedJSONValues';
import { type DocumentDraftMark, fieldStaged } from '@renderer/results/values/mongoDraftMarks';
import type { ContextData, FlatRow } from '@renderer/results/views/treeView/treeView.types';
import { useDateDisplayFormat } from '@renderer/utils/dateDisplayFormat';
import type React from 'react';
import { memo, useCallback } from 'react';
import { MdCheck, MdChevronRight, MdExpandMore } from 'react-icons/md';
import { ReferenceCellLink } from '../../components/references/referenceLinks';
import { ROW_HEIGHT, SELECT_COL_WIDTH } from './constants';
import { HighlightText, HighlightValue } from './treeHighlight';
import { TypeColumnCell } from './typeColumn';

export interface TreeRowProps {
  row: FlatRow;
  isFocused: boolean;
  isCurrentMatch: boolean;
  keyColWidth: number;
  hideType?: boolean;
  indent?: number;
  onToggle: (path: string) => void;
  onClick: (index: number) => void;
  onDoubleClick?: (path: string, value: unknown) => void;
  onContextMenu: (e: React.MouseEvent, data: ContextData) => void;
  isEditable: boolean;
  rowIndex: number;
  searchTerm: string;
  /** True once at least one document is selected — reveals the checkbox gutter. */
  selectionMode?: boolean;
  /** True when this row's document is selected (only tinted on document headers). */
  isSelected?: boolean;
  /**
   * Ctrl/Cmd/Shift+click on the row. Returns true when the modifier click was a
   * selection gesture, in which case the row must not expand or take focus.
   */
  onSelectGesture?: (e: React.MouseEvent, documentIndex: number) => boolean;
  onCheckboxClick?: (documentIndex: number) => void;
  /** The staged edits' mark of the row's document: a staged field, a deletion, a conflict. */
  draftMark?: DocumentDraftMark | undefined;
}

// The virtualized tree row: toggle, key area, value column and type badge. Memoized with an
// explicit comparator that must list every prop the row reads (see the note on it).
/**
 * The full value for the `title` of a truncated cell: `getRawValue`, the same string the copy
 * action uses. Capped at 600 characters, because a document can be megabytes.
 */
const TOOLTIP_CHARS = 600;
const fullValueTooltip = (value: unknown): string => {
  const raw = getRawValue(value);
  return raw.length > TOOLTIP_CHARS ? `${raw.slice(0, TOOLTIP_CHARS)}…` : raw;
};

export const TreeRow = memo(
  ({
    row,
    isFocused,
    isCurrentMatch,
    keyColWidth,
    hideType,
    indent = 16,
    onToggle,
    onClick,
    onDoubleClick,
    onContextMenu,
    isEditable,
    rowIndex,
    searchTerm,
    selectionMode = false,
    isSelected = false,
    onSelectGesture,
    onCheckboxClick,
    draftMark
  }: TreeRowProps) => {
    // Subscribe to date display format so this row re-renders past memo when changed
    useDateDisplayFormat();

    // Modifier clicks select the row's document instead of expanding it. Handled
    // on click rather than mousedown because the toggle target is this same
    // element — preventDefault on mousedown wouldn't suppress the click.
    const handleClick = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        if (onSelectGesture?.(e, row.documentIndex)) return;
        onClick(rowIndex);
        if (row.expandable) {
          onToggle(row.path);
        }
      },
      [onSelectGesture, row.documentIndex, onClick, rowIndex, row.expandable, row.path, onToggle]
    );

    // Shift+click would otherwise select text across the rows in between.
    const handleMouseDown = useCallback((e: React.MouseEvent) => {
      if (e.shiftKey) e.preventDefault();
    }, []);

    const handleCheckboxClick = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        onCheckboxClick?.(row.documentIndex);
      },
      [onCheckboxClick, row.documentIndex]
    );

    const handleDoubleClick = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        if (onDoubleClick && isEditable && !row.expandable && row.kind === 'field') {
          onDoubleClick(row.path, row.value);
        }
      },
      [onDoubleClick, isEditable, row.expandable, row.kind, row.path, row.value]
    );

    const handleCtxMenu = useCallback(
      (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (row.kind === 'document-header') {
          onContextMenu(e, {
            type: 'document',
            documentIndex: row.documentIndex,
            document: row.document
          });
        } else {
          onContextMenu(e, {
            type: 'field',
            keyName: row.keyName,
            value: row.value,
            path: row.path,
            documentIndex: row.documentIndex,
            document: row.document
          });
        }
      },
      [onContextMenu, row]
    );

    const isDocHeader = row.kind === 'document-header';
    const typeName = isDocHeader ? 'Object' : getTypeName(row.value);
    // The staged edits' marks (`draftMarks.ts`): a field that holds a staged change, every
    // row of a document marked for deletion, and the header of a document the apply did not write.
    const mark = draftMark && {
      staged: !isDocHeader && fieldStaged(draftMark, row.path),
      deleted: draftMark.deleted,
      conflict: isDocHeader && draftMark.conflict
    };

    const rowClasses = [
      'tree-row',
      isFocused && 'tree-row--focused',
      isDocHeader && 'tree-row--doc-header',
      isDocHeader && isSelected && 'tree-row--selected',
      !isDocHeader && rowIndex % 2 === 0 && 'tree-row--alt',
      isCurrentMatch && 'tree-row--current-match',
      !isCurrentMatch && row.highlighted && 'tree-row--match',
      row.dimmed && 'tree-row--dimmed',
      mark?.deleted && DELETED_CELL,
      mark?.conflict && CONFLICT_CELL,
      row.expandable
        ? 'cursor-pointer'
        : !row.expandable && isEditable && row.kind === 'field'
          ? 'cursor-pointer'
          : ''
    ]
      .filter(Boolean)
      .join(' ');

    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: the treegrid container owns the keyboard (treeView.view.tsx role="treegrid"); rows are moved through with the arrows and never focused themselves.
      // biome-ignore lint/a11y/useSemanticElements: role=row inside role=treegrid; the rule wants <tr>, which needs a <table> this virtualized list does not have.
      <div
        role="row"
        data-testid="tree-row"
        // The row's own path, so a caller can address one field rather than an index into a
        // virtualized list whose rows move when anything above them expands. The table grid
        // already carries `data-column` for the same reason.
        data-path={row.path}
        // The focused row owns the menu Shift+F10 and the Menu key open: the treegrid holds the
        // focus, and the key sends the row its `contextmenu`.
        data-menu-key-target={isFocused ? '' : undefined}
        className={rowClasses}
        style={{ height: ROW_HEIGHT }}
        title={editTitle(
          isEditable && row.kind === 'field' && !row.expandable
            ? 'Double-click to edit'
            : undefined,
          mark,
          'document'
        )}
        onClick={handleClick}
        onMouseDown={handleMouseDown}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleCtxMenu}
        tabIndex={-1}
      >
        {/* Checkbox gutter — only while selecting. Empty on field rows so the
            key column stays aligned with the document headers above it. */}
        {selectionMode && (
          <div
            className="shrink-0 flex items-center justify-center"
            style={{ width: SELECT_COL_WIDTH }}
          >
            {isDocHeader && (
              // A real <button> rather than a `div role="checkbox"`: a div's onClick is
              // mouse-only, and a toggle button says the same thing with `aria-pressed` while
              // getting Enter and Space from the platform.
              <button
                type="button"
                aria-pressed={isSelected}
                aria-label={`Select document ${row.documentIndex + 1}`}
                tabIndex={-1}
                className={`tree-select-box${isSelected ? ' tree-select-box--checked' : ''}`}
                onClick={handleCheckboxClick}
              >
                {isSelected && <MdCheck size={11} className="text-primary" />}
              </button>
            )}
          </div>
        )}

        {/* Key area — fixed width from left edge, contains indent + toggle + key text */}
        <div
          className="shrink-0 flex items-center overflow-hidden"
          style={{
            width: keyColWidth,
            paddingLeft: isDocHeader ? 4 : row.level * indent + 4,
            borderRight: '1px solid var(--color-border)'
          }}
        >
          {/* Toggle — decoration. The row itself is what expands, so this is just the chevron,
              not a control. */}
          <div
            aria-hidden="true"
            className={`tree-toggle ${row.expandable ? 'tree-toggle--active' : ''}`}
          >
            {row.expandable &&
              (row.expanded ? (
                <MdExpandMore
                  className={`tree-toggle__icon ${isDocHeader ? 'tree-toggle__icon--primary' : ''}`}
                />
              ) : (
                <MdChevronRight
                  className={`tree-toggle__icon ${isDocHeader ? 'tree-toggle__icon--primary' : ''}`}
                />
              ))}
          </div>

          {/* Key text */}
          <div className="py-1 pr-2 overflow-hidden flex-1 min-w-0">
            {isDocHeader ? (
              <span className="text-12" style={{ color: 'var(--color-primary)' }}>
                Document {row.documentIndex + 1}
              </span>
            ) : (
              <span
                className="font-medium text-12 truncate block"
                title={String(row.keyName)}
                style={{ color: 'var(--color-section-resultViewer-jsonKeyColor)' }}
              >
                {searchTerm ? (
                  <HighlightText text={String(row.keyName)} search={searchTerm} />
                ) : (
                  row.keyName
                )}
              </span>
            )}
          </div>
        </div>

        {/* Value column: the anchored editor's field covers it (`data-tree-value`) */}
        {/* A staged field tints its value cell: the row's own surface (`.tree-row` in
            `treeView.styles.ts`) paints over a class on the row. */}
        <div
          className={`flex-1 py-1 px-2 overflow-hidden min-w-0${mark?.staged ? ` ${STAGED_CELL}` : ''}`}
          data-tree-value
        >
          {isDocHeader ? (
            <div className="flex items-center gap-2 min-w-0 overflow-hidden">
              {/* The visible text is already a 100-char preview, so a title of the same string
                  would buy nothing — this one carries the document itself. */}
              <span className="text-11 truncate font-mono" title={fullValueTooltip(row.document)}>
                {formatInlineJSON(row.document, 100)}
              </span>
            </div>
          ) : (
            /*
              One branch: `HighlightValue` highlights INSIDE `formatDisplayValue`, so a leaf draws
              the same with or without a search and the search only adds marks.

              An expandable row still gets no marks, because its value column shows a preview of
              its children rather than a leaf, and `row.value` is not what is on screen there.
            */
            <div className="flex items-center min-w-0">
              <span className="text-12 truncate min-w-0" title={fullValueTooltip(row.value)}>
                {row.expandable ? (
                  formatDisplayValue(row.value)
                ) : (
                  <HighlightValue value={row.value} search={searchTerm} />
                )}
              </span>
              {/* A value the Database Map calls a reference opens what it names, as a table
                  cell's does. The row's path is the tree's (`doc[0].items[2].productId`), and
                  `referencePath` turns it into the map's (`items.productId`). */}
              {!row.expandable && row.kind === 'field' && (
                <ReferenceCellLink column={referencePath(row.path)} value={row.value} />
              )}
            </div>
          )}
        </div>

        {/* Type column */}
        {!hideType && (
          <TypeColumnCell className="py-1">
            <TypeBadge type={typeName} compact />
          </TypeColumnCell>
        )}
      </div>
    );
  },
  /**
   * An explicit comparator, so anything the row READS has to be listed here. A prop left off is
   * not a missed optimisation — it is a row rendering last render's value forever.
   *
   * `rowIndex` is the easy one to miss. It is not visible as a number anywhere, but it is what
   * the click reports as the row to focus and what the zebra stripe takes its parity from. A
   * row's index changes with NOTHING else changing whenever a node above it is expanded or
   * collapsed. Without it in the comparator the render is skipped, a click focuses whichever row
   * now sits at the old index, and the stripes below an odd-sized expansion stay inverted.
   */
  (prev, next) => {
    return (
      prev.row.id === next.row.id &&
      prev.rowIndex === next.rowIndex &&
      prev.row.expanded === next.row.expanded &&
      prev.row.value === next.row.value &&
      prev.row.highlighted === next.row.highlighted &&
      prev.row.dimmed === next.row.dimmed &&
      prev.isFocused === next.isFocused &&
      prev.isCurrentMatch === next.isCurrentMatch &&
      prev.keyColWidth === next.keyColWidth &&
      prev.hideType === next.hideType &&
      prev.indent === next.indent &&
      prev.isEditable === next.isEditable &&
      prev.searchTerm === next.searchTerm &&
      prev.selectionMode === next.selectionMode &&
      prev.isSelected === next.isSelected &&
      // A mark keeps its identity while its document's draft does not change (`mongoDraftMarks`).
      prev.draftMark === next.draftMark
    );
  }
);

TreeRow.displayName = 'TreeRow';
