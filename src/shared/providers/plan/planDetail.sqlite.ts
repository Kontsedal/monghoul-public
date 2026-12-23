/**
 * A SQLite step's key detail: a SEARCH's key columns, as `region=?`, else a
 * Bloom filter's terms.
 */
import { firstConditionOf } from './planConditions';
import type { PlanNode } from './planModel';

export function sqliteDetailOf(node: PlanNode): string | undefined {
  return firstConditionOf(node, ['index', 'join'])?.text;
}
