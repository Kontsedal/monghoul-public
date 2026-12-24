/**
 * A ClickHouse step's key detail, when the plan has it (`actions = 1`): a
 * sort's keys, a read's prewhere, else the condition of its first index.
 */
import { firstConditionOf } from './planConditions';
import type { PlanNode } from './planModel';

export function clickhouseDetailOf(node: PlanNode): string | undefined {
  return firstConditionOf(node, ['sort', 'filter', 'index'])?.text;
}
