/**
 * Copy as SELECT, INSERT and UPDATE: a table's statements from its columns,
 * with each engine's quoting and its own parameters, so the draft's parameters panel asks for the
 * values: PostgreSQL `$1`, SQLite `:name`, ClickHouse `{name:Type}`. Pure.
 *
 * INSERT leaves out the columns that take no value: an identity ALWAYS or a generated column, and
 * ClickHouse's MATERIALIZED and ALIAS. UPDATE sets every column that is not a key and finds the row
 * by the primary key. With no key the WHERE is a comment and nothing runnable, so the statement
 * cannot change every row by accident.
 */
import { quoteClickhouseIdentifier } from '../../clickhouse/clickhouseQuote';
import { quoteIdentifier } from '../../postgresql/postgresqlDescription';
import { quoteSqliteName } from '../../sqlite/sqliteQuote';
import type { TableTarget } from './tableDesign.types';

export type CopyVerb = 'select' | 'insert' | 'update';

/** A column as the copies need it. */
export interface CopyColumn {
  name: string;
  type: string;
  /** INSERT and UPDATE may set it. */
  writable: boolean;
  /** In the primary key: UPDATE finds the row by it and does not set it. */
  key: boolean;
}

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function quote(target: TableTarget, name: string): string {
  if (target.providerId === 'postgresql') return quoteIdentifier(name);
  if (target.providerId === 'clickhouse') return quoteClickhouseIdentifier(name);
  return quoteSqliteName(name);
}

function tableName(target: TableTarget): string {
  if (target.providerId === 'postgresql') {
    return `${quoteIdentifier(target.schema)}.${quoteIdentifier(target.table)}`;
  }
  if (target.providerId === 'clickhouse') {
    return `${quoteClickhouseIdentifier(target.database)}.${quoteClickhouseIdentifier(target.table)}`;
  }
  return quoteSqliteName(target.table);
}

/** The parameters of one statement, numbered from 1 in the order they are asked for. */
function parameters(target: TableTarget) {
  let next = 0;
  return (column: CopyColumn): string => {
    next += 1;
    if (target.providerId === 'postgresql') return `$${next}`;
    const name = PLAIN_NAME.test(column.name) ? column.name : `p${next}`;
    if (target.providerId === 'clickhouse') return `{${name}:${column.type}}`;
    return `:${name}`;
  };
}

const lines = (items: readonly string[]) => items.map((item) => `  ${item}`).join(',\n');

/** A table's or a view's statement as the verb says; null when no column fits. */
export function copyStatement(
  target: TableTarget,
  columns: readonly CopyColumn[],
  verb: CopyVerb
): string | null {
  const table = tableName(target);
  if (verb === 'select') {
    if (columns.length === 0) return null;
    return `SELECT\n${lines(columns.map((column) => quote(target, column.name)))}\nFROM ${table}`;
  }
  const next = parameters(target);
  if (verb === 'insert') {
    const writable = columns.filter((column) => column.writable);
    if (writable.length === 0) return null;
    const names = writable.map((column) => quote(target, column.name));
    const values = writable.map((column) => next(column));
    return `INSERT INTO ${table} (\n${lines(names)}\n) VALUES (\n${lines(values)}\n)`;
  }
  const set = columns.filter((column) => column.writable && !column.key);
  if (set.length === 0) return null;
  const assignments = set.map((column) => `${quote(target, column.name)} = ${next(column)}`);
  const keys = columns.filter((column) => column.key);
  const where =
    keys.length > 0
      ? `WHERE ${keys.map((column) => `${quote(target, column.name)} = ${next(column)}`).join('\n  AND ')}`
      : 'WHERE /* the rows to change */';
  if (target.providerId === 'clickhouse') {
    return `ALTER TABLE ${table} UPDATE\n${lines(assignments)}\n${where}`;
  }
  return `UPDATE ${table} SET\n${lines(assignments)}\n${where}`;
}
