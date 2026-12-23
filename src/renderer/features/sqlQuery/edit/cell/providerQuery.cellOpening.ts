/** What editor a cell of the SQL grid opens with, or why it cannot be edited. */

import type { ReadSignal } from '@kontsedal/olas-core';
import {
  COLUMN_EDIT_REFUSAL_TEXT,
  RESULT_EDIT_REFUSAL_TEXT
} from '@shared/providers/postgresql/postgresqlEdit';
import { isBytesCell, type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import {
  BYTES_VALUE_TEXT,
  CUT_VALUE_TEXT,
  type EditableResult,
  rowRefusalOf
} from '../providerMutationDraft';
import { type ProviderDirect, WRITING_TEXT } from '../providerQuery.direct';
import { inputTypeOf, needsArea } from '../providerQuery.editOrder';
import { booleanWriteOf, choiceTakes, type SqlEditKind, truthy } from '../providerQuery.editValue';
import { type ProviderMutation, STALE_DRAFT_TEXT } from '../providerQuery.mutation';
import type { CellEdit } from './providerQuery.cellEdit';

/** Every line break of `text` is CRLF, with no lone CR or LF. */
const allCrlf = (text: string) => /\r\n/.test(text) && !/\r(?!\n)|(?<!\r)\n/.test(text);

/** The column's own default fact, which an UPDATE-only login also has. */
export function columnHasDefault(facts: EditableResult, columnId: string): boolean {
  const column = facts.columns.find((c) => c.columnId === columnId);
  if (column?.hasDefault !== undefined) return column.hasDefault;
  return facts.insert.fields.some((f) => f.columnId === columnId && f.hasDefault);
}

export function createCellOpening(inputs: {
  mutation: Pick<ProviderMutation, 'stale' | 'facts' | 'draft' | 'gridEdits'>;
  result: ReadSignal<SqlResult | null>;
  direct?: Pick<ProviderDirect, 'blocked'>;
}) {
  const { mutation, direct } = inputs;

  const columnOf = (columnId: string) =>
    tabularOf(inputs.result.peek())?.columns.find((c) => c.id === columnId);

  /** The facts of an editable result, or why the result stages nothing. */
  function editableFacts(): { ok: true; facts: EditableResult } | { ok: false; reason: string } {
    if (mutation.stale.peek()) return { ok: false, reason: STALE_DRAFT_TEXT };
    const facts = mutation.facts.peek();
    if (facts === null) return { ok: false, reason: 'The result is still loading its edit facts.' };
    if (!facts.editable) return { ok: false, reason: RESULT_EDIT_REFUSAL_TEXT[facts.refusal] };
    return { ok: true, facts };
  }

  /** The edit a cell would open, or why it cannot: the editor and the menus share the check. */
  function editOf(rowIndex: number, columnId: string): CellEdit | string {
    if (direct?.blocked.peek()) return WRITING_TEXT;
    const allowed = editableFacts();
    if (!allowed.ok) return allowed.reason;
    const { facts } = allowed;
    const editColumn = facts.columns.find((c) => c.columnId === columnId);
    const rowToken = facts.rowTokens[rowIndex];
    if (!editColumn || rowToken === undefined) return 'This cell is not in the result.';
    const rowRefusal = rowRefusalOf(facts, rowToken);
    if (rowRefusal !== null) return rowRefusal;
    if (editColumn.refusal !== null) return COLUMN_EDIT_REFUSAL_TEXT[editColumn.refusal];
    if (mutation.draft.peek().deletes.has(rowToken)) {
      return 'The row is marked for deletion. Undo the deletion first.';
    }
    const column = columnOf(columnId);
    const write = booleanWriteOf(
      inputTypeOf(editColumn),
      mutation.gridEdits.peek().booleans,
      column?.typeOid
    );
    const isJson = column?.category === 'json';
    // ClickHouse takes DEFAULT only in a new row: its update offers none.
    const hasDefault = mutation.gridEdits.peek().updateDefault && columnHasDefault(facts, columnId);
    // NOT NULL with no default is a required field of the insert descriptor.
    const nullable = !facts.insert.fields.some((f) => f.columnId === columnId && f.required);
    const staged = mutation.draft.peek().updates.get(rowToken)?.get(columnId);
    let kind: SqlEditKind;
    let text = '';
    if (staged) {
      kind = staged.kind;
      text = staged.kind === 'value' ? staged.text : '';
    } else {
      const cell = tabularOf(inputs.result.peek())?.rows[rowIndex]?.[
        tabularOf(inputs.result.peek())!.columns.findIndex((c) => c.id === columnId)
      ];
      if (isBytesCell(cell)) return BYTES_VALUE_TEXT;
      if (cell !== null && typeof cell === 'object') return CUT_VALUE_TEXT;
      kind = cell === null || cell === undefined ? 'null' : 'value';
      text = typeof cell === 'string' ? cell : '';
    }
    // A SQLite BOOL cell that holds another value than 0 or 1 edits as text (no value changes).
    const isBoolean = write !== null && (kind !== 'value' || choiceTakes(write, text));
    if (isBoolean && kind === 'value') kind = 'boolean';
    const open = {
      rowIndex,
      rowToken,
      columnId,
      label: `${editColumn.name} · ${editColumn.type}`,
      type: editColumn.type,
      ...(editColumn.baseType ? { baseType: editColumn.baseType } : {}),
      ...(editColumn.enumLabels ? { enumLabels: editColumn.enumLabels } : {}),
      kind,
      text: kind === 'boolean' ? (truthy(text) ? 'true' : 'false') : text,
      isBoolean,
      ...(isBoolean && write === 'bits' ? { bits: true as const } : {}),
      isJson,
      hasDefault,
      nullable,
      expanded: needsArea(text),
      ...(allCrlf(text) ? { crlf: true as const } : {})
    };
    return { ...open, caret: 'select' };
  }

  return { editableFacts, editOf };
}
