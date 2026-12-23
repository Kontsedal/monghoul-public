/**
 * What the nodes of a PostgreSQL plan do, in plain words. The plan table
 * shows the phrase after the step's name and the step panel under its title, so
 * each is one short phrase in sentence case with no full stop.
 */

/** What a PostgreSQL plan node does, by its `Node Type`. */
export const POSTGRESQL_NODE_DESCRIPTIONS: Record<string, string> = {
  'Seq Scan': 'Reads the table row by row',
  'Index Scan': 'Finds rows through an index',
  'Index Only Scan': 'Gets column values from the index',
  'Bitmap Index Scan': 'Marks the matching rows',
  'Bitmap Heap Scan': 'Reads the marked rows',
  'Nested Loop': 'Joins each row to its matches',
  'Hash Join': 'Joins rows through a hash table',
  'Merge Join': 'Joins two sorted inputs',
  Hash: 'Builds a hash table for the join',
  Sort: 'Sorts its input',
  'Incremental Sort': 'Sorts an input sorted on a prefix',
  Aggregate: 'Computes aggregates',
  Limit: 'Stops after the given count of rows',
  Result: 'Computes rows from expressions',
  'CTE Scan': 'Reads a WITH query',
  'Subquery Scan': 'Reads a subquery',
  'Function Scan': 'Reads the rows of a function',
  'Values Scan': 'Reads a VALUES list',
  Append: 'Returns the rows of each input',
  Materialize: 'Keeps its input for reuse',
  Unique: 'Removes duplicate rows',
  Gather: 'Collects the rows of parallel workers',
  'Gather Merge': 'Merges the sorted rows of parallel workers',
  Memoize: 'Keeps results for repeated lookups',
  WindowAgg: 'Computes window functions',
  ModifyTable: 'Changes rows in the table'
};

/** What a PostgreSQL `ModifyTable` node does, by its `Operation`. */
export const POSTGRESQL_OPERATION_DESCRIPTIONS: Record<string, string> = {
  Insert: 'Inserts the rows of its input',
  Update: 'Updates the rows of its input',
  Delete: 'Deletes the rows of its input',
  Merge: 'Merges the rows of its input'
};
