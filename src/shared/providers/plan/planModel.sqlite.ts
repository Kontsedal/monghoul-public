/**
 * A SQLite plan in the engine-neutral plan model. `EXPLAIN QUERY PLAN` gives each step's
 * text only: no rows, cost or time, so every node's metrics are empty. `sqliteStepOf` reads a
 * step's text into fields: its table, alias, index, constraint, and what a temporary
 * B-tree or a subquery does. SQLite names a table by its alias when the query gives one. The
 * table facts the sidecar read after the plan tell a table from an alias and give a table's rows
 * by `sqlite_stat1`; without them a read's `relation` is the name the step gives.
 */
import type { SqliteTableStats } from '../sql/sqlResult';
import { type SqlitePlanNode, type SqliteStep, sqliteStepOf } from '../sqlite/sqlitePlan';
import { capPlanDepth, MORE_STEPS, moreStepsNode } from './planDepth';
import { sqliteStepText } from './planDescriptions.sqlite';
import { isRead, sqliteFindings, sqliteNamedOf, sqliteSubqueryNames } from './planFindings.sqlite';
import { derivePlanMetrics } from './planMath';
import {
  childId,
  type PlanCondition,
  type PlanExtra,
  type PlanModel,
  type PlanNode,
  ROOT_ID
} from './planModel';
import type { SqliteNames } from './planStatement';

/** The server's plan node that stands for the steps under the deepest level. */
const moreStepsPlan = (): SqlitePlanNode => ({ nodeType: MORE_STEPS, children: [] });

/** What the model's nodes read beside the plan: the table facts and the subqueries' names. */
interface Context {
  facts: SqliteTableStats | undefined;
  subqueries: ReadonlySet<string>;
  aliases: SqliteNames | undefined;
  hidden: (node: SqlitePlanNode) => number | undefined;
}

/** A step's facts for its detail panel. */
function extrasOf(step: SqliteStep, context: Context): PlanExtra[] {
  const extras: PlanExtra[] = [{ group: 'SQLite', label: 'Detail', value: step.text }];
  const add = (label: string, value: string | number, group = 'SQLite', unit?: string) => {
    extras.push({ group, label, value, ...(unit ? { unit } : {}) });
  };
  if (step.automatic) add('Automatic index', 'built for this statement');
  if (step.partial) add('Partial index', 'of the rows a term selects');
  if (step.covering) add('Covering index', 'reads no table row');
  if (step.primaryKey) add('Primary key', 'reads by the row ID or the primary key');
  if (step.virtualTable) add('Virtual table', 'reads through its module');
  if (step.purpose) add('Sorts for', step.purpose);
  if (step.subquery) {
    add('Subquery', step.subquery.correlated ? 'runs for each outer row' : 'runs one time');
  }
  if (step.kind === 'compound' || step.kind === 'merge') {
    if (step.name) add('Operator', step.name);
  }
  if (isRead(step) && context.facts) {
    const named = sqliteNamedOf(step, context.facts, context.subqueries, context.aliases);
    if (named.rows !== undefined) add('Table rows', named.rows, 'Statistics', 'rows');
    else if (named.table) add('sqlite_stat1', 'no rows for this table', 'Statistics');
  }
  return extras;
}

/**
 * How a read finds its rows, from the step's fields, for the row after its name: the primary key
 * in SQLite's words, an index with "covering" when it holds every column, an automatic index, and
 * the constraint. A plain scan has none.
 */
function accessOf(step: SqliteStep): string | undefined {
  if (!isRead(step)) return undefined;
  const parts: string[] = [];
  if (step.automatic) {
    parts.push(
      `automatic${step.partial ? ' partial' : ''}${step.covering ? ' covering' : ''} index`
    );
  } else if (step.index) {
    parts.push(step.covering ? `${step.index}, covering` : step.index);
  } else if (step.primaryKey) {
    const words = / USING ((?:INTEGER )?PRIMARY KEY|ROWID)\b/.exec(step.text)?.[1];
    parts.push(`USING ${words ?? 'PRIMARY KEY'}`);
  } else if (step.virtualTable) {
    parts.push('virtual table');
  }
  if (step.constraint !== undefined) parts.push(`(${step.constraint})`);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/** A step's conditions: a read's constraint, and a Bloom filter's terms. */
function conditionsOf(step: SqliteStep): PlanCondition[] {
  if (step.constraint === undefined) return [];
  const text = `(${step.constraint})`;
  return step.kind === 'bloom-filter'
    ? [{ role: 'join', label: 'Bloom filter', text }]
    : [{ role: 'index', label: 'Constraint', text }];
}

function modelNodeOf(node: SqlitePlanNode, id: string, context: Context): PlanNode {
  const more = context.hidden(node);
  if (more !== undefined) return moreStepsNode(id, more);
  const step = sqliteStepOf(node.nodeType);
  const read = isRead(step) && step.table !== undefined;
  const access = accessOf(step);
  const named = read ? sqliteNamedOf(step, context.facts, context.subqueries, context.aliases) : {};
  const description = sqliteStepText(node);
  return {
    id,
    // A read's kind is its first word, SCAN or SEARCH; another step's kind is its text.
    kind: read ? (step.kind === 'scan' ? 'SCAN' : 'SEARCH') : node.nodeType,
    ...(description ? { description } : {}),
    ...(named.table ? { relation: named.table } : {}),
    ...(named.alias ? { alias: named.alias } : {}),
    ...(read && step.index ? { index: step.index } : {}),
    ...(access ? { access } : {}),
    children: node.children.map((child, i) => modelNodeOf(child, childId(id, i), context)),
    metrics: {},
    conditions: conditionsOf(step),
    extras: extrasOf(step, context),
    approximate: false
  };
}

/** The plan's own facts: whether the file has `sqlite_stat1`, when the sidecar read it. */
function summaryExtrasOf(facts: SqliteTableStats | undefined): PlanExtra[] {
  if (!facts) return [];
  return [
    {
      group: 'Statistics',
      label: 'sqlite_stat1',
      value: facts.stat1 ? 'present' : 'absent'
    }
  ];
}

/**
 * A SQLite plan in the engine-neutral model: an estimate with no option, and no numbers.
 * `aliases` maps the statement's aliases to their tables (lower case), when the window knows the
 * statement: a step that names an alias then reads its table.
 */
export function sqlitePlanModel(plan: SqlitePlanNode, aliases?: SqliteNames): PlanModel {
  // The plan cut at the deepest level the model holds; the findings read the same tree.
  const { root: capped, hidden } = capPlanDepth(plan, moreStepsPlan);
  const context: Context = {
    facts: plan.tableStats,
    subqueries: sqliteSubqueryNames(capped),
    aliases,
    hidden
  };
  const model: PlanModel = {
    summary: {
      engine: 'sqlite',
      mode: 'estimate',
      options: [],
      extras: summaryExtrasOf(plan.tableStats)
    },
    root: derivePlanMetrics(modelNodeOf(capped, ROOT_ID, context))
  };
  return { ...model, findings: sqliteFindings(capped, model, aliases) };
}
