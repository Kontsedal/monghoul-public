/**
 * The rules of a SQL result's grid draft. Pure: each intent takes a draft and returns a new one or
 * why it stages nothing; `providerQuery.mutation.ts` keeps it in a signal. Changes are keyed by the
 * row's opaque token or a new row's draft ID, never its grid position, so sorting or paging keeps
 * them on their rows. A cell set again replaces its value, set back to the read value is no change;
 * a deleted row loses its cell changes; removing a new row removes its draft. Limits refuse the
 * whole intent first: 100 changes (ClickHouse 50, checked by the controller), 1 MiB a value, 4 MiB
 * together. A row the server refuses (a doubled or ambiguous ClickHouse key) stages nothing.
 */

import { editBaseType } from '@shared/providers/clickhouse/clickhouseEnum';
import { quoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import {
  COLUMN_EDIT_REFUSAL_TEXT,
  PG_MUTATION_LIMITS,
  type PgEditValue,
  type PgInsertField,
  type PgResultEdit,
  type PgRowChange
} from '@shared/providers/postgresql/postgresqlEdit';
import { ROW_EDIT_REFUSAL_TEXT } from '@shared/providers/sql/sqlEdit';
import type { SqlCell } from '@shared/providers/sql/sqlResult';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';

/** Why a cut cell cannot be edited. */
export const CUT_VALUE_TEXT =
  'The result shows only the start of this value, so it cannot be edited here.';
/** A value of bytes that are not UTF-8 text: the edit bar holds text only. */
export const BYTES_VALUE_TEXT =
  'This value is bytes that are not UTF-8 text, so it cannot be edited here.';

/** The edit facts of a result that may stage changes. */
export type EditableResult = Extract<PgResultEdit, { editable: true }>;

export interface GridDraft {
  /** Changed cells by row token, then by result column ID. */
  updates: ReadonlyMap<string, ReadonlyMap<string, PgEditValue>>;
  /** Rows marked for deletion, by row token. */
  deletes: ReadonlySet<string>;
  /** New rows by draft ID, in the order they were added; values by insert field ID. */
  inserts: ReadonlyMap<string, ReadonlyMap<string, PgEditValue>>;
}

export const EMPTY_DRAFT: GridDraft = {
  updates: new Map(),
  deletes: new Set(),
  inserts: new Map()
};

/** A staged draft, or why the intent staged nothing. */
export type Staged = { ok: true; draft: GridDraft } | { ok: false; reason: string };

/** The number of changes: a changed row, a deleted row and a new row count one each. */
export function pendingCount(draft: GridDraft): number {
  return draft.updates.size + draft.deletes.size + draft.inserts.size;
}

/** The changes prepare takes, with no order: the server puts them in the canonical order. */
export function changesOf(draft: GridDraft): PgRowChange[] {
  const values = (cells: ReadonlyMap<string, PgEditValue>) => Object.fromEntries(cells);
  return [
    ...[...draft.updates].map(
      ([rowToken, cells]): PgRowChange => ({ kind: 'update', rowToken, values: values(cells) })
    ),
    ...[...draft.deletes].map((rowToken): PgRowChange => ({ kind: 'delete', rowToken })),
    ...[...draft.inserts].map(
      ([draftId, cells]): PgRowChange => ({ kind: 'insert', draftId, values: values(cells) })
    )
  ];
}

const utf8 = (text: string) => new TextEncoder().encode(text).length;

const valueBytes = (value: PgEditValue) => (value.kind === 'value' ? utf8(value.text) : 0);

/** Why a draft over an engine's count stages nothing. */
export const changeLimitText = (changes: number): string =>
  `A review takes at most ${changes} changes. Review and apply these first.`;

/** Why a row stages no change: the server refused the row, or null. */
export function rowRefusalOf(edit: EditableResult, rowToken: string): string | null {
  const refusal = edit.rowRefusals?.[rowToken];
  return refusal === undefined ? null : ROW_EDIT_REFUSAL_TEXT[refusal];
}

/** The checks every staged draft must pass: the count and the total size. */
function withinLimits(draft: GridDraft): Staged {
  if (pendingCount(draft) > PG_MUTATION_LIMITS.changes) {
    return { ok: false, reason: changeLimitText(PG_MUTATION_LIMITS.changes) };
  }
  let bytes = 0;
  for (const cells of [...draft.updates.values(), ...draft.inserts.values()]) {
    for (const value of cells.values()) bytes += valueBytes(value);
  }
  if (bytes > PG_MUTATION_LIMITS.batchBytes) {
    return {
      ok: false,
      reason: 'The changes are over 4 MiB together. Review and apply some first.'
    };
  }
  return { ok: true, draft };
}

function cellTooLarge(value: PgEditValue): string | null {
  return valueBytes(value) > PG_MUTATION_LIMITS.cellBytes ? 'A value is over 1 MiB.' : null;
}

/** Whether `value` is the value the read showed: a set back is no change. */
function sameAsRead(value: PgEditValue, read: SqlCell | undefined): boolean {
  if (value.kind === 'null') return read === null;
  if (value.kind === 'value') return typeof read === 'string' && read === value.text;
  return false;
}

/**
 * Stages `value` in a cell of a loaded row. `read` is the cell as the result shows it, so a value
 * set back to it removes the change.
 */
export function setCell(
  draft: GridDraft,
  edit: EditableResult,
  target: { rowToken: string; columnId: string; read: SqlCell | undefined },
  value: PgEditValue
): Staged {
  const column = edit.columns.find((c) => c.columnId === target.columnId);
  if (!column) return { ok: false, reason: 'This column is not in the result.' };
  if (column.refusal !== null) {
    return { ok: false, reason: COLUMN_EDIT_REFUSAL_TEXT[column.refusal] };
  }
  if (!edit.rowTokens.includes(target.rowToken)) {
    return { ok: false, reason: 'This row is not in the result. Run the query again to edit.' };
  }
  const rowRefusal = rowRefusalOf(edit, target.rowToken);
  if (rowRefusal !== null) return { ok: false, reason: rowRefusal };
  if (draft.deletes.has(target.rowToken)) {
    return { ok: false, reason: 'The row is marked for deletion. Undo the deletion first.' };
  }
  // A cut value shows a prefix only: an edit from it would lose the rest.
  if (target.read !== null && typeof target.read === 'object') {
    return { ok: false, reason: CUT_VALUE_TEXT };
  }
  const tooLarge = cellTooLarge(value);
  if (tooLarge) return { ok: false, reason: tooLarge };
  const cells = new Map(draft.updates.get(target.rowToken));
  if (sameAsRead(value, target.read)) cells.delete(target.columnId);
  else cells.set(target.columnId, value);
  const updates = new Map(draft.updates);
  if (cells.size === 0) updates.delete(target.rowToken);
  else updates.set(target.rowToken, cells);
  return withinLimits({ ...draft, updates });
}

/** Removes a staged cell change. */
export function revertCell(draft: GridDraft, rowToken: string, columnId: string): GridDraft {
  const cells = draft.updates.get(rowToken);
  if (!cells?.has(columnId)) return draft;
  const next = new Map(cells);
  next.delete(columnId);
  const updates = new Map(draft.updates);
  if (next.size === 0) updates.delete(rowToken);
  else updates.set(rowToken, next);
  return { ...draft, updates };
}

/**
 * Marks loaded rows for deletion; the whole intent is refused when one row cannot be deleted
 * A deleted row loses its cell changes.
 */
export function deleteRows(draft: GridDraft, edit: EditableResult, rowTokens: string[]): Staged {
  if (!edit.canDelete) return { ok: false, reason: 'The login may not delete rows here.' };
  if (rowTokens.length === 0) return { ok: false, reason: 'No row is selected.' };
  if (rowTokens.some((token) => !edit.rowTokens.includes(token))) {
    return {
      ok: false,
      reason: 'A selected row is not in the result. Run the query again to edit.'
    };
  }
  // The whole intent, as a row the login may not delete.
  for (const token of rowTokens) {
    const rowRefusal = rowRefusalOf(edit, token);
    if (rowRefusal !== null) return { ok: false, reason: rowRefusal };
  }
  const deletes = new Set(draft.deletes);
  const updates = new Map(draft.updates);
  for (const token of rowTokens) {
    deletes.add(token);
    updates.delete(token);
  }
  return withinLimits({ ...draft, updates, deletes });
}

/** Takes back the deletion of a row. */
export function undoDelete(draft: GridDraft, rowToken: string): GridDraft {
  if (!draft.deletes.has(rowToken)) return draft;
  const deletes = new Set(draft.deletes);
  deletes.delete(rowToken);
  return { ...draft, deletes };
}

/** Adds a new row with no value yet; Add row is off when the insert descriptor refuses it. */
export function addRow(draft: GridDraft, edit: EditableResult, draftId: string): Staged {
  if (edit.insert.refusal === 'no-insert-privilege') {
    return { ok: false, reason: 'The login may not add rows here.' };
  }
  if (edit.insert.refusal === 'required-column') {
    return { ok: false, reason: 'A required column cannot be written by this login.' };
  }
  if (draft.inserts.has(draftId)) return { ok: false, reason: 'This new row is already there.' };
  const inserts = new Map(draft.inserts);
  inserts.set(draftId, new Map());
  return withinLimits({ ...draft, inserts });
}

/** Stages a value of a new row's field; `undefined` clears it, so the field takes no value. */
export function setNewValue(
  draft: GridDraft,
  edit: EditableResult,
  target: { draftId: string; fieldId: string },
  value: PgEditValue | undefined
): Staged {
  const row = draft.inserts.get(target.draftId);
  if (!row) return { ok: false, reason: 'This new row is not in the draft.' };
  const field: PgInsertField | undefined = edit.insert.fields.find(
    (f) => f.fieldId === target.fieldId
  );
  if (!field) return { ok: false, reason: 'The table has no such column to fill.' };
  if (value?.kind === 'default' && !field.hasDefault && field.required) {
    return { ok: false, reason: `${field.name} has no default and needs a value.` };
  }
  if (value) {
    const tooLarge = cellTooLarge(value);
    if (tooLarge) return { ok: false, reason: tooLarge };
  }
  const cells = new Map(row);
  if (value === undefined) cells.delete(target.fieldId);
  else cells.set(target.fieldId, value);
  const inserts = new Map(draft.inserts);
  inserts.set(target.draftId, cells);
  return withinLimits({ ...draft, inserts });
}

export function removeNewRow(draft: GridDraft, draftId: string): GridDraft {
  if (!draft.inserts.has(draftId)) return draft;
  const inserts = new Map(draft.inserts);
  inserts.delete(draftId);
  return { ...draft, inserts };
}

/** The catalog types whose value SQL writes with no quotes: numbers and booleans, not arrays. */
// SQL type names ignore case: SQLite's are as the table declares them (`INTEGER`).
const BARE_TYPE =
  /^(smallint|integer|bigint|int2|int4|int8|numeric|decimal|real|double precision|float4|float8|oid|boolean|bool)(\(\d+(,\s*\d+)?\))?$/i;

/** ClickHouse's number and boolean types, with no Nullable or LowCardinality around them. */
const CLICKHOUSE_BARE_TYPE =
  /^(U?Int(8|16|32|64|128|256)|Float(32|64)|Decimal(32|64|128|256)?(\(.*\))?|Bool)$/;

/** The escapes of a ClickHouse string literal, as the server's own writer has them. */
const CLICKHOUSE_ESCAPES: Record<string, string> = {
  '\\': '\\\\',
  "'": "\\'",
  '\0': '\\0',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f'
};

/** A ClickHouse column type of booleans, as PostgreSQL's `boolean`. */
export const isBooleanType = (type: string): boolean =>
  type === 'boolean' || editBaseType(type) === 'Bool';

/**
 * A value as SQL writes it: a number or a boolean as it is, any other text in single
 * quotes. PostgreSQL doubles each quote; ClickHouse puts a backslash before a quote, a
 * backslash and a control character, as its server writes them. Double quotes would name an
 * identifier in SQL.
 */
export function sqlLiteral(text: string, type: string, providerId?: string): string {
  // `NaN`, `Infinity` and a typed non-number are text, even in a number column.
  const value = NUMBER_TEXT.test(text) || /^(true|false)$/.test(text);
  if (providerId === 'clickhouse') {
    if (value && CLICKHOUSE_BARE_TYPE.test(editBaseType(type))) return text;
    return `'${text.replace(/[\\'\0\n\r\t\b\f]/g, (char) => CLICKHOUSE_ESCAPES[char] ?? char)}'`;
  }
  return value && BARE_TYPE.test(type) ? text : `'${text.replaceAll("'", "''")}'`;
}

/**
 * A column or table name as Copy draft writes it: ClickHouse's in backticks, SQLite's in double
 * quotes, PostgreSQL's as read.
 */
export const sqlName = (name: string, providerId?: string): string =>
  providerId === 'clickhouse'
    ? quoteClickhouseIdentifier(name)
    : providerId === 'sqlite'
      ? quoteSqliteName(name)
      : name;

/** A number as SQL writes it with no quotes. */
const NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** A staged value as text: the keyword, or the SQL literal (Copy draft, the strip's new rows). */
export const valueText = (value: PgEditValue, type: string, providerId?: string): string =>
  value.kind === 'null'
    ? 'NULL'
    : value.kind === 'default'
      ? 'DEFAULT'
      : sqlLiteral(value.text, type, providerId);

/**
 * The draft as text the user can keep: each change names its row by the key values the
 * result shows, and each value by its column, never by a token. `keyOf` gives a row's key text.
 * The names and the literals are the engine's.
 */
export function draftText(
  draft: GridDraft,
  edit: EditableResult,
  keyOf: (rowToken: string) => string,
  providerId?: string
): string {
  const column = new Map(edit.columns.map((c) => [c.columnId, c]));
  const field = new Map(edit.insert.fields.map((f) => [f.fieldId, f]));
  const name = (text: string) => sqlName(text, providerId);
  const table = `${name(edit.relation.schema)}.${name(edit.relation.name)}`;
  const lines = [`Changes to ${table}:`];
  for (const [token, cells] of draft.updates) {
    const set = [...cells].map(([id, value]) => {
      const c = column.get(id);
      return `${name(c?.name ?? id)} = ${valueText(value, c?.type ?? '', providerId)}`;
    });
    lines.push(`- Update ${keyOf(token)}: ${set.join(', ')}`);
  }
  for (const token of draft.deletes) lines.push(`- Delete ${keyOf(token)}`);
  for (const cells of draft.inserts.values()) {
    const set = [...cells].map(([id, value]) => {
      const f = field.get(id);
      return `${name(f?.name ?? id)} = ${valueText(value, f?.type ?? '', providerId)}`;
    });
    lines.push(`- New row: ${set.length > 0 ? set.join(', ') : 'all defaults'}`);
  }
  return lines.join('\n');
}
