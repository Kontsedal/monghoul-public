/**
 * The edit capture of a ClickHouse read: after a one-table read, on the read's own lease and within
 * 2 s, decide whether the grid may edit and keep what an edit needs.
 * - The engine must be MergeTree-family; columns the engine reads (version, sign, summed) are not
 *   editable; result columns map to table columns by name and type text, else `columns`.
 * - Rows are found again by the sorting key (no primary key constraint): every key column must be
 *   in the result with an exactly comparable type, else `key-columns`; no sorting key is `no-key`.
 * - A key shared by more rows (`duplicate-key`, checked 1,000 keys at a time), a String key
 *   ambiguous with `\x..` bytes (`ambiguous-key`), or a NULL or cut key cell (`unknown-key`) makes
 *   the row read-only.
 * - No snapshot isolation: the snapshot keeps the read's own cells, so the apply compares them with
 *   the server's then; the fingerprint holds engine, keys and column facts, never a row count.
 * - A table with a row policy is `row-policy` (a policy can hide rows a key-based ALTER UPDATE also
 *   changes); a user who cannot read `system.row_policies` may edit, with `rowPolicy: 'unread'` for
 *   the review's risk note.
 * - Any error or a passed budget is `capture`; a stop ends it as a stop.
 */
import { createHash } from 'node:crypto';
import { editBaseType } from '@shared/providers/clickhouse/clickhouseEnum';
import { quoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import type {
  SqlEditColumn,
  SqlInsertDescriptor,
  SqlInsertField,
  SqlResultEditRefusal,
  SqlRowEditRefusal
} from '@shared/providers/sql/sqlEdit';
import {
  isBytesCell,
  type SqlCategory,
  type SqlCell,
  type SqlColumn
} from '@shared/providers/sql/sqlResult';
import type { SqlEditCapture } from '../../sql/writes/sqlEditSnapshots';
import { querySizeSettings } from '../client/clickhouseHttp';
import { lexClickhouse } from '../statements/clickhouseTokens';
import { isNullableType } from '../transfer/clickhouseImportStatements';
import type { ClickhouseEditableSelect } from './clickhouseEditShape';
import { columnTypeFacts, EDIT_ENGINES, engineColumns } from './clickhouseEditTypes';
import { repeatedLocalTime, wallOfText, zoneOfType } from './clickhouseTimeRange';
import { stringLiteral, valueLiteral } from './clickhouseValueLiteral';

/** The capture's time, as PostgreSQL's (`EDIT_CAPTURE_BUDGET_MS`). */
const CLICKHOUSE_EDIT_BUDGET_MS = 2_000;
/**
 * The loaded keys one probe request reads: a result of 1,000 rows is one probe. The probes run
 * one after another, so smaller batches make a capture of some thousand rows on a remote server
 * pass its 2 s.
 */
const CLICKHOUSE_EDIT_BATCH = 1_000;
/** The longest probe text, and the longest one key literal (a longer key is `capture`). */
const PROBE_MAX_BYTES = 256 * 1024;
const KEY_MAX_BYTES = 64 * 1024;

/** What `system.tables` says of the table. */
export interface ClickhouseEditTable {
  engine: string;
  engineFull: string;
  partitionKey: string;
  sortingKey: string;
  primaryKey: string;
  samplingKey: string;
}

/** One row of `system.columns`. */
export interface ClickhouseEditAttribute {
  name: string;
  type: string;
  position: number;
  defaultKind: string;
  defaultExpression: string;
  inPartitionKey: boolean;
  inSortingKey: boolean;
  inPrimaryKey: boolean;
  inSamplingKey: boolean;
}

/** One loaded row: its key cells in key order, and every cell (undefined for a cut cell). */
interface ClickhouseCapturedRow {
  key: string[];
  cells: (string | null | undefined)[];
}

export interface ClickhouseEditCapture extends SqlEditCapture {
  database: string;
  table: string;
  fingerprint: string;
  /** The sorting key's columns in key order, and the result column that shows each. */
  keyColumns: { name: string; type: string; resultIndex: number }[];
  /** Every table column, for the statements and the checks. */
  attributes: ClickhouseEditAttribute[];
  /** Per result column, its index in `attributes`. */
  columnOf: number[];
  rows: ClickhouseCapturedRow[];
  rowRefusals: Map<number, SqlRowEditRefusal>;
  /** The read's session time zone, for a DateTime's old value. */
  timezone: string | null;
  /** The user cannot read `system.row_policies`: the review notes the risk. */
  rowPolicy?: 'unread';
}

export type ClickhouseEditOutcome =
  { ok: true; capture: ClickhouseEditCapture } | { ok: false; refusal: SqlResultEditRefusal };

/** One request of the capture: its rows as cell texts, read with the read's own settings. */
export type ClickhouseEditQuery = (
  text: string,
  step: number,
  options: {
    deadlineAt: number;
    categories?: readonly SqlCategory[];
    /** Settings the request must keep besides the capture's (a long text's `max_query_size`). */
    pinned?: Readonly<Record<string, string | number>>;
  }
) => Promise<(string | null)[][]>;

class CaptureBudgetUsed extends Error {}

const refused = (refusal: SqlResultEditRefusal): ClickhouseEditOutcome => ({ ok: false, refusal });

const TABLE_SQL = (database: string, table: string) =>
  `SELECT engine, engine_full, partition_key, sorting_key, primary_key, sampling_key
FROM system.tables
WHERE database = ${stringLiteral(database)} AND name = ${stringLiteral(table)} AND is_temporary = 0`;

const COLUMNS_SQL = (database: string, table: string) =>
  `SELECT name, type, position, default_kind, default_expression,
  is_in_partition_key, is_in_sorting_key, is_in_primary_key, is_in_sampling_key
FROM system.columns
WHERE database = ${stringLiteral(database)} AND table = ${stringLiteral(table)}
ORDER BY position`;

const text = (value: string | null | undefined) => value ?? '';

/**
 * The row policies of the table: one `ON db.t`, or one `ON db.*`, which `system.row_policies`
 * shows with an empty table name (26.3 and 26.8). `ON *.*` is no valid policy.
 */
const ROW_POLICIES_SQL = (database: string, table: string) =>
  `SELECT count() FROM system.row_policies
WHERE database = ${stringLiteral(database)} AND (table = ${stringLiteral(table)} OR table = '')`;

/**
 * Whether the table has a row policy: `unread` when the read fails, as it does for a user
 * with no SELECT on `system.row_policies` (ACCESS_DENIED, 497).
 */
export async function readRowPolicy(
  query: ClickhouseEditQuery,
  database: string,
  table: string,
  deadlineAt: number,
  step: number
): Promise<'none' | 'some' | 'unread'> {
  try {
    const [row] = await query(ROW_POLICIES_SQL(database, table), step, {
      deadlineAt,
      categories: ['integer']
    });
    return Number(row?.[0] ?? 0) > 0 ? 'some' : 'none';
  } catch {
    return 'unread';
  }
}

/** The table's facts and every column, or null when the server shows no such table. */
export async function readEditTable(
  query: ClickhouseEditQuery,
  database: string,
  table: string,
  deadlineAt: number,
  firstStep = 1
): Promise<{
  table: ClickhouseEditTable;
  attributes: ClickhouseEditAttribute[];
  fingerprint: string;
} | null> {
  const [row] = await query(TABLE_SQL(database, table), firstStep, { deadlineAt });
  if (!row) return null;
  const facts: ClickhouseEditTable = {
    engine: text(row[0]),
    engineFull: text(row[1]),
    partitionKey: text(row[2]),
    sortingKey: text(row[3]),
    primaryKey: text(row[4]),
    samplingKey: text(row[5])
  };
  const attributes = (await query(COLUMNS_SQL(database, table), firstStep + 1, { deadlineAt })).map(
    (cells) => ({
      name: text(cells[0]),
      type: text(cells[1]),
      position: Number(cells[2]),
      defaultKind: text(cells[3]),
      defaultExpression: text(cells[4]),
      inPartitionKey: cells[5] === '1',
      inSortingKey: cells[6] === '1',
      inPrimaryKey: cells[7] === '1',
      inSamplingKey: cells[8] === '1'
    })
  );
  return { table: facts, attributes, fingerprint: editFingerprint(facts, attributes) };
}

/** The table's facts as one stable digest: the engine, the keys and each column; no row count. */
export function editFingerprint(
  table: ClickhouseEditTable,
  attributes: readonly ClickhouseEditAttribute[]
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        table.engine,
        table.engineFull,
        table.partitionKey,
        table.sortingKey,
        table.primaryKey,
        table.samplingKey,
        attributes.map((a) => [
          a.name,
          a.type,
          a.position,
          a.defaultKind,
          a.defaultExpression,
          a.inPartitionKey,
          a.inSortingKey,
          a.inPrimaryKey,
          a.inSamplingKey
        ])
      ])
    )
    .digest('hex');
}

/** The names in a key expression, in the order they first come. */
function keyNamesInOrder(expression: string): string[] {
  const lexed = lexClickhouse(expression);
  if (!lexed.ok) return [];
  const names: string[] = [];
  for (const token of lexed.tokens) {
    const name =
      token.kind === 'word'
        ? token.text
        : token.kind === 'quoted'
          ? token.text.slice(1, -1).replace(/\\(.)/g, '$1')
          : null;
    if (name !== null && !names.includes(name)) names.push(name);
  }
  return names;
}

const COMPUTED = new Set(['MATERIALIZED', 'ALIAS', 'EPHEMERAL']);

/** A string key cell that can be text or bytes shown as `\x..` (`clickhouseCellText`). */
function ambiguous(type: string, cell: string, sessionZone: string | null): boolean {
  const base = editBaseType(type);
  if (base === 'String' || /^FixedString\(/.test(base)) return cell.startsWith('\\x');
  // A key time in the hour a clock change repeats names two instants: its literal can match
  // another row.
  if (/^DateTime(?:64)?(?:\(|$)/.test(base)) {
    const zone = zoneOfType(base) ?? sessionZone;
    const wall = wallOfText(cell);
    return zone !== null && wall !== null && repeatedLocalTime(wall, zone);
  }
  return false;
}

/** The column's refusal, in PostgreSQL's order: the key first, the type last. */
function columnRefusal(
  attribute: ClickhouseEditAttribute,
  readByEngine: ReadonlySet<string>
): SqlEditColumn['refusal'] {
  if (attribute.inSortingKey || attribute.inPrimaryKey || attribute.inSamplingKey) return 'key';
  if (attribute.inPartitionKey) return 'partition-key';
  if (COMPUTED.has(attribute.defaultKind.toUpperCase())) return 'computed';
  if (readByEngine.has(attribute.name)) return 'engine-column';
  return columnTypeFacts(attribute.type).editable ? null : 'type';
}

/** Add row's form: every column an INSERT may name. */
function insertOf(
  attributes: readonly ClickhouseEditAttribute[],
  columns: readonly SqlColumn[]
): SqlInsertDescriptor {
  const fields: SqlInsertField[] = [];
  let refusal: SqlInsertDescriptor['refusal'] = null;
  for (const attribute of attributes) {
    if (COMPUTED.has(attribute.defaultKind.toUpperCase())) continue;
    const hasDefault = attribute.defaultKind.toUpperCase() === 'DEFAULT';
    const required = !isNullableType(attribute.type) && !hasDefault;
    const facts = columnTypeFacts(attribute.type);
    if (!facts.editable) {
      // ClickHouse would fill 0 or '' with no word; the form asks for a value it cannot take.
      if (required) refusal = 'required-column';
      continue;
    }
    fields.push({
      fieldId: `a${attribute.position}`,
      name: attribute.name,
      attnum: attribute.position,
      type: attribute.type,
      required,
      hasDefault,
      columnId: columns.find((column) => column.name === attribute.name)?.id ?? null,
      ...(facts.enumLabels ? { enumLabels: facts.enumLabels } : {})
    });
  }
  return { fields, refusal };
}

/** The probe of the loaded keys that more rows share: their key texts. */
async function sharedKeys(
  query: ClickhouseEditQuery,
  select: ClickhouseEditableSelect,
  keyColumns: readonly { name: string; type: string; resultIndex: number }[],
  categories: readonly SqlCategory[],
  keys: readonly string[][],
  deadlineAt: number
): Promise<Set<string>> {
  const shared = new Set<string>();
  const names = keyColumns.map((column) => quoteClickhouseIdentifier(column.name));
  const tableName = `${quoteClickhouseIdentifier(select.database)}.${quoteClickhouseIdentifier(select.table)}`;
  const one = names.length === 1;
  const tuples: string[] = [];
  for (const key of keys) {
    const literals = key.map((cell, i) =>
      valueLiteral((keyColumns[i] as { type: string }).type, cell)
    );
    if (literals.some((literal) => literal === null))
      throw new Error('A key is no value of its type');
    const tuple = one ? (literals[0] as string) : `(${literals.join(', ')})`;
    if (Buffer.byteLength(tuple, 'utf8') > KEY_MAX_BYTES) throw new Error('A key is too long');
    tuples.push(tuple);
  }
  const head = `SELECT ${names.join(', ')}, count() AS n FROM ${tableName} WHERE ${one ? names[0] : `(${names.join(', ')})`} IN (`;
  const tail = `) GROUP BY ${names.join(', ')} HAVING n > 1`;
  let step = 4;
  let batch: string[] = [];
  let bytes = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    const text = `${head}${batch.join(', ')}${tail}`;
    // A probe near the server's `max_query_size` sends a larger one: the keys fill up to 256 KiB.
    const pinned = querySizeSettings(text);
    const rows = await query(text, step++, {
      deadlineAt,
      categories: [...categories, 'integer'],
      ...(Object.keys(pinned).length > 0 ? { pinned } : {})
    });
    for (const row of rows) shared.add(JSON.stringify(row.slice(0, names.length)));
    batch = [];
    bytes = 0;
  };
  for (const tuple of tuples) {
    const size = Buffer.byteLength(tuple, 'utf8') + 2;
    if (batch.length >= CLICKHOUSE_EDIT_BATCH || bytes + size > PROBE_MAX_BYTES) await flush();
    batch.push(tuple);
    bytes += size;
  }
  await flush();
  return shared;
}

/** The capture of a read's result; it never throws except for a stop. */
export async function captureClickhouseEdit(input: {
  query: ClickhouseEditQuery;
  /** The server user's `readonly` (`ClickhouseLease.userReadonly`). */
  userReadonly: number;
  select: ClickhouseEditableSelect;
  columns: readonly SqlColumn[];
  rows: readonly SqlCell[][];
  timezone: string | null;
  /** The read's own deadline. */
  deadlineAt: number;
  signal: AbortSignal;
  now?: () => number;
}): Promise<ClickhouseEditOutcome> {
  const now = input.now ?? Date.now;
  const deadline = Math.min(now() + CLICKHOUSE_EDIT_BUDGET_MS, input.deadlineAt);
  // Every request checks the budget first: a passed one is `capture`, never a late answer.
  const query: ClickhouseEditQuery = (sql, step, options) => {
    if (deadline - now() < 1) throw new CaptureBudgetUsed();
    return input.query(sql, step, options);
  };
  try {
    // A server user with readonly 1 or 2 cannot write: no request goes out.
    if (input.userReadonly !== 0) return refused('read-only');
    const { columns, select } = input;
    const names = columns.map((column) => column.name);
    if (names.length === 0 || new Set(names).size !== names.length) return refused('columns');
    if (select.columns !== '*' && select.columns.join('\u0000') !== names.join('\u0000')) {
      return refused('columns');
    }
    const read = await readEditTable(query, select.database, select.table, deadline);
    if (!read) return refused('capture');
    const { table, attributes, fingerprint } = read;
    if (!EDIT_ENGINES.test(table.engine)) return refused('engine');
    // Each result column is a table column of the same name and the same type text.
    const columnOf: number[] = [];
    for (const column of columns) {
      const at = attributes.findIndex((attribute) => attribute.name === column.name);
      const attribute = attributes[at];
      if (!attribute) return refused('columns');
      if (attribute.type.replace(/\s+/g, '') !== column.typeName.replace(/\s+/g, '')) {
        return refused('columns');
      }
      columnOf.push(at);
    }
    const order = keyNamesInOrder(table.sortingKey);
    const keyAttributes = attributes
      .filter((attribute) => attribute.inSortingKey)
      .sort(
        (a, b) =>
          (order.indexOf(a.name) + 1 || a.position + 1e6) -
          (order.indexOf(b.name) + 1 || b.position + 1e6)
      );
    // `ORDER BY tuple()` sorts by nothing: no row can be found again by a key.
    const sortingKey = table.sortingKey.replace(/\s+/g, '');
    if (sortingKey === '' || sortingKey === 'tuple()' || keyAttributes.length === 0) {
      return refused('no-key');
    }
    const keyColumns: { name: string; type: string; resultIndex: number }[] = [];
    for (const attribute of keyAttributes) {
      const resultIndex = names.indexOf(attribute.name);
      if (resultIndex === -1 || !columnTypeFacts(attribute.type).key) return refused('key-columns');
      keyColumns.push({ name: attribute.name, type: attribute.type, resultIndex });
    }
    const readByEngine = engineColumns(table.engine, table.engineFull, attributes);
    if (readByEngine === null) return refused('engine');
    const rowPolicy = await readRowPolicy(query, select.database, select.table, deadline, 3);
    if (rowPolicy === 'some') return refused('row-policy');
    // `unread` never hides a stop; a passed budget is `capture` at the end.
    input.signal.throwIfAborted();
    // The rows: every cell's text, the key cells, and the keys that can be text or bytes.
    const rows: ClickhouseCapturedRow[] = [];
    const rowRefusals = new Map<number, SqlRowEditRefusal>();
    for (const [index, row] of input.rows.entries()) {
      const cells = row.map((cell) =>
        cell !== null && typeof cell === 'object' ? undefined : cell
      );
      const key: string[] = [];
      for (const column of keyColumns) {
        // A key of bytes that are not UTF-8: no text names it, so its row is read-only.
        const raw = row[column.resultIndex];
        if (isBytesCell(raw)) {
          key.push(`\\x${raw.hex}`);
          rowRefusals.set(index, 'ambiguous-key');
          continue;
        }
        const cell = cells[column.resultIndex];
        // A NULL key cell or a cut one: no literal names the row, so only this row is read-only.
        if (typeof cell !== 'string') {
          rowRefusals.set(index, 'unknown-key');
          break;
        }
        key.push(cell);
        if (ambiguous(column.type, cell, input.timezone)) rowRefusals.set(index, 'ambiguous-key');
      }
      rows.push({ key, cells });
    }
    // A key text that two loaded rows share: the server may hold them apart, the literal cannot.
    const seen = new Map<string, number>();
    for (const [index, row] of rows.entries()) {
      // A row with a key cell it cannot name has no whole key to compare.
      if (rowRefusals.get(index) === 'unknown-key') continue;
      const text = JSON.stringify(row.key);
      const first = seen.get(text);
      if (first === undefined) {
        seen.set(text, index);
        continue;
      }
      for (const at of [first, index]) {
        if (!rowRefusals.has(at)) rowRefusals.set(at, 'duplicate-key');
      }
    }
    // The keys more rows share: an UPDATE by such a key would change each of them.
    const probed = new Map<string, string[]>();
    for (const [index, row] of rows.entries()) {
      if (!rowRefusals.has(index)) probed.set(JSON.stringify(row.key), row.key);
    }
    const categories = keyColumns.map(
      (column) => (columns[column.resultIndex] as SqlColumn).category
    );
    const shared = await sharedKeys(
      query,
      select,
      keyColumns,
      categories,
      [...probed.values()],
      deadline
    );
    for (const [index, row] of rows.entries()) {
      if (!rowRefusals.has(index) && shared.has(JSON.stringify(row.key))) {
        rowRefusals.set(index, 'duplicate-key');
      }
    }
    if (now() > deadline) return refused('capture');
    const editColumns: SqlEditColumn[] = columns.map((column, i) => {
      const attribute = attributes[columnOf[i] as number] as ClickhouseEditAttribute;
      const facts = columnTypeFacts(attribute.type);
      return {
        columnId: column.id,
        name: attribute.name,
        attnum: attribute.position,
        type: attribute.type,
        refusal: columnRefusal(attribute, readByEngine),
        ...(facts.enumLabels ? { enumLabels: facts.enumLabels } : {}),
        ...(attribute.defaultKind.toUpperCase() === 'DEFAULT' ? { hasDefault: true } : {})
      };
    });
    return {
      ok: true,
      capture: {
        relation: { schema: select.database, name: select.table },
        database: select.database,
        table: select.table,
        fingerprint,
        keyColumns,
        attributes,
        columnOf,
        columns: editColumns,
        insert: insertOf(attributes, columns),
        canDelete: true,
        rows,
        rowRefusals,
        timezone: input.timezone,
        ...(rowPolicy === 'unread' ? { rowPolicy } : {})
      }
    };
  } catch (error) {
    if (input.signal.aborted) throw error;
    return refused('capture');
  }
}
