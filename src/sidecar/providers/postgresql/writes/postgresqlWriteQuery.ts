/**
 * One write statement and its bounded output. The statement goes out once in the extended protocol with the identity
 * parsers. Its returned rows go through a `TabularCollector` as they come: the first rows within
 * the row cap and the byte budget are kept, and every later row is counted and dropped while the
 * response is read to CommandComplete. A result cap never stops a write early, and `pg` keeps no
 * row of its own, because a `row` listener is attached before the query goes out.
 */
import type { TabularPayload } from '@shared/providers/sql/sqlResult';
import type { ClientBase, QueryResult } from 'pg';
import pg from 'pg';
import { TabularCollector } from '../../sql/run/sqlResultSchema';
import {
  fieldOf,
  identityTypes,
  type PostgresField,
  type PostgresRow
} from '../client/postgresqlDriver';
import { columnsOf, type ResultField, type TypeInfo } from '../contract/postgresqlResult';

/** What one write statement answered. */
export interface WriteStatementOutput {
  /** The command tag's verb, such as `UPDATE`; null when the server sent none. */
  command: string | null;
  /** The command tag's count; null when the server sent none. */
  rowCount: number | null;
  /** The RETURNING columns; empty for a statement that returns nothing. */
  fields: PostgresField[];
  /** The kept rows, or `undefined` when the statement returned no columns. */
  collector: TabularCollector | undefined;
  /** Every row the server returned, kept or not. */
  returnedRows: number;
}

/** What a run gives the work of its transaction besides the client. */
interface RunBodyTools {
  /** The server's `server_version_num`, for the version gate of each statement. */
  serverVersion: number;
  /** One statement's kept rows with their type names, read on the run's client; none: no rows. */
  payloadOf(output: WriteStatementOutput): Promise<TabularPayload | undefined>;
}

/**
 * The work of a transaction in place of a run's one statement (a grid batch, a script):
 * it runs each query as a `step`, so a stop cancels it, and answers one output.
 * `reservedBytes` is the envelope's size with no row.
 */
export type RunBody = (
  client: pg.Client,
  step: <T>(promise: Promise<T>) => Promise<T>,
  reservedBytes: (fields: readonly ResultField[]) => number,
  tools: RunBodyTools
) => Promise<WriteStatementOutput>;

/** `output`'s kept rows with their columns' type names; undefined when it returned no columns. */
export function typedPayloadOf(
  output: WriteStatementOutput,
  types: Map<number, TypeInfo>
): TabularPayload | undefined {
  if (!output.collector) return undefined;
  return { ...output.collector.payload(), columns: columnsOf(output.fields, types) };
}

/**
 * Runs `text` once and reads its whole response. `reservedBytesOf` gives the collector the size
 * of the envelope with no row, once the columns are known. `values` are text parameters, each
 * cast in the text (a grid change); free-form SQL sends none. `into` gives the
 * collector the rows go to, so the statements of a grid batch share one budget.
 */
export function executeWriteStatement(
  client: ClientBase,
  text: string,
  rowLimit: number,
  reservedBytesOf: (fields: readonly ResultField[]) => number,
  values?: readonly (string | null)[],
  into?: (fields: PostgresField[]) => TabularCollector
): Promise<WriteStatementOutput> {
  return new Promise((resolve, reject) => {
    const query = new pg.Query<PostgresRow>({
      text,
      ...(values ? { values: [...values] } : {}),
      rowMode: 'array',
      types: identityTypes,
      queryMode: 'extended'
    } as pg.QueryArrayConfig & { queryMode: 'extended' });
    let collector: TabularCollector | undefined;
    let fields: PostgresField[] = [];
    let open = true;
    let returnedRows = 0;
    const collectorOf = (columns: PostgresField[]) =>
      into?.(columns) ??
      new TabularCollector(columnsOf(columns, new Map()), {
        rowLimit,
        reservedBytes: reservedBytesOf(columns)
      });
    query.on('row', (row: PostgresRow, result?: { fields?: QueryResult['fields'] }) => {
      returnedRows++;
      if (!collector) {
        fields = (result?.fields ?? []).map(fieldOf);
        collector = collectorOf(fields);
      }
      // After the cap or the budget the rows are counted, not kept.
      if (open) open = collector.accept(row);
    });
    query.on('end', (result: QueryResult) => {
      if (!collector && (result.fields ?? []).length > 0) {
        // A RETURNING that returned no row keeps its columns.
        fields = result.fields.map(fieldOf);
        collector = collectorOf(fields);
      }
      resolve({
        command: result.command ?? null,
        rowCount: result.rowCount ?? null,
        fields,
        collector,
        returnedRows
      });
    });
    query.on('error', reject);
    client.query(query);
  });
}
