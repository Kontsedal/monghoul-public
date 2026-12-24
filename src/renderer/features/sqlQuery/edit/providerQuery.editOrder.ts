/**
 * Which editor a SQL cell edit draws, and which cell Tab opens next.
 * - `editorFor` decides from the value and column, never the engine: JSON in a text box, a boolean
 *   choice, a calendar for a date or timestamp with a codec (domains included), enum labels, and a
 *   text box for text with a line break, over `AREA_TEXT_LIMIT`, or grown by the user (`expanded`:
 *   Alt+Enter, a multi-line paste); otherwise one line.
 * - `stepCell`: Tab and Shift+Tab stage the edit and open the next or previous editable cell on the
 *   row, then on the shown rows, skipping read-only columns, deleted rows and cut cells, and
 *   stopping at the ends.
 */
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import type { EditableResult } from './providerMutationDraft';
import { sqlDateCodecOf } from './sqlDateText';

/**
 * The editors of the anchored editor's layer: one line in the cell (`text`), a text box that
 * grows out of the cell (`area`), the true and false choice (`boolean`), the labels of an enum
 * (`enum`), the calendar (`date`), and the text box of a JSON value (`json`).
 */
export type EditorKind = 'text' | 'area' | 'boolean' | 'enum' | 'date' | 'json';

/** A text longer than this grows into the text box. */
export const AREA_TEXT_LIMIT = 200;

/** What `editorFor` reads of an edit. */
export interface EditorFacts {
  kind: string;
  type: string;
  /** A domain's base type: it picks the editor in place of `type`. */
  baseType?: string | undefined;
  text: string;
  isBoolean: boolean;
  isJson: boolean;
  enumLabels?: readonly string[] | undefined;
  /** The user grew the field, or the value had a line break: it stays a text box. */
  expanded?: boolean;
}

/** Whether a text needs the text box: a line break, or more than `AREA_TEXT_LIMIT` characters. */
export const needsArea = (text: string): boolean =>
  /[\r\n]/.test(text) || text.length > AREA_TEXT_LIMIT;

/**
 * The type that picks a value's input: a PostgreSQL domain's base type, else the type. The
 * label keeps the type, the domain's name.
 */
export const inputTypeOf = (of: { type: string; baseType?: string | undefined }): string =>
  of.baseType ?? of.type;

/** The editor a cell edit draws. A ClickHouse date opens the calendar too. */
export function editorFor(open: EditorFacts): EditorKind {
  if (open.isJson) return 'json';
  if (open.kind === 'boolean' || open.isBoolean) return 'boolean';
  if (sqlDateCodecOf(inputTypeOf(open)) !== null) return 'date';
  if (open.enumLabels && open.enumLabels.length > 0) return 'enum';
  return open.expanded || needsArea(open.text) ? 'area' : 'text';
}

/** Whether an editor is a text box, where Enter adds a line and Ctrl+Enter commits. */
export const isTextBox = (kind: EditorKind): boolean => kind === 'area' || kind === 'json';

/** What `stepCell` reads of the grid and the draft. */
export interface StepInputs {
  facts: EditableResult;
  /** The shown columns, in their order. */
  columnIds: readonly string[];
  /** The rows of the shown page, by their index in the result, in the shown order. */
  rows: readonly number[];
  deletes: ReadonlySet<string>;
  result: SqlResult | null;
}

/**
 * The editable cell after the open one (`step` 1) or before it (`step` -1), in the shown order:
 * on its row, then on the next or the previous rows shown. It passes a read-only column, a row
 * marked for deletion and a cut cell, and it is null past the first or the last cell.
 */
export function stepCell(
  open: { rowIndex: number; columnId: string },
  step: 1 | -1,
  { facts, columnIds, rows, deletes, result }: StepInputs
): { rowIndex: number; columnId: string } | null {
  const editable = new Set(facts.columns.filter((c) => c.refusal === null).map((c) => c.columnId));
  const order = columnIds.filter((id) => editable.has(id));
  const table = tabularOf(result);
  // A cut cell cannot be edited: Tab passes it.
  const cut = (rowIndex: number, columnId: string) => {
    const index = table?.columns.findIndex((c) => c.id === columnId) ?? -1;
    const cell = index < 0 ? undefined : table?.rows[rowIndex]?.[index];
    return cell !== null && typeof cell === 'object';
  };
  const place = rows.indexOf(open.rowIndex);
  // A row that is not on the page: Tab starts at the first row, Shift+Tab finds nothing.
  if (place < 0 && step < 0) return null;
  const besideColumn = order.indexOf(open.columnId) + step;
  const inside = (n: number, length: number) => n >= 0 && n < length;
  for (let r = Math.max(place, 0); inside(r, rows.length); r += step) {
    const rowIndex = rows[r]!;
    const token = facts.rowTokens[rowIndex];
    if (token === undefined || deletes.has(token)) continue;
    const first = r === place ? besideColumn : step > 0 ? 0 : order.length - 1;
    for (let c = first; inside(c, order.length); c += step) {
      if (!cut(rowIndex, order[c]!)) return { rowIndex, columnId: order[c]! };
    }
  }
  return null;
}
