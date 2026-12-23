/** What the grid asks of a row or a cell of the shown result: its mark, and what it may change. */

import {
  COLUMN_EDIT_REFUSAL_TEXT,
  type PgEditValue
} from '@shared/providers/postgresql/postgresqlEdit';
import { rowRefusalOf } from '../providerMutationDraft';
import type { ProviderDirect } from '../providerQuery.direct';
import type { ProviderMutation } from '../providerQuery.mutation';
import type { CellMark } from './providerQuery.cellEdit';
import { columnHasDefault } from './providerQuery.cellOpening';

export function createCellMarks({
  mutation,
  direct
}: {
  mutation: Pick<
    ProviderMutation,
    'stale' | 'facts' | 'draft' | 'held' | 'conflictToken' | 'gridEdits'
  >;
  direct?: Pick<ProviderDirect, 'writing'>;
}) {
  return {
    /** The staged value of a cell, tracked; undefined when nothing is staged. */
    stagedOf(rowIndex: number, columnId: string): PgEditValue | undefined {
      const facts = mutation.facts.value;
      if (facts === null || !facts.editable) return undefined;
      const token = facts.rowTokens[rowIndex];
      return token === undefined
        ? undefined
        : mutation.draft.value.updates.get(token)?.get(columnId);
    },
    /** What the grid draws on a cell of the row at `rowIndex`. */
    markOf(rowIndex: number, columnId: string): CellMark {
      const facts = mutation.facts.peek();
      if (facts === null || !facts.editable) return { deleted: false };
      const token = facts.rowTokens[rowIndex];
      const draft = mutation.draft.peek();
      const committed = mutation.held.peek();
      const deleted =
        token !== undefined && (draft.deletes.has(token) || committed?.deletes.has(token) === true);
      const staged = token === undefined ? undefined : draft.updates.get(token)?.get(columnId);
      const held =
        token === undefined || staged ? undefined : committed?.updates.get(token)?.get(columnId);
      const column = facts.columns.find((c) => c.columnId === columnId);
      const conflict = token !== undefined && mutation.conflictToken.peek() === token;
      const writing = (staged !== undefined || deleted) && direct?.writing.peek() === true;
      const rowRefusal = token === undefined ? null : rowRefusalOf(facts, token);
      const readOnly =
        rowRefusal ?? (column?.refusal ? COLUMN_EDIT_REFUSAL_TEXT[column.refusal] : null);
      return {
        deleted,
        ...(conflict ? { conflict } : {}),
        ...(staged ? { staged } : {}),
        ...(writing ? { writing } : {}),
        ...(held ? { held } : {}),
        ...(readOnly !== null ? { readOnly } : {}),
        ...(rowRefusal !== null ? { rowReadOnly: true } : {})
      };
    },
    /** Why the row at `rowIndex` stages no change, or null: Delete Row's reason. */
    rowRefusal(rowIndex: number): string | null {
      const facts = mutation.facts.peek();
      const token = facts?.editable ? facts.rowTokens[rowIndex] : undefined;
      return facts?.editable && token !== undefined ? rowRefusalOf(facts, token) : null;
    },
    /** Whether the cell's column has a default the draft may set. */
    hasDefault(columnId: string): boolean {
      const facts = mutation.facts.peek();
      if (!facts?.editable || !mutation.gridEdits.peek().updateDefault) return false;
      return columnHasDefault(facts, columnId);
    },
    /** Whether Add row can open: an editable, current result whose descriptor allows a row. */
    canAddRow(): boolean {
      const facts = mutation.facts.peek();
      return !mutation.stale.peek() && !!facts?.editable && facts.insert.refusal === null;
    },
    /** Whether a cell opens the editor: an editable result and an editable column. */
    canEdit(columnId: string): boolean {
      const facts = mutation.facts.peek();
      if (mutation.stale.peek() || facts === null || !facts.editable) return false;
      return facts.columns.some((c) => c.columnId === columnId && c.refusal === null);
    },
    /** The row tokens of rows by their index in the result; a row with no token is left out. */
    tokensOf(rowIndexes: readonly number[]): string[] {
      const facts = mutation.facts.peek();
      if (facts === null || !facts.editable) return [];
      return rowIndexes.flatMap((i) =>
        facts.rowTokens[i] === undefined ? [] : [facts.rowTokens[i]!]
      );
    }
  };
}
