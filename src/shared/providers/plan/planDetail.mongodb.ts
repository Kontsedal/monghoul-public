/**
 * A MongoDB stage's key detail: a `$lookup`'s join, a sort's keys, a group's
 * keys, a filter, an index's bounds with their field, else the stage's own argument, such as a
 * `$limit`'s count, in the shell's words the step panel prints.
 */
import { firstConditionOf } from './planConditions';
import type { PlanNode } from './planModel';

const BOUNDS = /^Bounds of (.+)$/;

export function mongodbDetailOf(node: PlanNode): string | undefined {
  const found = firstConditionOf(node, ['join', 'sort', 'group', 'filter', 'index', 'other']);
  if (!found) return undefined;
  const field = BOUNDS.exec(found.label)?.[1];
  if (field) return `${field} ${found.text}`;
  // The key pattern names the index the row already names.
  if (found.role === 'index') return undefined;
  return found.text;
}
