/**
 * The transaction body of a grid batch's apply. It runs inside `PostgresqlWrites`' READ COMMITTED
 * transaction, after the savepoint and the receipt's `executing` step, and before the final
 * recheck and COMMIT:
 *
 *   `search_path` = `pg_catalog, pg_temp` -> the AccessShareLock (`SELECT <key> FROM ONLY t WHERE
 *   false`) -> the table's fingerprint again, under the lock -> each statement in the canonical
 *   order, exactly one row each -> one output for the batch.
 *
 * The path makes every bare built-in cast of the statements exact. The lock keeps DDL off the
 * table until the commit, so the fingerprint read under it holds for the batch. A statement that
 * changes no row is a conflict: the row changed, went away, or a policy or a trigger hid it; one
 * that changes more than one row means the key did not identify it. Either throws `RollBack`, so
 * nothing of the batch stays. The rows every statement returns go to one collector, so the batch
 * has one output budget.
 */
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { ROW_CONFLICT, SCHEMA_CHANGED } from '@shared/providers/providerErrors';
import type pg from 'pg';
import { TabularCollector } from '../../sql/run/sqlResultSchema';
import type { PostgresField } from '../client/postgresqlDriver';
import { columnsOf, type ResultField } from '../contract/postgresqlResult';
import { readEditCatalog } from './postgresqlEditCapture';
import { type PreparedBatch, SCHEMA_CHANGED_TEXT } from './postgresqlMutations';
import { executeWriteStatement, type WriteStatementOutput } from './postgresqlWriteQuery';
import { RollBack } from './postgresqlWrites';

/** A change whose row another session changed or removed since the read. */
export const ROW_CONFLICT_TEXT =
  'This row changed or is no longer available, so nothing was applied. Run the query again to edit.';
/** A new row a trigger skipped: the insert changed no row. */
const ROW_SKIPPED_TEXT = 'A trigger skipped this new row, so nothing was applied.';
/** A change that matched more than one row: the key does not identify the row. */
export const ROWS_AMBIGUOUS_TEXT =
  'A change matched more than one row, so nothing was applied. Run the query again to edit.';

/**
 * The body of `batch`'s transaction. `onAmbiguous` runs when a change matched more than one row:
 * the caller ends the read's snapshot, which can no longer find its rows.
 */
export function mutationBody(batch: PreparedBatch, onAmbiguous: () => void) {
  return async (
    client: pg.Client,
    step: <T>(promise: Promise<T>) => Promise<T>,
    reservedBytes: (fields: readonly ResultField[]) => number
  ): Promise<WriteStatementOutput> => {
    await step(
      client.query("SELECT pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true)")
    );
    const table = `${quoteIdentifier(batch.relation.schema)}.${quoteIdentifier(batch.relation.name)}`;
    const keys = batch.keyColumns.map(quoteIdentifier).join(', ');
    await step(client.query(`SELECT ${keys} FROM ONLY ${table} WHERE false`));
    const catalog = await step(readEditCatalog(client, batch.relationOid));
    if (catalog?.fingerprint !== batch.fingerprint) {
      throw new RollBack({ code: SCHEMA_CHANGED, message: SCHEMA_CHANGED_TEXT, retryable: false });
    }

    const rowLimit = Math.max(1, batch.statements.length);
    let collector: TabularCollector | undefined;
    const into = (columns: PostgresField[]) => {
      collector ??= new TabularCollector(columnsOf(columns, new Map()), {
        rowLimit,
        reservedBytes: reservedBytes(columns)
      });
      return collector;
    };
    let fields: PostgresField[] = [];
    let changed = 0;
    let returnedRows = 0;
    for (const statement of batch.statements) {
      let output: WriteStatementOutput;
      try {
        output = await step(
          executeWriteStatement(
            client,
            statement.text,
            rowLimit,
            reservedBytes,
            statement.values,
            into
          )
        );
      } catch (error) {
        // A server error names the change it came from; a stop or a timeout stays as it is.
        if (typeof (error as { severity?: unknown } | null)?.severity === 'string') {
          Object.assign(error as object, { changeIndex: statement.changeIndex });
        }
        throw error;
      }
      const count = output.rowCount ?? 0;
      if (count !== 1) {
        if (count > 1) onAmbiguous();
        throw new RollBack({
          code: ROW_CONFLICT,
          message:
            count > 1
              ? ROWS_AMBIGUOUS_TEXT
              : statement.kind === 'insert'
                ? ROW_SKIPPED_TEXT
                : ROW_CONFLICT_TEXT,
          retryable: false,
          changeIndex: statement.changeIndex
        });
      }
      changed += 1;
      returnedRows += output.returnedRows;
      fields = output.fields;
    }
    // The command is the run's own (`ROW CHANGES`): the batch has no one tag.
    return { command: null, rowCount: changed, fields, collector, returnedRows };
  };
}
