/**
 * The statements of a ClickHouse grid batch, pure and in canonical order, so shuffled input gives
 * the same digest. Reads check rows and values before one DELETE, one ALTER UPDATE and one INSERT,
 * then a read after. Each write names the old cell texts, so a row changed elsewhere matches
 * nothing. Values are literals, checked before any statement exists.
 */
import { createHash } from 'node:crypto';
import { editBaseType } from '@shared/providers/clickhouse/clickhouseEnum';
import { CH_MUTATION_LIMITS } from '@shared/providers/clickhouse/clickhouseLimits';
import { quoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import type {
  PgEditValue,
  PgMutationInput,
  PgPreviewStatement,
  PgRowChange
} from '@shared/providers/postgresql/postgresqlEdit';
import { COLUMN_EDIT_REFUSAL_TEXT, ROW_EDIT_REFUSAL_TEXT } from '@shared/providers/sql/sqlEdit';
import { EditInputError } from '../../sql/writes/editInputError';
import {
  isNullableType,
  LONE_SURROGATE,
  textRefusal,
  unwrapType
} from '../transfer/clickhouseImportStatements';
import type { ClickhouseEditAttribute, ClickhouseEditCapture } from './clickhouseEditCapture';
import { columnTypeFacts } from './clickhouseEditTypes';
import { zoneOfType } from './clickhouseTimeRange';
import { stringLiteral, valueLiteral } from './clickhouseValueLiteral';

export { EditInputError };

/** What the builder reads of a snapshot (`EditSnapshot<ClickhouseEditCapture>`). */
export interface ClickhouseEditBatchSource {
  snapshotId: string;
  capture: ClickhouseEditCapture;
  /** A row token's place in the result. */
  rowOf: ReadonlyMap<string, number>;
}

/** One change after the sort: what the apply needs to give it a status. */
export interface ClickhouseEditChange {
  changeIndex: number;
  kind: PgRowChange['kind'];
  target: { rowToken: string } | { draftId: string };
  /** The snapshot's row of an update or a delete; null for a new row. */
  row: number | null;
  /** Key texts; null when the server fills a key column, so the read after cannot find it. */
  key: string[] | null;
  /** The columns the change sets and their new values, by position. */
  cells: { column: string; value: PgEditValue }[];
  /** Each cell's column in the values read; null for NULL and DEFAULT. */
  probes: (number | null)[];
  /** The set columns the update's guard leaves out: their old value has no exact text. */
  unguarded: string[];
}

/** The kinds of the stages that write. */
export type ClickhouseWriteKind = 'delete' | 'update' | 'insert';

/** One request of the apply, in the order it runs. */
export interface ClickhouseEditStage {
  /** Reads before the writes (`check`, `values`, `baseline`), the writes, then `confirm`. */
  kind: 'check' | 'values' | 'baseline' | ClickhouseWriteKind | 'confirm';
  sql: string;
  /** The changes the stage acts on or reads, in canonical order. */
  changeIndexes: number[];
  /** A values read only: the type of each column it reads. */
  types?: string[];
}

export const isWriteStage = (
  stage: ClickhouseEditStage
): stage is ClickhouseEditStage & { kind: ClickhouseWriteKind } =>
  stage.kind === 'delete' || stage.kind === 'update' || stage.kind === 'insert';

/** A write stage as the review shows it: PostgreSQL's preview, with every change of the stage. */
interface ClickhousePreviewStatement extends PgPreviewStatement {
  changeIndexes: number[];
}

export interface ClickhouseEditBatch {
  changes: ClickhouseEditChange[];
  stages: ClickhouseEditStage[];
  /** One preview a write stage (delete, update, insert), in stage order. */
  previews: ClickhousePreviewStatement[];
  /** SHA-256 of the snapshot, its fingerprint and every stage's kind and text. */
  digest: string;
  /** The UTF-8 size of every new value, for the 4 MiB limit. */
  bytes: number;
}

const utf8 = (text: string) => Buffer.byteLength(text, 'utf8');

/** Byte order of two strings' UTF-8, as PostgreSQL's builder sorts. */
const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

const isTimeType = (base: string) => base === 'DateTime' || /^DateTime(?:64)?\(/.test(base);

/** A zoneless DateTime takes the read's zone. */
export function zonedType(type: string, zone: string | null): string {
  const base = editBaseType(type);
  if (zone === null || !isTimeType(base) || zoneOfType(base) !== null) return type;
  const zoned =
    base === 'DateTime'
      ? `DateTime(${stringLiteral(zone)})`
      : base.replace(/\)$/, () => `, ${stringLiteral(zone)})`);
  return type.replace(base, () => zoned);
}

/** The guard of one column, or null when its old value has no exact text. */
function oldValueGuard(
  attribute: ClickhouseEditAttribute,
  old: string | null | undefined,
  zone: string | null
): string | null {
  const name = quoteClickhouseIdentifier(attribute.name);
  if (old === undefined) return null;
  if (old === null) return `isNull(${name})`;
  const base = editBaseType(attribute.type);
  if (isTimeType(base) && zoneOfType(base) === null) {
    if (zone === null) return null;
    return `toString(${name}, ${stringLiteral(zone)}) = ${stringLiteral(old)}`;
  }
  // Decimal and FixedString compare as typed values, since `toString` drops zeros and padding.
  if (/^(?:Decimal(32|64|128|256)?|FixedString)\(/.test(base)) {
    return `${name} = CAST(${stringLiteral(old)} AS ${base})`;
  }
  return `toString(${name}) = ${stringLiteral(old)}`;
}

/** Old values of editable, non-computed, non-key columns; cut or zoneless cells have none. */
function deleteGuards(
  capture: ClickhouseEditCapture,
  captured: ClickhouseEditCapture['rows'][number],
  keyNames: ReadonlySet<string>,
  zone: string | null
): string[] {
  return capture.columns.flatMap((column, at) => {
    const attribute = capture.attributes[capture.columnOf[at] as number];
    if (!attribute || keyNames.has(attribute.name) || column.refusal === 'computed') return [];
    if (!columnTypeFacts(attribute.type).editable) return [];
    const guard = oldValueGuard(attribute, captured.cells[at], zone);
    return guard === null ? [] : [guard];
  });
}

/** Builds the batch of `input` over `source`; throws `EditInputError` for anything that does not fit. */
export function buildClickhouseEditBatch(
  source: ClickhouseEditBatchSource,
  input: PgMutationInput
): ClickhouseEditBatch {
  const { capture } = source;
  const zone = capture.timezone;
  if (input.snapshotId !== source.snapshotId) {
    throw new EditInputError('The changes belong to another result. Run the query again to edit.');
  }
  if (input.changes.length === 0) throw new EditInputError('There is no change to apply.');
  if (input.changes.length > CH_MUTATION_LIMITS.changes) {
    throw new EditInputError(
      `A batch holds at most ${CH_MUTATION_LIMITS.changes} changes; this one has ${input.changes.length}.`
    );
  }
  const byPosition = new Map(capture.attributes.map((a) => [a.position, a]));
  const columnAt = new Map(capture.columns.map((column, i) => [column.columnId, i]));
  const fieldById = new Map(capture.insert.fields.map((field) => [field.fieldId, field]));
  const keyNames = new Set(capture.keyColumns.map((column) => column.name));
  const table = `${quoteClickhouseIdentifier(capture.database)}.${quoteClickhouseIdentifier(capture.table)}`;

  let bytes = 0;
  /** The SQL of a checked value; DEFAULT and NULL as keywords. */
  const literalOf = (attribute: ClickhouseEditAttribute, value: PgEditValue): string => {
    if (value.kind === 'default') return 'DEFAULT';
    if (value.kind === 'null') {
      if (!isNullableType(attribute.type)) {
        throw new EditInputError(`${attribute.name} is not Nullable, so it cannot be NULL.`);
      }
      return 'NULL';
    }
    const size = utf8(value.text);
    if (size > CH_MUTATION_LIMITS.cellBytes) {
      throw new EditInputError(`A value of ${attribute.name} is over 1 MiB.`);
    }
    bytes += size;
    if (LONE_SURROGATE.test(value.text)) {
      throw new EditInputError(`${attribute.name} has text that is not valid Unicode.`);
    }
    const type = zonedType(attribute.type, zone);
    const refusal = textRefusal(attribute.name, unwrapType(type), value.text, zone ?? undefined);
    if (refusal) throw new EditInputError(refusal);
    // The server casts a String to an enum by its label only.
    const labels = columnTypeFacts(attribute.type).enumLabels;
    if (labels && !labels.includes(value.text)) {
      throw new EditInputError(`${attribute.name} needs one of its labels: ${labels.join(', ')}.`);
    }
    const literal = valueLiteral(type, value.text);
    if (literal === null) throw new EditInputError(`${attribute.name} cannot take this value.`);
    return literal;
  };

  type Cell = { attribute: ClickhouseEditAttribute; value: PgEditValue; sql: string; at?: number };
  type Planned = {
    kind: PgRowChange['kind'];
    order: string;
    change: PgRowChange;
    row: number | null;
    cells: Cell[];
  };
  const planned: Planned[] = [];
  const seenRows = new Set<number>();
  const seenDrafts = new Set<string>();
  for (const change of input.changes) {
    if (change.kind === 'insert') {
      if (capture.insert.refusal) {
        throw new EditInputError('This table does not take new rows here.');
      }
      if (seenDrafts.has(change.draftId)) throw new EditInputError('A new row comes two times.');
      seenDrafts.add(change.draftId);
      const cells: Cell[] = [];
      for (const [fieldId, value] of Object.entries(change.values)) {
        const field = fieldById.get(fieldId);
        const attribute = field && byPosition.get(field.attnum);
        if (!field || !attribute) {
          throw new EditInputError('A new row names a column the table does not take.');
        }
        if (value.kind === 'default' && !field.hasDefault) {
          throw new EditInputError(`${field.name} has no default; it needs a value.`);
        }
        cells.push({ attribute, value, sql: literalOf(attribute, value) });
      }
      for (const field of capture.insert.fields) {
        if (field.required && !(field.fieldId in change.values)) {
          throw new EditInputError(`${field.name} needs a value in a new row.`);
        }
      }
      cells.sort((a, b) => a.attribute.position - b.attribute.position);
      planned.push({ kind: 'insert', order: change.draftId, change, row: null, cells });
      continue;
    }
    const row = source.rowOf.get(change.rowToken);
    const captured = row === undefined ? undefined : capture.rows[row];
    if (row === undefined || !captured) {
      throw new EditInputError('A changed row is not in this result. Run the query again to edit.');
    }
    const rowRefusal = capture.rowRefusals.get(row);
    if (rowRefusal) throw new EditInputError(ROW_EDIT_REFUSAL_TEXT[rowRefusal]);
    if (seenRows.has(row)) throw new EditInputError('A row has two changes.');
    seenRows.add(row);
    const order = JSON.stringify(captured.key);
    if (change.kind === 'delete') {
      if (!capture.canDelete) throw new EditInputError('The login may not delete rows here.');
      planned.push({ kind: 'delete', order, change, row, cells: [] });
      continue;
    }
    const cells: Cell[] = [];
    for (const [columnId, value] of Object.entries(change.values)) {
      const at = columnAt.get(columnId);
      const column = at === undefined ? undefined : capture.columns[at];
      const attribute =
        at === undefined ? undefined : capture.attributes[capture.columnOf[at] as number];
      if (at === undefined || !column || !attribute) {
        throw new EditInputError('A change names a column the result does not have.');
      }
      if (keyNames.has(attribute.name)) {
        throw new EditInputError(`${attribute.name}: ${COLUMN_EDIT_REFUSAL_TEXT.key}`);
      }
      if (column.refusal) {
        throw new EditInputError(`${attribute.name}: ${COLUMN_EDIT_REFUSAL_TEXT[column.refusal]}`);
      }
      if (value.kind === 'default') {
        throw new EditInputError(`${attribute.name}: DEFAULT works only in a new row.`);
      }
      cells.push({ attribute, value, sql: literalOf(attribute, value), at });
    }
    if (cells.length === 0) throw new EditInputError('An update changes no column.');
    cells.sort((a, b) => a.attribute.position - b.attribute.position);
    planned.push({ kind: 'update', order, change, row, cells });
  }
  if (bytes > CH_MUTATION_LIMITS.batchBytes) {
    throw new EditInputError('The changes are over 4 MiB together.');
  }

  const rank = { delete: 0, update: 1, insert: 2 } as const;
  planned.sort((a, b) => rank[a.kind] - rank[b.kind] || byteOrder(a.order, b.order));

  // The key: each column's literal in key order, compared as one tuple or one column.
  const keyTypes = capture.keyColumns.map((column) => zonedType(column.type, zone));
  const keyLiterals = (texts: readonly string[]): string[] =>
    texts.map((text, k) => {
      const literal = valueLiteral(keyTypes[k] as string, text);
      if (literal === null) throw new EditInputError('A key is no value of its type.');
      return literal;
    });
  const keyNamesSql = capture.keyColumns.map((column) => quoteClickhouseIdentifier(column.name));
  const single = keyNamesSql.length === 1;
  const keyTuple = (literals: readonly string[]) =>
    single ? (literals[0] as string) : `(${literals.join(', ')})`;
  const keyIn = (tuples: readonly string[]) =>
    `${single ? keyNamesSql[0] : `(${keyNamesSql.join(', ')})`} IN (${tuples.join(', ')})`;
  const resultColumns = capture.columns
    .map((column) => quoteClickhouseIdentifier(column.name))
    .join(', ');
  const readOf = (tuples: readonly string[]) =>
    `SELECT ${resultColumns} FROM ${table} WHERE ${keyIn(tuples)}`;

  const changes: ClickhouseEditChange[] = [];
  const tupleOf: (string | null)[] = [];
  const updateCommands: string[] = [];
  const deleteMatches: string[] = [];
  // The values read: each new value cast to its column's type, as the read after reads the cell.
  const probeSql: string[] = [];
  const probeTypes: string[] = [];
  for (const [changeIndex, plan] of planned.entries()) {
    const change = plan.change;
    let key: string[] | null = null;
    const unguarded: string[] = [];
    const probes = plan.cells.map(({ attribute, value, sql }) => {
      if (value.kind !== 'value') return null;
      const type = zonedType(attribute.type, zone);
      // `valueLiteral` casts most types to this same type already; a bare number or string not.
      const typed = sql.startsWith('CAST(') ? sql : `CAST(${sql} AS ${type})`;
      probeSql.push(`${typed} AS v${probeSql.length}`);
      probeTypes.push(type);
      return probeSql.length - 1;
    });
    if (plan.row !== null) {
      const captured = capture.rows[plan.row] as ClickhouseEditCapture['rows'][number];
      key = captured.key;
      const literals = keyLiterals(key);
      const where = literals.map((literal, k) => `${keyNamesSql[k]} = ${literal}`);
      if (plan.kind === 'update') {
        const sets = plan.cells.map(
          ({ attribute, sql }) => `${quoteClickhouseIdentifier(attribute.name)} = ${sql}`
        );
        for (const { attribute, at } of plan.cells) {
          const guard = oldValueGuard(attribute, captured.cells[at as number], zone);
          if (guard === null) unguarded.push(attribute.name);
          else where.push(guard);
        }
        updateCommands.push(`UPDATE ${sets.join(', ')} WHERE ${where.join(' AND ')}`);
      } else {
        // A delete names the old value of each cell it can, as an update does: a row another
        // session changed after the check matches nothing.
        where.push(...deleteGuards(capture, captured, keyNames, zone));
        deleteMatches.push(`(${where.join(' AND ')})`);
      }
      tupleOf.push(keyTuple(literals));
    } else {
      // A new row is found again by the key it was given; a key left to the server cannot be.
      const texts = capture.keyColumns.map((column) => {
        const cell = plan.cells.find((c) => c.attribute.name === column.name);
        return cell?.value.kind === 'value' ? cell.value.text : null;
      });
      key = texts.every((text) => text !== null) ? (texts as string[]) : null;
      tupleOf.push(key === null ? null : keyTuple(keyLiterals(key)));
    }
    changes.push({
      changeIndex,
      kind: plan.kind,
      target:
        change.kind === 'insert' ? { draftId: change.draftId } : { rowToken: change.rowToken },
      row: plan.row,
      key,
      cells: plan.cells.map(({ attribute, value }) => ({ column: attribute.name, value })),
      probes,
      unguarded
    });
  }

  const indexesOf = (kind: ClickhouseEditChange['kind']) =>
    changes.filter((change) => change.kind === kind).map((change) => change.changeIndex);
  const tuplesOf = (indexes: readonly number[]) =>
    indexes.flatMap((i) => (tupleOf[i] ? [tupleOf[i] as string] : []));
  const deletes = indexesOf('delete');
  const updates = indexesOf('update');
  const inserts = indexesOf('insert');
  const stages: ClickhouseEditStage[] = [];
  const rowChanges = [...deletes, ...updates];
  if (rowChanges.length > 0) {
    stages.push({ kind: 'check', sql: readOf(tuplesOf(rowChanges)), changeIndexes: rowChanges });
  }
  if (probeSql.length > 0) {
    const probed = changes.filter((c) => c.probes.some((p) => p !== null));
    stages.push({
      kind: 'values',
      sql: `SELECT ${probeSql.join(', ')}`,
      changeIndexes: probed.map((c) => c.changeIndex),
      types: probeTypes
    });
  }
  // The rows that hold a new row's key before the INSERT: a sorting key is not unique, so a row
  // the read after finds can be an old one.
  const keyedInserts = inserts.filter((i) => tupleOf[i]);
  if (keyedInserts.length > 0) {
    stages.push({
      kind: 'baseline',
      sql: readOf(tuplesOf(keyedInserts)),
      changeIndexes: keyedInserts
    });
  }
  if (deletes.length > 0) {
    stages.push({
      kind: 'delete',
      sql: `DELETE FROM ${table} WHERE ${deleteMatches.join(' OR ')}`,
      changeIndexes: deletes
    });
  }
  if (updates.length > 0) {
    stages.push({
      kind: 'update',
      sql: `ALTER TABLE ${table} ${updateCommands.join(', ')}`,
      changeIndexes: updates
    });
  }
  if (inserts.length > 0) {
    stages.push({ kind: 'insert', sql: insertSql(table, planned), changeIndexes: inserts });
  }
  const confirmed = changes.filter((c) => tupleOf[c.changeIndex]).map((c) => c.changeIndex);
  if (confirmed.length > 0) {
    stages.push({ kind: 'confirm', sql: readOf(tuplesOf(confirmed)), changeIndexes: confirmed });
  }

  const previews = stages.flatMap((stage): ClickhousePreviewStatement[] => {
    if (!isWriteStage(stage)) return [];
    const first = changes[stage.changeIndexes[0] as number] as ClickhouseEditChange;
    return [
      {
        changeIndex: first.changeIndex,
        changeIndexes: stage.changeIndexes,
        kind: stage.kind,
        sql: stage.sql,
        parameters: [],
        target: first.target,
        cells: stage.changeIndexes.flatMap((i) => (changes[i] as ClickhouseEditChange).cells)
      }
    ];
  });

  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        source.snapshotId,
        capture.fingerprint,
        stages.map((stage) => [stage.kind, stage.sql])
      ])
    )
    .digest('hex');
  return { changes, stages, previews, digest, bytes };
}

/** Unnamed columns get DEFAULT if they have one, else NULL. */
function insertSql(
  table: string,
  planned: readonly {
    kind: PgRowChange['kind'];
    cells: { attribute: ClickhouseEditAttribute; sql: string }[];
  }[]
): string {
  const rows = planned.filter((plan) => plan.kind === 'insert');
  const named = new Map<number, ClickhouseEditAttribute>();
  for (const row of rows) {
    for (const { attribute } of row.cells) named.set(attribute.position, attribute);
  }
  const attributes = [...named.values()].sort((a, b) => a.position - b.position);
  if (attributes.length === 0) throw new EditInputError('A new row sets no column.');
  const filler = (attribute: ClickhouseEditAttribute) =>
    attribute.defaultKind.toUpperCase() === 'DEFAULT' ? 'DEFAULT' : 'NULL';
  const values = rows.map((row) => {
    const sqlOf = new Map(row.cells.map((cell) => [cell.attribute.position, cell.sql]));
    const list = attributes.map((a) => sqlOf.get(a.position) ?? filler(a));
    return `(${list.join(', ')})`;
  });
  const names = attributes.map((a) => quoteClickhouseIdentifier(a.name)).join(', ');
  return `INSERT INTO ${table} (${names}) VALUES ${values.join(', ')}`;
}
