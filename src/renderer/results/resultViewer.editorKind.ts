/**
 * Which editor a MongoDB value edit draws in the anchored editor's layer, from the BSON type and
 * value, as the SQL grid's `editorFor` does. Boolean: true and false. Date: the field with the
 * calendar. Null: an empty field with `null` as placeholder (typing makes it a String). String: the
 * text box on a line break, over 200 characters or when grown (Alt+Enter, a multi-line paste), but
 * one line if it holds a carriage return (a text box would turn it into a line feed); schema
 * suggestions show in a list. Every other type is one line.
 */

import { needsArea } from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import type { EditableType } from '@renderer/results/values/documentEdit';

export type MongoEditorKind = 'text' | 'area' | 'boolean' | 'enum' | 'date' | 'null';

export function mongoEditorFor(
  state: { currentType: EditableType; value: unknown },
  enumValues: readonly string[] | undefined,
  expanded: boolean
): MongoEditorKind {
  const { currentType, value } = state;
  if (currentType === 'boolean' || currentType === 'date' || currentType === 'null') {
    return currentType;
  }
  if (currentType !== 'string') return 'text';
  const text = typeof value === 'string' ? value : '';
  if (/\r/.test(text)) return 'text';
  if (expanded || needsArea(text)) return 'area';
  return enumValues && enumValues.length > 0 ? 'enum' : 'text';
}

/** Whether a value edit changed: its value or its type differs from the opening. */
export function editChanged(state: {
  value: unknown;
  originalValue?: unknown;
  currentType: EditableType;
  originalType: EditableType;
}): boolean {
  // As text: a number the field gives back as `"3"` is the `3` it opened with.
  const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  return (
    state.currentType !== state.originalType || text(state.value) !== text(state.originalValue)
  );
}

/** The BSON types whose cells align right, as the table's number cells do. */
export const NUMERIC_TYPES: ReadonlySet<EditableType> = new Set([
  'int32',
  'long',
  'double',
  'decimal128'
]);
