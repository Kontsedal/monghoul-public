/**
 * The value inspector of a PostgreSQL result cell: the column's name with the grid's `#n` for a
 * repeated name, its type name and OID, the exact text, the value's size, and whether the value
 * was cut. A `bytea`'s size is its bytes, not its hex text. Copy value copies the exact text; a
 * cut value offers only Copy prefix, so a copy never passes for the whole value. It opens from
 * the menu's Inspect Value. A double-click on a cell that cannot be edited warns and opens nothing.
 */
import { defineController } from '@kontsedal/olas-core';
import { cellText } from '@renderer/features/sqlQuery/grid/providerGrid';
import {
  isBytesCell,
  isCutCell,
  type SqlCell,
  type SqlColumn,
  sqlValueBytes
} from '@shared/providers/sql/sqlResult';

export interface PostgresqlValueInspectorProps {
  column: SqlColumn;
  cell: SqlCell;
  /** The row's 1-based number in the loaded rows. */
  rowNumber?: number;
  /** The `#n` the grid's header shows for a name the result repeats (`headerLabels`). */
  ordinal?: number;
  /** From the modal system's context. */
  modalId: string;
}

export const postgresqlValueInspectorController = defineController(
  (ctx, props: PostgresqlValueInspectorProps) => {
    const cell = props.cell;
    const truncated = isCutCell(cell);
    return {
      column: props.column,
      /** The column's name as the grid's header shows it: `id #2` for the second `id`. */
      columnLabel:
        props.ordinal === undefined ? props.column.name : `${props.column.name} #${props.ordinal}`,
      rowNumber: props.rowNumber,
      isNull: cell === null,
      truncated,
      /** Bytes that are not UTF-8 text, shown as hex. */
      binary: isBytesCell(cell),
      /** The exact text, or a cut value's prefix; `null` for SQL NULL. */
      text: cellText(cell),
      bytes: sqlValueBytes(props.column, cell),
      /** Copy value, or Copy prefix for a cut value. Nothing for NULL. */
      copy(): void {
        const text = cellText(cell);
        if (text === null) return;
        void ctx.deps.clipboard
          .writeText(text)
          .then(() => {
            const done = truncated ? 'Prefix copied' : 'Copied to clipboard';
            // Text cannot tell those bytes from the text \x....
            if (isBytesCell(cell)) {
              ctx.deps.toast.success(done, {
                detail:
                  'The value is bytes that are not UTF-8 text: the copy writes \\x and their hex.'
              });
            } else ctx.deps.toast.success(done);
          })
          .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
      },
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
