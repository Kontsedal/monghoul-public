/**
 * The pure checks of a ClickHouse grid batch's apply.
 * - The check read: every row a delete or update names must be there once with the cells the read
 *   showed, and the row count must match; otherwise nothing is sent.
 * - The statuses: the read after finds each change by key and compares only the key and the set
 *   columns (a merge may change the rest), new values against the server's own text. A stage that
 *   never went out or was refused before starting changed nothing. A miss is final only for a stage
 *   the server ended; a new row of a stage that did not end well counts only when more rows hold
 *   its values than before.
 */
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import type {
  SqlCategory,
  SqlChangeOutcome,
  SqlChangeStatus
} from '@shared/providers/sql/sqlResult';
import { categoryOf } from '../run/clickhouseResult';
import type { ClickhouseEditCapture } from './clickhouseEditCapture';
import type { ClickhouseEditBatch, ClickhouseEditChange } from './clickhouseEditStatements';

/** A change whose row another session changed or removed since the read. */
export const CH_ROW_CONFLICT_TEXT =
  'This row changed or is no longer available, so nothing was applied. Run the query again to edit.';
/** A row whose key more rows share now: a change by that key would change each of them. */
export const CH_ROWS_AMBIGUOUS_TEXT =
  'More than one row has the key of this row now, so nothing was applied. Run the query again to edit.';
/** The check read found another number of rows than the batch changes. */
export const CH_ROW_COUNT_TEXT =
  'The table holds another number of rows with these keys than the changes name, so nothing was applied. Run the query again to edit.';

/**
 * How one write stage of the batch ended: `failed` is an INSERT the server answered with an error
 * after it started (it may have saved a block, and it does no more); `unknown` is a stage whose
 * wait ended with no answer of its end (a time limit, a Stop, a lost connection, or a mutation's
 * error, which the server tries again), so the server can still apply it.
 */
export type StageState = 'not-sent' | 'done' | 'refused' | 'failed' | 'unknown';

/** The categories of the result's columns, as the read gave its cell texts. */
export function categoriesOf(capture: ClickhouseEditCapture): SqlCategory[] {
  return capture.columns.map((column) => categoryOf(column.type));
}

/** A read row's key text: the cells of the key columns, as the capture keeps a key. */
function keyTextOf(capture: ClickhouseEditCapture, row: readonly (string | null)[]): string {
  return JSON.stringify(capture.keyColumns.map((column) => row[column.resultIndex] ?? null));
}

function rowsByKey(
  capture: ClickhouseEditCapture,
  rows: readonly (readonly (string | null)[])[]
): Map<string, (readonly (string | null)[])[]> {
  const byKey = new Map<string, (readonly (string | null)[])[]>();
  for (const row of rows) {
    const key = keyTextOf(capture, row);
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  return byKey;
}

/** A conflict of the check read: the change it names, or null for the row count. */
export interface CheckConflict {
  changeIndex: number | null;
  message: string;
  /** More rows share a key now: the read's snapshot can no longer find its rows. */
  ambiguous: boolean;
}

/**
 * Compares the check read with the snapshot. The read selects the result's columns in the
 * result's order; a cell the read cut or held as bytes has no text and is not compared.
 */
export function checkRows(
  batch: Pick<ClickhouseEditBatch, 'changes'>,
  capture: ClickhouseEditCapture,
  rows: readonly (readonly (string | null)[])[]
): CheckConflict | null {
  const byKey = rowsByKey(capture, rows);
  const named = batch.changes.filter((change) => change.row !== null);
  for (const change of named) {
    const found = byKey.get(JSON.stringify(change.key)) ?? [];
    if (found.length === 0) {
      return { changeIndex: change.changeIndex, message: CH_ROW_CONFLICT_TEXT, ambiguous: false };
    }
    if (found.length > 1) {
      return { changeIndex: change.changeIndex, message: CH_ROWS_AMBIGUOUS_TEXT, ambiguous: true };
    }
    const captured = capture.rows[change.row as number];
    const [row] = found as [readonly (string | null)[]];
    const changed = (captured?.cells ?? []).some(
      (cell, i) => cell !== undefined && cell !== (row[i] ?? null)
    );
    if (changed) {
      return { changeIndex: change.changeIndex, message: CH_ROW_CONFLICT_TEXT, ambiguous: false };
    }
  }
  // A row count other than the staged one: a key text that names no change.
  if (rows.length !== named.length) {
    return { changeIndex: null, message: CH_ROW_COUNT_TEXT, ambiguous: false };
  }
  return null;
}

/** A decimal's text with no sign of `+`, no leading zeros and no trailing zeros after the point. */
function canonicalDecimal(text: string): string | null {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!match || `${match[2]}${match[3] ?? ''}` === '') return null;
  const whole = (match[2] ?? '').replace(/^0+(?=\d)/, '') || '0';
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  const zero = /^0*$/.test(whole + fraction);
  const sign = match[1] === '-' && !zero ? '-' : '';
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** A boolean's text as 1 or 0, or -1 for no boolean. */
const truthOf = (text: string) =>
  /^(1|true)$/i.test(text) ? 1 : /^(0|false)$/i.test(text) ? 0 : -1;

/**
 * Whether the read's text of a cell is the value the change set. The server writes a value in its
 * own form, so a number compares as a number and a boolean as a boolean; any other type compares
 * as exact text. DEFAULT has no text to compare, so it matches any value.
 */
export function holdsValue(type: string, read: string | null, value: PgEditValue): boolean {
  if (value.kind === 'default') return true;
  if (value.kind === 'null') return read === null;
  if (read === null) return false;
  if (read === value.text) return true;
  const category = categoryOf(type);
  if (category === 'integer' || category === 'decimal') {
    const a = canonicalDecimal(read);
    return a !== null && a === canonicalDecimal(value.text);
  }
  if (category === 'float') {
    const a = Number(read);
    const b = Number(value.text);
    return !Number.isNaN(a) && a === b;
  }
  if (category === 'boolean') {
    return truthOf(read) !== -1 && truthOf(read) === truthOf(value.text);
  }
  return false;
}

const NOT_SENT_DETAIL = 'Not sent: an earlier stage of the batch ended it.';
const REFUSED_DETAIL = 'The server refused this stage before it started, so it changed nothing.';
const NO_READ_DETAIL =
  'The read after the write failed, so the outcome of this change is not known.';
const NO_KEY_DETAIL =
  'The server gives this new row its key, so the read after the write cannot find it.';
const STILL_THERE_DETAIL = 'The row is still in the table.';
const GONE_DETAIL = 'The row is no longer in the table.';
const DOUBLED_DETAIL = 'More than one row has this key now.';
const OLD_VALUES_DETAIL = 'The row still holds its old values.';
const OTHER_VALUES_DETAIL = 'The row holds other values now. Another session may have changed it.';
const MISSING_DETAIL = 'The new row is not in the table.';
/** A stage whose wait ended: the server can still apply it after the read. */
export const NOT_SEEN_DETAIL = 'Not seen yet. The server may still apply it.';
/** A new row whose values an older row holds too. */
export const OLDER_ROW_DETAIL =
  'The table holds a row with these values, but it can be an older row.';

const outcome = (
  change: ClickhouseEditChange,
  status: SqlChangeStatus,
  detail: string | null
): SqlChangeOutcome => ({ changeIndex: change.changeIndex, kind: change.kind, status, detail });

type Row = readonly (string | null)[];

/** What the apply read besides the read after the write. */
export interface StatusFacts {
  /** The values read's one row: the server's own text of each new value (`probes`). */
  values?: Row | null;
  /** Per new row's `changeIndex`, the rows that held its key and values before the INSERT. */
  baselines?: ReadonlyMap<number, number> | null;
}

/**
 * Whether a read row holds the values of a change. A cell compares with the server's own text of
 * its new value when the values read gave one: the server writes a time, a UUID, an IP address or
 * a FixedString in its own form. Else it compares by `holdsValue`.
 */
function matcherOf(capture: ClickhouseEditCapture, values: Row | null | undefined) {
  const typeOf = new Map(capture.attributes.map((attribute) => [attribute.name, attribute.type]));
  const columnIndex = new Map(capture.columns.map((column, i) => [column.name, i]));
  const cellHolds = (change: ClickhouseEditChange, i: number, read: string | null) => {
    const cell = change.cells[i] as ClickhouseEditChange['cells'][number];
    const probe = change.probes[i];
    const server = probe === null || probe === undefined || !values ? undefined : values[probe];
    if (server !== undefined) return read === server;
    return holdsValue(typeOf.get(cell.column) ?? '', read, cell.value);
  };
  /** The key columns of a new row hold its typed key. */
  const keyHolds = (change: ClickhouseEditChange, row: Row) =>
    capture.keyColumns.every((column, k) => {
      const read = row[column.resultIndex] ?? null;
      const i = change.cells.findIndex((cell) => cell.column === column.name);
      if (i >= 0) return cellHolds(change, i, read);
      return holdsValue(column.type, read, { kind: 'value', text: change.key?.[k] as string });
    });
  const holds = (change: ClickhouseEditChange, row: Row) =>
    change.cells.every((cell, i) => {
      const at = columnIndex.get(cell.column);
      // A new row's column the result does not show: the key found it, nothing more to read.
      if (at === undefined) return true;
      return cellHolds(change, i, row[at] ?? null);
    });
  return { keyHolds, holds, columnIndex };
}

/**
 * The rows of the baseline read that hold each new row's key and values, by `changeIndex`. The
 * read after the write calls a new row applied only when it finds more of them.
 */
export function insertBaselines(
  batch: Pick<ClickhouseEditBatch, 'changes'>,
  capture: ClickhouseEditCapture,
  rows: readonly Row[],
  values?: Row | null
): Map<number, number> {
  const { keyHolds, holds } = matcherOf(capture, values);
  const counts = new Map<number, number>();
  for (const change of batch.changes) {
    if (change.kind !== 'insert' || change.key === null) continue;
    counts.set(
      change.changeIndex,
      rows.filter((row) => keyHolds(change, row) && holds(change, row)).length
    );
  }
  return counts;
}

/**
 * The status of each change, in `changeIndex` order, from the state of its stage and the read
 * after the write (`rows`, null when it failed or did not run). A read that does not find a change
 * is final only for a stage that ended on the server (`done`, `failed`): a stage whose wait ended
 * (`unknown`) can still apply, so it stays unknown.
 */
export function changeStatuses(
  batch: Pick<ClickhouseEditBatch, 'changes'>,
  capture: ClickhouseEditCapture,
  states: Readonly<Record<ClickhouseEditChange['kind'], StageState>>,
  rows: readonly Row[] | null,
  facts: StatusFacts = {}
): SqlChangeOutcome[] {
  const byKey = rows ? rowsByKey(capture, rows) : null;
  const { keyHolds, holds, columnIndex } = matcherOf(capture, facts.values);
  return batch.changes.map((change) => {
    const state = states[change.kind];
    if (state === 'not-sent') return outcome(change, 'not-applied', NOT_SENT_DETAIL);
    if (state === 'refused') return outcome(change, 'not-applied', REFUSED_DETAIL);
    if (change.key === null) {
      return state === 'done'
        ? outcome(change, 'applied', null)
        : outcome(change, 'unknown', NO_KEY_DETAIL);
    }
    if (!byKey || !rows) return outcome(change, 'unknown', NO_READ_DETAIL);
    // The negative read: final when the server ended the stage, else not seen yet.
    const negative = (detail: string) =>
      state === 'unknown'
        ? outcome(change, 'unknown', NOT_SEEN_DETAIL)
        : outcome(change, 'not-applied', detail);
    if (change.kind === 'insert') {
      // A new row's key is the typed one, which the server can write in its own form.
      const found = rows.filter((row) => keyHolds(change, row));
      const matches = found.filter((row) => holds(change, row)).length;
      if (matches > 0) {
        if (state === 'done') return outcome(change, 'applied', null);
        // A sorting key is not unique: the row can be one that was there before.
        const before = facts.baselines?.get(change.changeIndex);
        return before !== undefined && matches > before
          ? outcome(change, 'applied', null)
          : outcome(change, 'unknown', OLDER_ROW_DETAIL);
      }
      return found.length === 0
        ? negative(MISSING_DETAIL)
        : outcome(change, 'unknown', OTHER_VALUES_DETAIL);
    }
    const found = byKey.get(JSON.stringify(change.key)) ?? [];
    if (change.kind === 'delete') {
      return found.length === 0 ? outcome(change, 'applied', null) : negative(STILL_THERE_DETAIL);
    }
    if (found.length === 0) return outcome(change, 'unknown', GONE_DETAIL);
    if (found.length > 1) return outcome(change, 'unknown', DOUBLED_DETAIL);
    const [row] = found as [Row];
    if (holds(change, row)) return outcome(change, 'applied', null);
    const captured = capture.rows[change.row as number];
    const old = change.cells.every(({ column }) => {
      const at = columnIndex.get(column);
      const cell = at === undefined ? undefined : captured?.cells[at];
      return at !== undefined && cell !== undefined && cell === (row[at] ?? null);
    });
    return old ? negative(OLD_VALUES_DETAIL) : outcome(change, 'unknown', OTHER_VALUES_DETAIL);
  });
}
