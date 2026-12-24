/**
 * The function entries of a clause: the dialect's functions that SQL takes
 * there (`functionKindAllowed`). None where a function cannot stand: before the first keyword, in
 * LIMIT, in INSERT's column list, a SET target, `USING (...)` or a write's target. Pure.
 */

import type { SqlDialect } from '@shared/providers/sql/sqlTokens';
import type { SqlCompletionEntry } from '../sqlCompletion';
import type { SqlClause } from '../sqlScope';
import { functionEntries, functionKindAllowed } from './sqlFunctions';

const NO_FUNCTION = new Set<SqlClause>([
  'start',
  'limit',
  'insert-columns',
  'set-target',
  'using',
  'table-target'
]);

const byClause = new Map<string, readonly SqlCompletionEntry[]>();

/** The entries of the functions `clause` takes, built once for each clause and dialect. */
export function functionsFor(
  clause: SqlClause,
  dialect: SqlDialect
): readonly SqlCompletionEntry[] {
  if (NO_FUNCTION.has(clause)) return [];
  const key = `${dialect}:${clause}`;
  let list = byClause.get(key);
  if (!list) {
    list = functionEntries(dialect)
      .filter((entry) => functionKindAllowed(entry.fnKind, clause, dialect))
      .map(({ fnKind: _kind, ...entry }) => entry);
    byClause.set(key, list);
  }
  return list;
}
