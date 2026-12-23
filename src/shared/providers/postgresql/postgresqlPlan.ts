/**
 * A PostgreSQL plan read from a result. Pure. Explain sends `EXPLAIN (FORMAT JSON)` for a data
 * change and `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` for a read, answered as one `json` cell,
 * `QUERY PLAN`, holding `[{"Plan": {...}}]`; any result of that shape (a typed `EXPLAIN (FORMAT
 * JSON)` too) shows the plan view, while a cut value, a text plan or other JSON keeps the Table and
 * JSON views. With ANALYZE each node has actual rows, loops and times (per loop), and the root has
 * `Execution Time` and `Planning Time`; `postgresqlPlanFields.ts` reads the fields.
 */
import type { SqlExplainRequest } from '../sql/sqlExplain';
import { type SqlResult, tabularOf } from '../sql/sqlResult';
import { isPostgresqlPlanShape } from './postgresqlExplain';
import {
  nodeFieldsOf,
  type PostgresqlNodeFields,
  type PostgresqlRootFields,
  rootFieldsOf
} from './postgresqlPlanFields';

// The requests and their prefixes live apart from the reader, so the client loads the reader
// only with the first plan (`postgresqlExplain.ts`). The server and the tests read them here too.
export {
  EXPLAIN_ANALYZE,
  EXPLAIN_ANALYZE_PREFIX,
  EXPLAIN_ESTIMATE,
  EXPLAIN_PREFIX,
  postgresqlExplainPrefix
} from './postgresqlExplain';

/**
 * One node of a plan, in the names PostgreSQL's JSON gives (`PostgresqlNodeFields`). The root also
 * has the fields PostgreSQL writes beside "Plan" (`PostgresqlRootFields`) and the request.
 */
export interface PostgresqlPlanNode extends PostgresqlNodeFields, PostgresqlRootFields {
  nodeType: string;
  /**
   * The root only: the Explain request the result names. Absent for a typed EXPLAIN and
   * on an older result.
   */
  request?: SqlExplainRequest;
  children: PostgresqlPlanNode[];
}

/** The most nodes a plan reads; a larger plan is cut at this count (a guard, never seen). */
export const PLAN_NODE_LIMIT = 10_000;

/** A node being read: the node, its raw children and the next one to read. */
interface Frame {
  node: PostgresqlPlanNode;
  plans: unknown[];
  next: number;
}

/**
 * The plan under a raw node, read with a stack and not by recursion, because a plan can be 10,000
 * levels deep. The nodes are read in the plan's order, and the budget stops the read at
 * `PLAN_NODE_LIMIT` nodes.
 */
function nodeOf(raw: unknown, budget: { left: number }): PostgresqlPlanNode | null {
  const open = (value: unknown): Frame | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || budget.left <= 0) {
      return null;
    }
    const plan = value as Record<string, unknown>;
    const nodeType = plan['Node Type'];
    if (typeof nodeType !== 'string') return null;
    budget.left -= 1;
    const plans = Array.isArray(plan['Plans']) ? (plan['Plans'] as unknown[]) : [];
    return { node: { nodeType, ...nodeFieldsOf(plan), children: [] }, plans, next: 0 };
  };
  const root = open(raw);
  if (!root) return null;
  const stack = [root];
  while (stack.length > 0) {
    const top = stack[stack.length - 1] as Frame;
    if (top.next >= top.plans.length) {
      stack.pop();
      continue;
    }
    const child = open(top.plans[top.next++]);
    if (child) {
      top.node.children.push(child.node);
      stack.push(child);
    }
  }
  return root.node;
}

/** The plan of a result, or `null` when the result is not one plan in PostgreSQL's JSON. */
export function readPostgresqlPlan(result: SqlResult | null): PostgresqlPlanNode | null {
  if (!isPostgresqlPlanShape(result)) return null;
  const cell = tabularOf(result)?.rows[0]?.[0];
  if (typeof cell !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(cell);
  } catch {
    return null;
  }
  const first = Array.isArray(parsed) ? parsed[0] : undefined;
  const top = first && typeof first === 'object' ? (first as Record<string, unknown>) : null;
  const root = nodeOf(top?.['Plan'], { left: PLAN_NODE_LIMIT });
  if (!root || !top) return null;
  const request = result?.explain;
  return { ...root, ...rootFieldsOf(top), ...(request === undefined ? {} : { request }) };
}

/** Whether the plan ran with ANALYZE: its root has the actual loops. */
export const isAnalyzed = (plan: PostgresqlPlanNode): boolean => plan.actualLoops !== undefined;

/** The rows a node returned over all its loops, with ANALYZE; `undefined` without. */
export function actualRowsOf(node: PostgresqlPlanNode): number | undefined {
  if (node.actualRows === undefined) return undefined;
  return node.actualRows * (node.actualLoops ?? 1);
}

/** Every node of a plan, the root first. */
export function planNodes(plan: PostgresqlPlanNode): PostgresqlPlanNode[] {
  // A stack, not recursion: a plan can be 10,000 levels deep.
  const out: PostgresqlPlanNode[] = [];
  const stack = [plan];
  while (stack.length > 0) {
    const node = stack.pop() as PostgresqlPlanNode;
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--)
      stack.push(node.children[i] as PostgresqlPlanNode);
  }
  return out;
}

/** A relation as the plan names it: `schema.name` when the plan has the schema. */
export const relationName = (node: PostgresqlPlanNode): string | undefined =>
  node.relation === undefined
    ? undefined
    : node.schema
      ? `${node.schema}.${node.relation}`
      : node.relation;

/**
 * The rows a data change plans to change: the estimate of the node under the root `ModifyTable`.
 * `ModifyTable`'s own estimate is the rows it returns, 0 with no RETURNING, so it says nothing of
 * the change. `undefined` for a plan that is not a data change.
 */
export function postgresqlRowsToChange(plan: PostgresqlPlanNode): number | undefined {
  if (plan.nodeType !== 'ModifyTable') return undefined;
  return plan.children[0]?.rows;
}

/** A node that reads every row of a relation. */
export const isFullScan = (nodeType: string) => nodeType === 'Seq Scan';

/** A node that reads through an index. */
export const isIndexScan = (nodeType: string) =>
  nodeType === 'Index Scan' || nodeType === 'Index Only Scan' || nodeType === 'Bitmap Index Scan';

/**
 * The scan a plan's badge names: a full scan when the plan has one, else the first
 * index scan with its index, else the first scan node, else the root's node type.
 */
export function planScan(plan: PostgresqlPlanNode): { nodeType: string; index?: string } {
  const nodes = planNodes(plan);
  const full = nodes.find((node) => isFullScan(node.nodeType));
  if (full) return { nodeType: full.nodeType };
  const indexed = nodes.find((node) => isIndexScan(node.nodeType));
  if (indexed) {
    return indexed.index
      ? { nodeType: indexed.nodeType, index: indexed.index }
      : { nodeType: indexed.nodeType };
  }
  const scan = nodes.find((node) => node.nodeType.endsWith('Scan'));
  return { nodeType: (scan ?? plan).nodeType };
}
