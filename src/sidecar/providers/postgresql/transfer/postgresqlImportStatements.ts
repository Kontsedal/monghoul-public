/**
 * The statements and the transaction body of an Import into Table batch.
 *
 * One batch is one `INSERT ... VALUES (...), (...)` with every value a bound text parameter cast to
 * its column's type (`$n::<format_type>`, as the grid's statements); an upsert adds
 * `ON CONFLICT (<key>) DO UPDATE SET` the mapped columns. The body pins `search_path`, takes the
 * table's ROW EXCLUSIVE lock, reads the catalog fingerprint again under it, clears the table first
 * for Clear table, then insert, and runs the INSERT under a savepoint. When the server refuses it,
 * the body goes back to the savepoint and finds the first row the server refuses: it sends the
 * rows in halves, so a batch of 500 rows takes about 10 savepoints, not 500. An upsert that
 * changes one row twice asks the server which key repeats, because `1` and `01` are one integer
 * key. That error names the row (`changeIndex`) and the
 * batch rolls back. Nothing of a refused batch stays. When the first row is refused, an INSERT of
 * no row tells a statement's failure (a statement trigger) from the row's: a statement's failure
 * names the batch, not its first row.
 */
import type { WriteStrategy } from '@shared/dataTransfer';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { SCHEMA_CHANGED } from '@shared/providers/providerErrors';
import { SQL_IMPORT_MAX_CELL_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  IMPORT_TABLE_CHANGED_TEXT,
  plainCell,
  type SqlImportCell,
  type SqlImportColumn
} from '@shared/providers/sql/sqlTableImport';
import type pg from 'pg';
import type { ResultField } from '../contract/postgresqlResult';
import { type EditAttribute, readEditCatalog } from '../writes/postgresqlEditCapture';
import { codecRefusal } from '../writes/postgresqlEditStatements';
import { executeWriteStatement, type WriteStatementOutput } from '../writes/postgresqlWriteQuery';
import { RollBack } from '../writes/postgresqlWrites';

/** A column as the import reads it from the live catalog. */
export interface PgImportAttribute extends EditAttribute {
  /** The full type the window shows, with its modifier; `type` is the cast. */
  displayType: string;
  notNull: boolean;
  hasDefault: boolean;
  /** `a`: GENERATED ALWAYS AS IDENTITY; `d`: BY DEFAULT; empty: none. */
  identity: string;
  /** `s`: a stored generated column; empty: none. */
  generated: string;
  canInsert: boolean;
}

/** The table of an import: what `describe` read, for the statements and the body. */
export interface PgImportEngine {
  relationOid: string;
  schema: string;
  name: string;
  /** `r` a table, `p` a partitioned table. */
  relkind: string;
  attributes: PgImportAttribute[];
  /** The primary key's column names, in key order. */
  key: string[];
  fingerprint: string;
}

/** Why the import cannot write a column, or null. */
function importRefusal(attribute: PgImportAttribute): string | null {
  if (attribute.generated !== '') return `${attribute.name} is a generated column.`;
  if (attribute.identity === 'a') return `${attribute.name} is GENERATED ALWAYS AS IDENTITY.`;
  if (!attribute.canInsert) return `You have no INSERT privilege on ${attribute.name}.`;
  return null;
}

/** The columns as the window's map offers them. */
export function importColumnsOf(engine: PgImportEngine): SqlImportColumn[] {
  const key = new Set(engine.key);
  return engine.attributes.map((attribute) => ({
    name: attribute.name,
    type: attribute.displayType,
    nullable: !attribute.notNull,
    hasDefault: attribute.hasDefault || attribute.identity === 'd',
    inKey: key.has(attribute.name),
    refusal: importRefusal(attribute)
  }));
}

const tableOf = (engine: Pick<PgImportEngine, 'schema' | 'name'>) =>
  `${quoteIdentifier(engine.schema)}.${quoteIdentifier(engine.name)}`;

/**
 * The clear of Clear table, then insert: a plain table's own rows only (`ONLY`), never an
 * inheritance child's. A partitioned table clears its partitions,
 * which hold its rows.
 */
function clearStatementOf(engine: Pick<PgImportEngine, 'schema' | 'name' | 'relkind'>): string {
  return engine.relkind === 'p'
    ? `TRUNCATE TABLE ${tableOf(engine)}`
    : `TRUNCATE TABLE ONLY ${tableOf(engine)}`;
}

function attributesOf(engine: PgImportEngine, columns: readonly string[]): PgImportAttribute[] {
  const byName = new Map(engine.attributes.map((attribute) => [attribute.name, attribute]));
  return columns.map((name) => {
    const attribute = byName.get(name);
    if (!attribute) throw new Error(`The table has no column ${name}.`);
    return attribute;
  });
}

/** An upsert's conflict clause; an insert has none. */
function conflictOf(
  engine: PgImportEngine,
  columns: readonly string[],
  strategy: WriteStrategy
): string {
  if (strategy !== 'upsert') return '';
  const key = new Set(engine.key);
  const target = engine.key.map(quoteIdentifier).join(', ');
  const set = columns.filter((name) => !key.has(name));
  if (set.length === 0) return ` ON CONFLICT (${target}) DO NOTHING`;
  const assignments = set
    .map((name) => `${quoteIdentifier(name)} = EXCLUDED.${quoteIdentifier(name)}`)
    .join(', ');
  return ` ON CONFLICT (${target}) DO UPDATE SET ${assignments}`;
}

/** The INSERT of `rows` rows of `columns`, each value a bound parameter cast to its type. */
export function importStatement(
  engine: PgImportEngine,
  columns: readonly string[],
  rows: number,
  strategy: WriteStrategy
): string {
  const attributes = attributesOf(engine, columns);
  const names = columns.map(quoteIdentifier).join(', ');
  let parameter = 0;
  const tuples: string[] = [];
  for (let row = 0; row < rows; row++) {
    tuples.push(`(${attributes.map((a) => `$${++parameter}::${a.type}`).join(', ')})`);
  }
  return `INSERT INTO ${tableOf(engine)} (${names}) VALUES ${tuples.join(', ')}${conflictOf(engine, columns, strategy)}`;
}

/**
 * The INSERT of no row, with the batch's columns and conflict clause. The server still fires the
 * table's statement triggers for it, so a refusal of it is the statement's, not a row's. It runs
 * only on a path that throws, so the batch's transaction always rolls back after it.
 */
export function emptyImportStatement(
  engine: PgImportEngine,
  columns: readonly string[],
  strategy: WriteStrategy
): string {
  const attributes = attributesOf(engine, columns);
  const names = columns.map(quoteIdentifier).join(', ');
  const nulls = attributes.map((attribute) => `NULL::${attribute.type}`).join(', ');
  return `INSERT INTO ${tableOf(engine)} (${names}) SELECT ${nulls} WHERE false${conflictOf(engine, columns, strategy)}`;
}

/** The statement the review plans and the confirm shows: NULLs, or the TRUNCATE. */
export function reviewStatementOf(
  engine: PgImportEngine,
  columns: readonly string[],
  strategy: WriteStrategy
): string {
  if (strategy === 'drop-insert') return clearStatementOf(engine);
  const names = columns.map(quoteIdentifier).join(', ');
  const nulls = columns.map(() => 'NULL').join(', ');
  return `INSERT INTO ${tableOf(engine)} (${names}) VALUES (${nulls})${conflictOf(engine, columns, strategy)}`;
}

const JSON_TYPES = new Set([114, 3802]);

/**
 * Why `text` cannot be `attribute`'s value. The grid's codec, except for a type the grid does not
 * edit yet (xml, money, a geometric type): the server reads that one, and the body names its row.
 */
export function importCodecRefusal(attribute: EditAttribute, text: string): string | null {
  const refusal = codecRefusal(attribute, text);
  return refusal === `${attribute.name} cannot be edited yet.` ? null : refusal;
}

/** One value as its parameter, or why it cannot be one. */
function parameterOf(
  attribute: PgImportAttribute,
  value: SqlImportCell
): { value: string | null } | { refusal: string } {
  // A JSON file's string is a JSON string for a json column, else its text.
  const cell =
    value !== null &&
    typeof value === 'object' &&
    'jsonString' in value &&
    JSON_TYPES.has(attribute.typeOid)
      ? { json: JSON.stringify(value.jsonString) }
      : plainCell(value);
  if (cell === null) return { value: null };
  if (typeof cell === 'object') {
    // An object or a list is JSON text: only a json or jsonb column takes it.
    if (!JSON_TYPES.has(attribute.typeOid)) {
      return { refusal: `${attribute.name} needs one value, not an object or a list.` };
    }
    // The cell limit holds for JSON text too.
    if (Buffer.byteLength(cell.json, 'utf8') > SQL_IMPORT_MAX_CELL_BYTES) {
      return { refusal: `${attribute.name} has a value over 1 MiB.` };
    }
    return { value: cell.json };
  }
  if (Buffer.byteLength(cell, 'utf8') > SQL_IMPORT_MAX_CELL_BYTES) {
    return { refusal: `${attribute.name} has a value over 1 MiB.` };
  }
  const refusal = importCodecRefusal(attribute, cell);
  return refusal === null ? { value: cell } : { refusal };
}

/** The parameters of a batch, row by row, or the first row the codec or the key check refuses. */
export function importParameters(
  engine: PgImportEngine,
  columns: readonly string[],
  rows: readonly (readonly SqlImportCell[])[],
  strategy: WriteStrategy
):
  | { ok: true; values: (string | null)[] }
  | { ok: false; rowIndex: number; message: string; repeats?: number } {
  const attributes = attributesOf(engine, columns);
  const keyAt = strategy === 'upsert' ? engine.key.map((name) => columns.indexOf(name)) : [];
  const keys = new Map<string, number>();
  const values: (string | null)[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] ?? [];
    const rowValues: (string | null)[] = [];
    for (let at = 0; at < attributes.length; at++) {
      const parameter = parameterOf(attributes[at] as PgImportAttribute, row[at] ?? null);
      if ('refusal' in parameter) return { ok: false, rowIndex, message: parameter.refusal };
      rowValues.push(parameter.value);
    }
    if (keyAt.length > 0) {
      // PostgreSQL refuses one statement that upserts a key twice: the row is named here.
      const key = JSON.stringify(keyAt.map((at) => rowValues[at] ?? null));
      const earlier = keys.get(key);
      if (earlier !== undefined) {
        return {
          ok: false,
          rowIndex,
          message: 'Its key repeats an earlier row.',
          repeats: earlier
        };
      }
      keys.set(key, rowIndex);
    }
    values.push(...rowValues);
  }
  return { ok: true, values };
}

/** A server's ErrorResponse; a stop, a timeout or a socket error is none. */
const isServerError = (error: unknown) =>
  typeof (error as { severity?: unknown } | null)?.severity === 'string';

/** The transaction body of one batch (see the header). */
export function importBody(input: {
  engine: PgImportEngine;
  /** The fingerprint of the preview: a table that changed since rolls back. */
  fingerprint: string;
  columns: readonly string[];
  rows: number;
  values: readonly (string | null)[];
  strategy: WriteStrategy;
  clearFirst: boolean;
}) {
  const { engine, columns, rows, values, strategy } = input;
  return async (
    client: pg.Client,
    step: <T>(promise: Promise<T>) => Promise<T>,
    reservedBytes: (fields: readonly ResultField[]) => number
  ): Promise<WriteStatementOutput> => {
    await step(
      client.query("SELECT pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true)")
    );
    const table = tableOf(engine);
    // The lock an INSERT takes anyway: DDL waits until the commit, so the fingerprint holds.
    await step(client.query(`LOCK TABLE ONLY ${table} IN ROW EXCLUSIVE MODE`));
    const catalog = await step(readEditCatalog(client, engine.relationOid));
    if (catalog?.fingerprint !== input.fingerprint) {
      throw new RollBack({
        code: SCHEMA_CHANGED,
        message: IMPORT_TABLE_CHANGED_TEXT,
        retryable: false
      });
    }
    if (input.clearFirst) await step(client.query(clearStatementOf(engine)));
    await step(client.query('SAVEPOINT monghoul_import'));
    try {
      const output = await step(
        executeWriteStatement(
          client,
          importStatement(engine, columns, rows, strategy),
          1,
          reservedBytes,
          values
        )
      );
      return { ...output, command: 'INSERT', rowCount: output.rowCount ?? rows };
    } catch (error) {
      if (!isServerError(error)) throw error;
      await step(client.query('ROLLBACK TO SAVEPOINT monghoul_import'));
      const locate = { client, step, reservedBytes, engine, columns, values, strategy };
      if (strategy === 'upsert' && (error as { code?: unknown }).code === CARDINALITY_VIOLATION) {
        const repeat = await repeatedKeyRow(locate, rows);
        // The row whose key the server reads as an earlier row's key names the error.
        if (repeat !== undefined) throw Object.assign(error as object, { changeIndex: repeat });
      }
      const refused = await firstRefusedRow(locate, rows);
      // The first row the server refuses names its error (`changeIndex`), unless the statement
      // with no row fails too: then the statement fails, and the batch names the error.
      if (refused?.rowIndex === 0 && (await sendPart(locate, emptyStatementOf(locate), []))) {
        throw error;
      }
      if (refused !== undefined) {
        throw Object.assign(refused.error as object, { changeIndex: refused.rowIndex });
      }
      // No row alone fails (a deferred check, a trigger on the whole set): the batch's error.
      throw error;
    }
  };
}

/** The server's code for an upsert that changes one row twice in one statement. */
const CARDINALITY_VIOLATION = '21000';

/** What the locate step needs: the open transaction and the batch. */
interface LocateInput {
  client: pg.Client;
  step: <T>(promise: Promise<T>) => Promise<T>;
  reservedBytes: (fields: readonly ResultField[]) => number;
  engine: PgImportEngine;
  columns: readonly string[];
  values: readonly (string | null)[];
  strategy: WriteStrategy;
}

const emptyStatementOf = (input: LocateInput) =>
  emptyImportStatement(input.engine, input.columns, input.strategy);

/**
 * Sends rows `from` to `to` (not included) as one INSERT under a savepoint. Answers the server's
 * error, after a roll back to the savepoint, or undefined when the rows went in and stay in.
 */
function sendRows(input: LocateInput, from: number, to: number): Promise<unknown> {
  const { engine, columns, values, strategy } = input;
  const width = columns.length;
  return sendPart(
    input,
    importStatement(engine, columns, to - from, strategy),
    values.slice(from * width, to * width)
  );
}

/** Sends one statement under a savepoint; answers the server's error, or undefined. */
async function sendPart(
  input: LocateInput,
  statement: string,
  values: readonly (string | null)[]
): Promise<unknown> {
  const { client, step } = input;
  await step(client.query('SAVEPOINT monghoul_import_part'));
  try {
    await step(executeWriteStatement(client, statement, 1, input.reservedBytes, values));
  } catch (error) {
    if (!isServerError(error)) throw error;
    await step(client.query('ROLLBACK TO SAVEPOINT monghoul_import_part'));
    await step(client.query('RELEASE SAVEPOINT monghoul_import_part'));
    return error;
  }
  await step(client.query('RELEASE SAVEPOINT monghoul_import_part'));
  return undefined;
}

/**
 * The first row of the batch the server refuses, and its error, or undefined. The search halves
 * the rows: about 10 savepoints for 500 rows, not one a row. The rows before a
 * tested part stay in, so a row that fails only after an earlier row (a repeated key) is found as
 * a row-by-row replay finds it.
 */
async function firstRefusedRow(
  input: LocateInput,
  rows: number
): Promise<{ rowIndex: number; error: unknown } | undefined> {
  let from = 0;
  let to = rows;
  /** The last part the server refused, while it is still the part [from, to). */
  let refused: { from: number; to: number; error: unknown } | undefined;
  while (to - from > 1) {
    const middle = Math.floor((from + to) / 2);
    const error = await sendRows(input, from, middle);
    if (error === undefined) {
      from = middle;
    } else {
      to = middle;
      refused = { from, to, error };
    }
  }
  if (from >= rows) return undefined;
  if (refused !== undefined && refused.from === from && refused.to === from + 1) {
    return { rowIndex: from, error: refused.error };
  }
  const error = await sendRows(input, from, from + 1);
  return error === undefined ? undefined : { rowIndex: from, error };
}

/**
 * The first row of an upsert batch whose key the server reads as the key of an earlier row, or
 * undefined. The server casts each key text to the key's type and compares the values, so `1`
 * and `01` of an integer key are one key, which the text check before the send cannot see. A
 * failed read answers undefined, after a roll back to the batch's savepoint.
 */
async function repeatedKeyRow(input: LocateInput, rows: number): Promise<number | undefined> {
  const { client, step, engine, columns, values } = input;
  const keyAttributes = attributesOf(engine, engine.key);
  const keyAt = engine.key.map((name) => columns.indexOf(name));
  if (keyAttributes.length === 0 || keyAt.some((at) => at < 0)) return undefined;
  const width = columns.length;
  const parameters: (string | null)[] = [];
  const tuples: string[] = [];
  for (let row = 0; row < rows; row++) {
    const casts = keyAttributes.map((attribute, at) => {
      parameters.push(values[row * width + (keyAt[at] as number)] ?? null);
      return `$${parameters.length}::${attribute.type}`;
    });
    tuples.push(`(${row}, ${casts.join(', ')})`);
  }
  const keys = keyAttributes.map((_attribute, at) => `k${at}`).join(', ');
  const text = `SELECT r, pg_catalog.min(r) OVER (PARTITION BY ${keys}) AS earlier FROM (VALUES ${tuples.join(', ')}) AS v(r, ${keys}) ORDER BY r`;
  let answer: pg.QueryResult<{ r: number; earlier: number }>;
  try {
    answer = await step(client.query<{ r: number; earlier: number }>(text, parameters));
  } catch (error) {
    if (!isServerError(error)) throw error;
    await step(client.query('ROLLBACK TO SAVEPOINT monghoul_import'));
    return undefined;
  }
  const repeat = answer.rows.find((row) => Number(row.earlier) !== Number(row.r));
  return repeat === undefined ? undefined : Number(repeat.r);
}
