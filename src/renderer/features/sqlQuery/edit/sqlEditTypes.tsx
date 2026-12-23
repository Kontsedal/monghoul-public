/**
 * The type choice of a SQL edit, shared by the anchored editor's toolbar, the edit bar and the Add
 * row form. A SQL edit holds a value, a boolean, NULL or DEFAULT (`SqlEditKind`), mapped to
 * MongoDB's input types by `INPUT_TYPE` and `KIND_OF`. The choice is the value, NULL and DEFAULT
 * when available (`sqlTypeOptions`); a cell drops NULL for a NOT NULL column (`cellTypeOptions`),
 * so one with no default shows no chip. A JSON node offers String, Number, Boolean, Null and JSON.
 */

import type { CellEdit, SqlEditKind } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import { inputTypeOf } from '@renderer/features/sqlQuery/edit/providerQuery.editOrder';
import { sqlDateCodecOf } from '@renderer/features/sqlQuery/edit/sqlDateText';
import type { JsonInputKind } from '@renderer/features/sqlQuery/json/providerJsonEdit';
import type { EditInputType, EditTypeOption } from '@renderer/results/components/edit/editInputs';
import type { DateTextCodec } from '@renderer/results/values/dateText';

/** The shared inputs' type for a SQL edit kind, and back. */
export const INPUT_TYPE: Record<SqlEditKind, EditInputType> = {
  value: 'string',
  boolean: 'boolean',
  null: 'null',
  default: 'default'
};
export const KIND_OF: Partial<Record<EditInputType, SqlEditKind>> = {
  string: 'value',
  date: 'value',
  boolean: 'boolean',
  null: 'null',
  default: 'default'
};

/**
 * The choice of a SQL value: the value, NULL, and DEFAULT when there is one. `valueLabel` names
 * the value: `Value` in a cell's edit, whose field is named by the type; the field's type in
 * the Add row form, whose label is the name alone.
 */
export function sqlTypeOptions(
  valueLabel: string,
  valueType: EditInputType,
  hasDefault: boolean,
  nullable = true
): EditTypeOption[] {
  return [
    { value: valueType, label: valueLabel },
    ...(nullable ? [{ value: 'null' as const, label: 'NULL' }] : []),
    ...(hasDefault ? [{ value: 'default' as const, label: 'DEFAULT' }] : [])
  ];
}

/**
 * The input of a column's value: true and false for a boolean, MongoDB's calendar for a date or
 * a timestamp, else the text, which MongoDB's combobox offers labels for on an enum.
 */
export function valueInputOf(
  type: string,
  isBoolean: boolean
): { valueType: EditInputType; codec: DateTextCodec | null } {
  if (isBoolean) return { valueType: 'boolean', codec: null };
  const codec = sqlDateCodecOf(type);
  return { valueType: codec ? 'date' : 'string', codec };
}

/** A cell edit's choice: Value, NULL when the column takes it, DEFAULT when it has one. */
export function cellTypeOptions(open: CellEdit): EditTypeOption[] {
  const { valueType } = valueInputOf(inputTypeOf(open), open.isBoolean);
  return sqlTypeOptions('Value', valueType, open.hasDefault, open.nullable);
}

/** The choice's value for a cell edit's kind. */
export function cellInputType(open: CellEdit): EditInputType {
  return open.kind === 'value'
    ? valueInputOf(inputTypeOf(open), open.isBoolean).valueType
    : INPUT_TYPE[open.kind];
}

/** The value a shared input holds: a boolean for a boolean column, else the text. */
export const inputValue = (kind: SqlEditKind, text: string): unknown =>
  kind === 'boolean' ? text === 'true' : text;

/** The text a changed input gives back. */
export const textOf = (value: unknown): string =>
  typeof value === 'boolean' ? String(value) : String(value ?? '');

/** The choice of a JSON node's value: JSON's own kinds, as MongoDB's names go. */
export const NODE_TYPE_OPTIONS: EditTypeOption[] = [
  { value: 'string', label: 'String' },
  // MongoDB's Double input keeps the typed text, so a number keeps its digits.
  { value: 'double', label: 'Number' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'null', label: 'Null' },
  { value: 'json', label: 'JSON' }
];
export const NODE_INPUT: Record<JsonInputKind, EditInputType> = {
  string: 'string',
  number: 'double',
  boolean: 'boolean',
  null: 'null',
  json: 'json'
};
export const NODE_KIND: Partial<Record<EditInputType, JsonInputKind>> = {
  string: 'string',
  double: 'number',
  boolean: 'boolean',
  null: 'null',
  json: 'json'
};
