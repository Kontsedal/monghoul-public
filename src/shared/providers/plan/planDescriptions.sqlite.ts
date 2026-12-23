/**
 * What the steps of a SQLite plan do, in plain words. The plan table shows
 * the phrase after the step and the step panel under its title, so each is one
 * short phrase in sentence case with no full stop. A step with no true short phrase has none.
 */
import {
  SQLITE_PLAN_ROOT,
  type SqlitePlanNode,
  type SqliteReadKind,
  sqliteReadOf
} from '../sqlite/sqlitePlan';

/** What the steps of each kind do, by the first words of SQLite's text. The first match wins. */
const STEP_TEXTS: Array<[string, string]> = [
  [SQLITE_PLAN_ROOT, "The plan's steps, in SQLite's order"],
  ['SCAN CONSTANT ROW', 'Makes one row of constant values'],
  ['USE TEMP B-TREE', 'Orders the rows in a temporary index'],
  ['COMPOUND QUERY', 'Joins the results of its subqueries'],
  ['LEFT-MOST SUBQUERY', 'The first query of the compound'],
  ['UNION', 'Adds the rows of the next query'],
  ['EXCEPT', 'Removes the rows of the next query'],
  ['INTERSECT', 'Keeps the rows the next query also gives'],
  ['CO-ROUTINE', 'Feeds its rows to the outer query'],
  ['MATERIALIZE', 'Stores the subquery rows in a table'],
  ['CORRELATED ', 'Runs each time its result is needed'],
  ['SCALAR SUBQUERY', 'Runs one time and gives one value'],
  ['LIST SUBQUERY', 'Gives the values of an IN list'],
  ['MULTI-INDEX OR', 'Reads each OR term by an index'],
  ['BLOOM FILTER', 'Skips the rows a Bloom filter rejects']
];

/** What a read of each kind does, in plain words. */
const READ_TEXTS: Record<SqliteReadKind, string> = {
  scan: 'Reads the table row by row',
  'index-scan': 'Reads an index in order',
  search: 'Finds rows through an index or a key',
  'automatic-index': 'Builds an index for this statement'
};

/** What a step does in plain words, or undefined for a step with no true short phrase. */
export function sqliteStepText(node: SqlitePlanNode): string | undefined {
  const read = sqliteReadOf(node);
  if (read) return READ_TEXTS[read.kind];
  return STEP_TEXTS.find(([start]) => node.nodeType.startsWith(start))?.[1];
}
