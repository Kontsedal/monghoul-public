/** A plan node's conditions by role, for the step's key detail. Pure. */
import type { PlanCondition, PlanNode } from './planModel';

/** The first condition of the first role in `order` that the node has. */
export function firstConditionOf(
  node: PlanNode,
  order: readonly PlanCondition['role'][]
): PlanCondition | undefined {
  for (const role of order) {
    const found = node.conditions.find((condition) => condition.role === role);
    if (found) return found;
  }
  return undefined;
}
