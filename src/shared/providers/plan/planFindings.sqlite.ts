/**
 * The findings of a SQLite plan. Pure. `EXPLAIN QUERY PLAN` gives each step's text only:
 * no rows, cost or time, so every finding's weight is 0 and the findings keep the plan's order. The
 * table facts the sidecar read after the plan (`SqliteTableStats`) tell a table from an alias and
 * give a table's rows by `sqlite_stat1`. Without them the rules know less and say less.
 */
import type { SqliteTableStats } from '../sql/sqlResult';
import {
  type SqlitePlanNode,
  type SqliteStep,
  sqlitePlanNodes,
  sqliteStepOf
} from '../sqlite/sqlitePlan';
import { quoteSqliteName } from '../sqlite/sqliteQuote';
import { type PlanFinding, sortFindings, withActionLabels, withSuccess } from './planFindings';
import { planModelNodes } from './planMath';
import type { PlanModel, PlanNode } from './planModel';
import type { SqliteNames } from './planStatement';

/** A table under this many rows is small: a full scan of it reads little. */
const SMALL_TABLE_ROWS = 1000;
/** A plan that reads this many tables or more joins them, and the join order needs row counts. */
const JOIN_TABLES = 2;

/** What the plan and the table facts say of the name a read step gives. */
export interface SqliteNamed {
  /** The table the step reads, when the line or the file says which; undefined for an alias. */
  table?: string;
  /** The name the step gives when it is no table: an alias, or a subquery's name. */
  alias?: string;
  /** The name is a co-routine's or a materialized subquery's, not a table's. */
  subquery?: true;
  /** The line gives the table with its alias, or the file says the name is a table. */
  confirmed?: true;
  /** The table's rows, by `sqlite_stat1`. */
  rows?: number;
}

/** The names of the plan's co-routines and materialized subqueries: a `SCAN x` of them reads no table. */
export function sqliteSubqueryNames(plan: SqlitePlanNode): Set<string> {
  return new Set(
    sqlitePlanNodes(plan).flatMap((node) => {
      const step = sqliteStepOf(node.nodeType);
      return (step.kind === 'co-routine' || step.kind === 'materialize') && step.name
        ? [step.name]
        : [];
    })
  );
}

/** A table's rows by its stat1 rows: the table's own row, else the largest index count. */
function rowsOf(stats: SqliteTableStats['tables'][number]['stats']): number | undefined {
  const own = stats.find((row) => row.index === null);
  const counts = (own ? [own] : stats).flatMap((row) => {
    const first = Number(row.stat.split(' ')[0]);
    return Number.isFinite(first) ? [first] : [];
  });
  return counts.length > 0 ? Math.max(...counts) : undefined;
}

/**
 * What the plan, the table facts and the statement say of a read step's name. `names` are the
 * statement's words for its tables (`sqliteNamesOf`), when the caller knows the statement. SQLite
 * names a table by its alias when the query gives one, so the statement's word wins over a table
 * of the same name. The table is `confirmed`, and an index statement may name it, only when the
 * plan line names it with `AS` or the statement names it: the file's table list alone cannot tell
 * a table from an alias of the same word.
 */
export function sqliteNamedOf(
  step: SqliteStep,
  facts: SqliteTableStats | undefined,
  subqueries: ReadonlySet<string>,
  names?: SqliteNames
): SqliteNamed {
  const name = step.table;
  if (name === undefined) return {};
  if (subqueries.has(name) && step.alias === undefined) return { alias: name, subquery: true };
  const factOf = (table: string) =>
    facts?.tables.find((entry) => entry.name.toLowerCase() === table.toLowerCase());
  const counted = (table: string) => {
    const entry = factOf(table);
    const rows = entry ? rowsOf(entry.stats) : undefined;
    return rows === undefined ? {} : { rows };
  };
  // The line gives the table and its alias (`SCAN orders AS o`).
  if (step.alias !== undefined) {
    return {
      table: factOf(name)?.name ?? name,
      alias: step.alias,
      confirmed: true,
      ...counted(name)
    };
  }
  const word = name.toLowerCase();
  const said = names?.get(word);
  // The statement uses the word for two tables, or as an alias and as a table: it cannot tell.
  if (said === null) return { alias: name };
  if (said !== undefined) {
    const table = factOf(said)?.name ?? said;
    return {
      table,
      ...(said === word ? {} : { alias: name }),
      confirmed: true,
      ...counted(said)
    };
  }
  // No statement, or one that does not name the word: the file can say it is a table, but not
  // that the plan's word means it.
  const entry = factOf(name);
  if (entry) return { table: entry.name, ...counted(name) };
  // The file says the name is no table: the query's alias. With no facts the name stays the table.
  return facts ? { alias: name } : { table: name };
}

/** Words SQLite reserves that a table or a column can have as its name. */
const SQL_WORDS = new Set(
  (
    'all and as by check create default delete distinct drop from group having in index insert ' +
    'into is join limit not null on or order primary references select set table to union ' +
    'unique update values where'
  ).split(' ')
);

/** A name as SQL text: plain when it can be, else in double quotes. */
const sqlName = (name: string) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !SQL_WORDS.has(name.toLowerCase())
    ? name
    : quoteSqliteName(name);

/** A plan step with its model node and its parent's step. */
interface Pair {
  step: SqliteStep;
  node: PlanNode;
  plan: SqlitePlanNode;
  parent?: Pair;
}

function pairsOf(plan: SqlitePlanNode, root: PlanNode): Pair[] {
  const out: Pair[] = [];
  const stack: Pair[] = [{ step: sqliteStepOf(plan.nodeType), node: root, plan }];
  while (stack.length > 0) {
    const pair = stack.pop() as Pair;
    out.push(pair);
    // The model stops at its deepest node: a deeper step has no node to name.
    for (let i = pair.plan.children.length - 1; i >= 0; i--) {
      const node = pair.node.children[i];
      const child = pair.plan.children[i];
      if (node && child) {
        stack.push({ step: sqliteStepOf(child.nodeType), node, plan: child, parent: pair });
      }
    }
  }
  return out;
}

export const isRead = (step: SqliteStep) => step.kind === 'scan' || step.kind === 'search';

/** A step that reads every row of a table: a SCAN of a table, not through an index. */
const isFullScan = (step: SqliteStep, named: SqliteNamed) =>
  step.kind === 'scan' && !step.index && !step.virtualTable && !named.subquery;

interface Context {
  facts: SqliteTableStats | undefined;
  subqueries: ReadonlySet<string>;
  aliases: SqliteNames | undefined;
}

const nameText = (named: SqliteNamed) => named.table ?? named.alias ?? 'a table';

function automaticIndex(pair: Pair, context: Context): PlanFinding | undefined {
  const { step, node } = pair;
  if (!isRead(step) || !step.automatic) return undefined;
  const named = sqliteNamedOf(step, context.facts, context.subqueries, context.aliases);
  const columns = step.terms?.map((term) => term.column);
  const on = columns ? `${nameText(named)} (${columns.join(', ')})` : nameText(named);
  // A statement only for a table the line or the file names, never for an alias.
  const sql =
    named.confirmed && named.table && columns
      ? `CREATE INDEX ${sqlName(`${named.table}_${columns.join('_')}_idx`.replace(/\W/g, '_'))} ON ${sqlName(named.table)} (${columns.map(sqlName).join(', ')});`
      : undefined;
  return {
    ruleId: 'sq.automatic-index',
    type: 'warning',
    nodeId: node.id,
    title: `SQLite builds an automatic index on ${nameText(named)}`,
    text: `SQLite builds an index on ${on} each time the statement runs, because no stored index fits. When the statement runs again and again, a stored index saves that work.`,
    weight: 0,
    actions: [
      {
        kind: 'ddl',
        label: 'A stored index saves the build when the statement repeats',
        ...(sql ? { sql } : {})
      }
    ]
  };
}

function fullScan(pair: Pair, context: Context): PlanFinding | undefined {
  const { step, node } = pair;
  const named = sqliteNamedOf(step, context.facts, context.subqueries, context.aliases);
  if (!isFullScan(step, named)) return undefined;
  const name = nameText(named);
  const { rows } = named;
  const small = rows !== undefined && rows < SMALL_TABLE_ROWS;
  const counted =
    rows === undefined ? '' : ` sqlite_stat1 counts ${rows.toLocaleString('en-US')} rows in it.`;
  return {
    ruleId: 'sq.full-scan',
    type: 'info',
    nodeId: node.id,
    title: `SQLite reads every row of ${name}`,
    text: small
      ? `SQLite reads every row of ${name}. The table is small:${counted}`
      : `SQLite reads every row of ${name}.${counted}`,
    weight: 0,
    actions: small
      ? []
      : [
          {
            kind: 'ddl',
            label:
              'When the statement filters or joins on this table, an index on those columns lets SQLite search it'
          }
        ]
  };
}

function tempBtree(pair: Pair, context: Context): PlanFinding | undefined {
  const { step, node, parent } = pair;
  const purpose = step.purpose;
  if (step.kind !== 'temp-btree' || !purpose || !/ORDER BY|GROUP BY|DISTINCT/.test(purpose)) {
    return undefined;
  }
  // One table feeds the sort when its level holds one read and no other source of rows.
  const level = parent?.plan.children.map((child) => sqliteStepOf(child.nodeType)) ?? [];
  const reads = level.filter(isRead);
  const others = level.some((other) =>
    ['subquery', 'co-routine', 'materialize', 'compound', 'merge', 'multi-index-or'].includes(
      other.kind
    )
  );
  const only = reads.length === 1 && !others ? reads[0] : undefined;
  const named = only
    ? sqliteNamedOf(only, context.facts, context.subqueries, context.aliases)
    : undefined;
  return {
    ruleId: 'sq.temp-btree',
    type: 'info',
    nodeId: node.id,
    title: `SQLite sorts the rows for ${purpose}`,
    text: 'It builds a temporary B-tree each time the statement runs.',
    weight: 0,
    actions:
      named?.table && !named.subquery
        ? [
            {
              kind: 'ddl',
              label: `An index on ${named.table} in the ${purpose} order lets SQLite read the rows in that order`
            }
          ]
        : []
  };
}

function correlated(pair: Pair, context: Context): PlanFinding | undefined {
  const { step, node, plan } = pair;
  if (step.kind !== 'subquery' || !step.subquery?.correlated) return undefined;
  const scan = sqlitePlanNodes(plan)
    .map((under) => sqliteStepOf(under.nodeType))
    .find((under) =>
      isFullScan(under, sqliteNamedOf(under, context.facts, context.subqueries, context.aliases))
    );
  if (!scan) return undefined;
  const name = nameText(sqliteNamedOf(scan, context.facts, context.subqueries, context.aliases));
  return {
    ruleId: 'sq.correlated-subquery',
    type: 'warning',
    nodeId: node.id,
    // SQLite runs a correlated subquery each time its result is needed, which a CASE branch can
    // skip, and a run can stop at its first match: a full scan each time is the worst case only.
    title: `A correlated subquery can scan ${name} each time its result is needed`,
    text: `At worst, each run reads every row of ${name}.`,
    weight: 0,
    actions: [
      {
        kind: 'ddl',
        label: `An index on the column of ${name} the subquery compares with the outer row lets each run search it`
      }
    ]
  };
}

/** The plan's one success: a search through a covering index. */
function covering(pairs: readonly Pair[], context: Context): PlanFinding | undefined {
  const found = pairs.find(
    ({ step }) => step.kind === 'search' && step.covering && !step.automatic && step.index
  );
  if (!found) return undefined;
  const name = nameText(
    sqliteNamedOf(found.step, context.facts, context.subqueries, context.aliases)
  );
  return {
    ruleId: 'sq.covering',
    type: 'success',
    nodeId: found.node.id,
    title: 'Reads through a covering index',
    text: `SQLite searches ${name} through the covering index ${found.step.index}, so it reads no table row.`,
    weight: 0,
    actions: []
  };
}

/** The tables a plan joins have no statistics: the file has no `sqlite_stat1`. */
function noStatistics(pairs: readonly Pair[], context: Context): PlanFinding | undefined {
  const { facts } = context;
  if (!facts || facts.stat1) return undefined;
  const tables = new Set(
    pairs.flatMap(({ step }) => {
      if (!isRead(step)) return [];
      const named = sqliteNamedOf(step, facts, context.subqueries, context.aliases);
      return named.subquery ? [] : [named.table ?? named.alias ?? ''];
    })
  );
  if (tables.size < JOIN_TABLES) return undefined;
  return {
    ruleId: 'sq.no-statistics',
    type: 'info',
    title: 'SQLite has no statistics for these tables',
    text: 'The file has no sqlite_stat1 table, so SQLite plans the join with no row counts of the tables.',
    weight: 0,
    actions: [
      {
        kind: 'maintenance',
        label: 'ANALYZE writes the statistics SQLite plans with',
        sql: 'ANALYZE;'
      }
    ]
  };
}

/**
 * The findings of a SQLite plan and its model, in the plan's order. `aliases` maps the statement's
 * aliases to their tables, when the window knows the statement.
 */
export function sqliteFindings(
  plan: SqlitePlanNode,
  model: PlanModel,
  aliases?: SqliteNames
): PlanFinding[] {
  const context: Context = {
    facts: plan.tableStats,
    subqueries: sqliteSubqueryNames(plan),
    aliases
  };
  const pairs = pairsOf(plan, model.root);
  const out: PlanFinding[] = [];
  for (const pair of pairs) {
    for (const rule of [automaticIndex, fullScan, tempBtree, correlated]) {
      const finding = rule(pair, context);
      if (finding) out.push(finding);
    }
  }
  const statistics = noStatistics(pairs, context);
  if (statistics) out.push(statistics);
  const order = planModelNodes(model.root).map((node) => node.id);
  return withActionLabels(sortFindings(withSuccess(out, covering(pairs, context)), order));
}
