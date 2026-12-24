/**
 * The statements of a batch of grid changes. Pure: from an edit snapshot and the client's staged
 * changes it checks every value against its column's codec and the limits, puts the changes in the
 * canonical order, and builds one parameterized statement a change with its preview and the batch
 * digest.
 *
 * - **Order.** Deletes, then updates, then inserts; deletes and updates by their row's key
 *   encoding, inserts by their draft ID's bytes; the columns of a change by attnum. `changeIndex`
 *   is the place after the sort, so shuffled input gives the same batch and digest.
 * - **Predicates.** An update or a delete names `ONLY` the table, every key column, and
 *   the row's `tableoid`, `xmin` and `ctid` from the snapshot: a row another session changed since
 *   the read matches nothing.
 * - **Values.** Each value is a text parameter cast to the column's catalog
 *   type, so no value goes through a JavaScript number; NULL is a null parameter; DEFAULT is the
 *   keyword in the text. An insert of defaults only is `DEFAULT VALUES`, never `ON CONFLICT`.
 * - **Refusals.** A token the snapshot does not hold, a column or a field
 *   that may not be written, a value its codec refuses, a required field with no value, a second
 *   change of one row, and a batch over the limits fail before any statement exists.
 */
import { createHash } from 'node:crypto';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import {
  PG_MUTATION_LIMITS,
  type PgEditValue,
  type PgMutationInput,
  type PgPreviewParameter,
  type PgPreviewStatement,
  type PgRowChange
} from '@shared/providers/postgresql/postgresqlEdit';
import { EditInputError } from '../../sql/writes/editInputError';
import type { EditAttribute, EditCapture } from './postgresqlEditCapture';

// The refusal lives with every engine's grid edits; its importers here keep their path.
export { EditInputError } from '../../sql/writes/editInputError';

/** One built statement: its text, its values and what the review shows. */
export interface EditStatement {
  changeIndex: number;
  kind: 'update' | 'delete' | 'insert';
  text: string;
  values: (string | null)[];
  preview: PgPreviewStatement;
}

export interface EditBatch {
  statements: EditStatement[];
  /** SHA-256 of the snapshot, its fingerprint and every statement with its values. */
  digest: string;
  /** The UTF-8 size of every value, for the 4 MiB limit. */
  bytes: number;
}

/** What the builder reads of a snapshot. */
export interface EditBatchSource {
  snapshotId: string;
  capture: EditCapture;
  /** A row token's place in the result. */
  rowOf: ReadonlyMap<string, number>;
}

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const SPECIAL_NUMBER = /^(nan|[+-]?infinity|[+-]?inf)$/i;
const BOOLEAN = /^(t|f|true|false|y|n|yes|no|on|off|1|0)$/i;
const UUID = /^\{?[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}\}?$/i;
const BYTEA_HEX = /^\\x([0-9a-fA-F]{2})*$/;

/** Why the codec of `attribute` refuses `text`, or null. The server checks the rest at apply. */
export function codecRefusal(attribute: EditAttribute, text: string): string | null {
  const name = attribute.name;
  switch (attribute.typeOid) {
    case 16:
      return BOOLEAN.test(text.trim()) ? null : `${name} needs true or false.`;
    case 20:
    case 21:
    case 23:
      return INTEGER.test(text.trim()) ? null : `${name} needs a whole number.`;
    case 1700:
      // PostgreSQL 14 and later store numeric infinity.
      return DECIMAL.test(text.trim()) || /^(nan|[+-]?infinity)$/i.test(text.trim())
        ? null
        : `${name} needs a number.`;
    case 700:
    case 701:
      return DECIMAL.test(text.trim()) || SPECIAL_NUMBER.test(text.trim())
        ? null
        : `${name} needs a number.`;
    case 2950:
      return UUID.test(text.trim()) ? null : `${name} needs a UUID.`;
    case 114:
    case 3802:
      try {
        JSON.parse(text);
        return null;
      } catch {
        return `${name} needs valid JSON.`;
      }
    case 17:
      return BYTEA_HEX.test(text) ? null : `${name} needs hex bytes, as \\x0a1b.`;
    case 1082:
    case 1083:
    case 1266:
    case 1114:
    case 1184:
    case 1186:
      return text.trim() === '' ? `${name} needs a value.` : null;
    default:
      // Text types and enums: the server checks an enum's label at apply.
      if (attribute.typtype === 'e') return text === '' ? `${name} needs a label.` : null;
      if (attribute.typcategory === 'S' || [25, 1043, 1042, 19].includes(attribute.typeOid)) {
        return null;
      }
      // An array, a domain, a range or a composite: its input function checks the literal.
      if (['c', 'd', 'r', 'm'].includes(attribute.typtype) || attribute.typcategory === 'A') {
        return null;
      }
      return `${name} cannot be edited yet.`;
  }
}

const utf8 = (text: string) => Buffer.byteLength(text, 'utf8');

/** Byte order of two strings' UTF-8, the order of draft IDs. */
const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Builds the batch of `input` over `source`; throws `EditInputError` for anything that does not fit. */
export function buildEditBatch(source: EditBatchSource, input: PgMutationInput): EditBatch {
  const { capture } = source;
  if (input.snapshotId !== source.snapshotId) {
    throw new EditInputError('The changes belong to another result. Run the query again to edit.');
  }
  if (input.changes.length === 0) throw new EditInputError('There is no change to apply.');
  if (input.changes.length > PG_MUTATION_LIMITS.changes) {
    throw new EditInputError(
      `A batch holds at most ${PG_MUTATION_LIMITS.changes} changes; this one has ${input.changes.length}.`
    );
  }
  const byAttnum = new Map(capture.attributes.map((attribute) => [attribute.attnum, attribute]));
  const columnById = new Map(capture.columns.map((column) => [column.columnId, column]));
  const fieldById = new Map(capture.insert.fields.map((field) => [field.fieldId, field]));
  const keyAttributes = capture.keyAttnums.map((attnum) => byAttnum.get(attnum) as EditAttribute);
  const table = `${quoteIdentifier(capture.relation.schema)}.${quoteIdentifier(capture.relation.name)}`;
  const returning = capture.columns.map((column) => quoteIdentifier(column.name)).join(', ');

  let bytes = 0;
  const checked = (attribute: EditAttribute, value: PgEditValue): PgEditValue => {
    if (value.kind !== 'value') return value;
    const size = utf8(value.text);
    if (size > PG_MUTATION_LIMITS.cellBytes) {
      throw new EditInputError(`A value of ${attribute.name} is over 1 MiB.`);
    }
    bytes += size;
    const refusal = codecRefusal(attribute, value.text);
    if (refusal) throw new EditInputError(refusal);
    return value;
  };

  type Planned = {
    kind: PgRowChange['kind'];
    order: string;
    change: PgRowChange;
    row?: number;
    cells: { attribute: EditAttribute; value: PgEditValue }[];
  };
  const planned: Planned[] = [];
  const seenRows = new Set<string>();
  const seenDrafts = new Set<string>();
  for (const change of input.changes) {
    if (change.kind === 'insert') {
      if (capture.insert.refusal)
        throw new EditInputError('This table does not take new rows here.');
      if (seenDrafts.has(change.draftId)) throw new EditInputError('A new row comes two times.');
      seenDrafts.add(change.draftId);
      const cells: Planned['cells'] = [];
      for (const [fieldId, value] of Object.entries(change.values)) {
        const field = fieldById.get(fieldId);
        if (!field) throw new EditInputError('A new row names a column the table does not take.');
        const attribute = byAttnum.get(field.attnum) as EditAttribute;
        if (value.kind === 'default' && !field.hasDefault && field.required) {
          throw new EditInputError(`${field.name} has no default; it needs a value.`);
        }
        cells.push({ attribute, value: checked(attribute, value) });
      }
      for (const field of capture.insert.fields) {
        if (!field.required) continue;
        const value = change.values[field.fieldId];
        if (!value || value.kind === 'null') {
          throw new EditInputError(`${field.name} needs a value in a new row.`);
        }
      }
      cells.sort((a, b) => a.attribute.attnum - b.attribute.attnum);
      planned.push({ kind: 'insert', order: change.draftId, change, cells });
      continue;
    }
    const row = source.rowOf.get(change.rowToken);
    if (row === undefined) {
      throw new EditInputError('A changed row is not in this result. Run the query again to edit.');
    }
    if (seenRows.has(change.rowToken)) throw new EditInputError('A row has two changes.');
    seenRows.add(change.rowToken);
    const order = JSON.stringify(capture.rows[row]!.key);
    if (change.kind === 'delete') {
      if (!capture.canDelete) throw new EditInputError('The login may not delete rows here.');
      planned.push({ kind: 'delete', order, change, row, cells: [] });
      continue;
    }
    const cells: Planned['cells'] = [];
    for (const [columnId, value] of Object.entries(change.values)) {
      const column = columnById.get(columnId);
      if (!column) throw new EditInputError('A change names a column the result does not have.');
      if (column.refusal) {
        throw new EditInputError(`${column.name} cannot be changed here (${column.refusal}).`);
      }
      const attribute = byAttnum.get(column.attnum) as EditAttribute;
      cells.push({ attribute, value: checked(attribute, value) });
    }
    if (cells.length === 0) throw new EditInputError('An update changes no column.');
    cells.sort((a, b) => a.attribute.attnum - b.attribute.attnum);
    planned.push({ kind: 'update', order, change, row, cells });
  }
  if (bytes > PG_MUTATION_LIMITS.batchBytes) {
    throw new EditInputError('The changes are over 4 MiB together.');
  }

  const rank = { delete: 0, update: 1, insert: 2 } as const;
  planned.sort(
    (a, b) =>
      rank[a.kind] - rank[b.kind] ||
      // Rows by their key encoding and inserts by draft ID, both in UTF-8 byte order.
      byteOrder(a.order, b.order)
  );

  const statements = planned.map((plan, changeIndex): EditStatement => {
    const values: (string | null)[] = [];
    const parameters: PgPreviewParameter[] = [];
    const bind = (type: string, text: string | null, version = false) => {
      values.push(text);
      parameters.push(
        version
          ? { index: values.length, type, text: null, version: true }
          : { index: values.length, type, text }
      );
      return `$${values.length}::${type}`;
    };
    const valueSql = (attribute: EditAttribute, value: PgEditValue) =>
      value.kind === 'default'
        ? 'DEFAULT'
        : bind(attribute.type, value.kind === 'null' ? null : value.text);
    const where = () => {
      const captured = capture.rows[plan.row as number]!;
      const keys = keyAttributes.map(
        (attribute, k) =>
          `${quoteIdentifier(attribute.name)} OPERATOR(pg_catalog.=) ${bind(attribute.keyType, captured.key[k]!)}`
      );
      return [
        ...keys,
        `tableoid OPERATOR(pg_catalog.=) ${bind('pg_catalog.oid', captured.tableoid, true)}`,
        `xmin OPERATOR(pg_catalog.=) ${bind('pg_catalog.xid', captured.xmin, true)}`,
        `ctid OPERATOR(pg_catalog.=) ${bind('pg_catalog.tid', captured.ctid, true)}`
      ].join(' AND ');
    };
    let text: string;
    if (plan.kind === 'delete') {
      text = `DELETE FROM ONLY ${table} WHERE ${where()} RETURNING ${returning}`;
    } else if (plan.kind === 'update') {
      const sets = plan.cells
        .map(
          ({ attribute, value }) =>
            `${quoteIdentifier(attribute.name)} = ${valueSql(attribute, value)}`
        )
        .join(', ');
      text = `UPDATE ONLY ${table} SET ${sets} WHERE ${where()} RETURNING ${returning}`;
    } else if (plan.cells.length === 0) {
      text = `INSERT INTO ${table} DEFAULT VALUES RETURNING ${returning}`;
    } else {
      const names = plan.cells.map(({ attribute }) => quoteIdentifier(attribute.name)).join(', ');
      const list = plan.cells.map(({ attribute, value }) => valueSql(attribute, value)).join(', ');
      text = `INSERT INTO ${table} (${names}) VALUES (${list}) RETURNING ${returning}`;
    }
    const change = plan.change;
    return {
      changeIndex,
      kind: plan.kind,
      text,
      values,
      preview: {
        changeIndex,
        kind: plan.kind,
        sql: text,
        parameters,
        target:
          change.kind === 'insert' ? { draftId: change.draftId } : { rowToken: change.rowToken },
        cells: plan.cells.map(({ attribute, value }) => ({ column: attribute.name, value }))
      }
    };
  });

  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        source.snapshotId,
        capture.fingerprint,
        statements.map((statement) => [statement.kind, statement.text, statement.values])
      ])
    )
    .digest('hex');
  return { statements, digest, bytes };
}
