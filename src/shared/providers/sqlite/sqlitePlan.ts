/**
 * SQLite's Explain: the text put before a statement, and the plan its
 * rows hold. `EXPLAIN QUERY PLAN` never runs the statement, so Explain of a write runs nothing. Its
 * rows are `id`, `parent`, `notused` and `detail`: each row is a step, and `parent` names the step
 * it belongs under (0 for the top). The steps' order is the rows' order.
 *
 * `sqliteStepOf` reads a step's detail text into fields. SQLite's page on the format says
 * the text changes between versions (3.24.0 and 3.36.0 changed it), so each field is optional, the
 * step keeps its whole text, and a line the reader does not know is `other`. It never throws.
 */
import type { SqliteTableStats, SqlResult } from '../sql/sqlResult';
import { isSqlitePlanShape } from './sqliteExplain';

// The request, its prefix and the plan's columns live apart from the reader, so the client loads
// the reader only with the first plan (`sqliteExplain.ts`). The server and the tests read them here.
export { SQLITE_EXPLAIN, SQLITE_EXPLAIN_PREFIX, SQLITE_PLAN_COLUMNS } from './sqliteExplain';

/** One step of a plan: its detail text (`SCAN orders`) and the steps under it. */
export interface SqlitePlanNode {
  nodeType: string;
  children: SqlitePlanNode[];
  /**
   * The root only: the tables the plan names and their `sqlite_stat1` rows, as the
   * sidecar read them after the plan. Absent on an older result.
   */
  tableStats?: SqliteTableStats;
}

/** The plan's root: it has no detail of its own. */
export const SQLITE_PLAN_ROOT = 'QUERY PLAN';

/**
 * The plan of an Explain result, or null for a result that is not one. The result's command says
 * it is a plan: Explain and a typed `EXPLAIN QUERY PLAN` run as `EXPLAIN`, and a read of a table
 * whose columns have the plan's four names runs as `SELECT`.
 */
export function readSqlitePlan(result: SqlResult | null): SqlitePlanNode | null {
  if (!isSqlitePlanShape(result) || result?.payload?.kind !== 'tabular') return null;
  const { rows } = result.payload;
  const root: SqlitePlanNode = { nodeType: SQLITE_PLAN_ROOT, children: [] };
  const byId = new Map<string, SqlitePlanNode>([['0', root]]);
  for (const row of rows) {
    const [id, parent, , detail] = row;
    if (typeof id !== 'string' || typeof parent !== 'string' || typeof detail !== 'string') {
      return null;
    }
    const node: SqlitePlanNode = { nodeType: detail, children: [] };
    byId.set(id, node);
    // A step whose parent the rows did not name before it goes under the root.
    (byId.get(parent) ?? root).children.push(node);
  }
  if (result.tableStats) root.tableStats = result.tableStats;
  return root;
}

/** Every step of a plan, the root first. */
export function sqlitePlanNodes(plan: SqlitePlanNode): SqlitePlanNode[] {
  const out: SqlitePlanNode[] = [];
  const stack = [plan];
  while (stack.length > 0) {
    const node = stack.pop() as SqlitePlanNode;
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--)
      stack.push(node.children[i] as SqlitePlanNode);
  }
  return out;
}

/**
 * How a step reads a table. `scan` reads every row of the table. `index-scan` reads every entry of
 * an index, in the index order (`SCAN t USING INDEX i`). `search` reads only the rows it needs,
 * through an index or the row ID. `automatic-index` is SQLite's own index, which it builds for
 * the statement on every run because no stored index fits (`USING AUTOMATIC COVERING INDEX`).
 */
export type SqliteReadKind = 'scan' | 'index-scan' | 'search' | 'automatic-index';

/** A step that reads a table, as its detail text says. */
export interface SqliteRead {
  kind: SqliteReadKind;
  /** The table, or the name the step gives: an alias when the query has one and the line no `AS`. */
  table: string;
  /** The alias, when the line gives the table and its alias (`SCAN orders AS o`). */
  alias?: string;
  /** The stored index the step reads, when the text names one. */
  index?: string;
  /**
   * The columns of the constraint in the parentheses (`(a=? AND b>?)` gives `a`, `b`). Absent when
   * the text has none or a term does not parse as a column and an operator.
   */
  columns?: string[];
}

/** What a step of a plan does, by the first words of its detail text. */
type SqliteStepKind =
  | 'scan'
  | 'search'
  | 'constant-row'
  | 'temp-btree'
  | 'subquery'
  | 'co-routine'
  | 'materialize'
  | 'compound'
  | 'merge'
  | 'bloom-filter'
  | 'multi-index-or'
  | 'other';

/** One term of a constraint: `placed_at>?` is the column `placed_at` and the operator `>`. */
interface SqliteConstraintTerm {
  column: string;
  op: string;
}

/** A step's detail text in fields. `text` keeps the whole line. */
export interface SqliteStep {
  kind: SqliteStepKind;
  text: string;
  /** A read's table, or the name the step gives: an alias when the line gives no `AS`. */
  table?: string;
  alias?: string;
  index?: string;
  /** The index holds every column the step needs, so the step reads no table row. */
  covering?: true;
  /** SQLite builds the index for this statement on each run. */
  automatic?: true;
  /** An automatic index of only the rows a term selects. */
  partial?: true;
  /** The step reads by the row ID, or by the primary key of a WITHOUT ROWID table. */
  primaryKey?: true;
  virtualTable?: true;
  /** The text in the parentheses at the end: `placed_at>? AND status=?`. */
  constraint?: string;
  /** The terms of the constraint, when each one parses as a column and an operator. */
  terms?: SqliteConstraintTerm[];
  /** What a temporary B-tree is for: `ORDER BY`, `GROUP BY`, `DISTINCT`. */
  purpose?: string;
  subquery?: { kind: 'scalar' | 'list'; correlated: boolean };
  /** A compound's or a merge's operator, `UNION ALL`; a co-routine's or a materialized name. */
  name?: string;
}

/** The text in the parentheses that end a line, with nested ones, or undefined. */
function trailingParentheses(text: string): { inner: string; start: number } | undefined {
  if (!text.endsWith(')')) return undefined;
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === ')') depth++;
    else if (text[i] === '(') {
      depth--;
      if (depth === 0) return { inner: text.slice(i + 1, -1), start: i };
    }
  }
  return undefined;
}

/** A term of a constraint: a name with no parenthesis, an operator, then `?`. */
const TERM = /^([^()]+?)(>=|<=|<>|!=|=|>|<| IS NOT | IS | IN | LIKE | GLOB | MATCH )\?$/;

/** The terms of a constraint, or undefined when one of them does not parse. */
function termsOf(constraint: string): SqliteConstraintTerm[] | undefined {
  const terms: SqliteConstraintTerm[] = [];
  for (const term of constraint.split(' AND ')) {
    const match = TERM.exec(term.trim());
    if (!match) return undefined;
    const name = (match[1] as string).trim();
    const column = /^"(?:[^"]|"")+"$/.test(name) ? name.slice(1, -1).replace(/""/g, '"') : name;
    terms.push({ column, op: (match[2] as string).trim() });
  }
  return terms.length > 0 ? terms : undefined;
}

/** The fields of a `SCAN` or `SEARCH` line, or of a `BLOOM FILTER ON` line. */
function readStep(
  kind: 'scan' | 'search' | 'bloom-filter',
  body: string,
  text: string
): SqliteStep {
  const step: SqliteStep = { kind, text };
  const parens = kind === 'scan' ? undefined : trailingParentheses(body);
  let rest = body;
  if (parens) {
    step.constraint = parens.inner;
    const terms = termsOf(parens.inner);
    if (terms) step.terms = terms;
    rest = body.slice(0, parens.start).trimEnd();
  }
  // A name may hold a space (`SCAN my table`): it ends at ` USING ` or ` VIRTUAL TABLE`, and the
  // versions before 3.36 put `TABLE` before it.
  const match = /^(?:TABLE )?(.+?)( USING .*| VIRTUAL TABLE.*)?$/.exec(rest);
  if (!match) return step;
  const named = /^(.+?) AS (.+)$/.exec(match[1] as string);
  step.table = named ? (named[1] as string) : (match[1] as string);
  if (named) step.alias = named[2] as string;
  const using = match[2] ?? '';
  if (using.startsWith(' VIRTUAL TABLE')) step.virtualTable = true;
  if (using.startsWith(' USING AUTOMATIC ')) step.automatic = true;
  if (using.startsWith(' USING AUTOMATIC PARTIAL ')) step.partial = true;
  if (/^ USING (?:AUTOMATIC (?:PARTIAL )?)?COVERING INDEX\b/.test(using)) step.covering = true;
  if (/^ USING (?:INTEGER )?PRIMARY KEY\b|^ USING ROWID\b/.test(using)) step.primaryKey = true;
  const index = /^ USING (?:COVERING )?INDEX (\S+)/.exec(using)?.[1];
  if (index) step.index = index;
  return step;
}

/** A step's detail text in fields. It never throws: a line it does not know is `other`. */
export function sqliteStepOf(text: string): SqliteStep {
  if (text === 'SCAN CONSTANT ROW') return { kind: 'constant-row', text };
  const read = /^(SCAN|SEARCH) (.+)$/.exec(text);
  if (read) return readStep(read[1] === 'SCAN' ? 'scan' : 'search', read[2] as string, text);
  const bloom = /^BLOOM FILTER ON (.+)$/.exec(text);
  if (bloom) return readStep('bloom-filter', bloom[1] as string, text);
  const temp = /^USE TEMP B-TREE FOR (.+)$/.exec(text);
  if (temp) return { kind: 'temp-btree', text, purpose: temp[1] as string };
  const subquery = /^(CORRELATED )?(SCALAR|LIST) SUBQUERY\b/.exec(text);
  if (subquery) {
    const kind = subquery[2] === 'LIST' ? 'list' : 'scalar';
    return { kind: 'subquery', text, subquery: { kind, correlated: subquery[1] !== undefined } };
  }
  const named = /^(CO-ROUTINE|MATERIALIZE) (.+)$/.exec(text);
  if (named) {
    const kind = named[1] === 'CO-ROUTINE' ? 'co-routine' : 'materialize';
    return { kind, text, name: named[2] as string };
  }
  const merge = /^MERGE \((.+)\)$/.exec(text);
  if (merge) return { kind: 'merge', text, name: merge[1] as string };
  if (text === 'COMPOUND QUERY' || text === 'LEFT-MOST SUBQUERY') return { kind: 'compound', text };
  const compound = /^(UNION ALL|UNION|EXCEPT|INTERSECT)(?: USING TEMP B-TREE)?$/.exec(text);
  if (compound) return { kind: 'compound', text, name: compound[1] as string };
  if (text === 'MULTI-INDEX OR') return { kind: 'multi-index-or', text };
  return { kind: 'other', text };
}

/** How a step reads a table, or undefined for a step that reads none. */
export function sqliteReadOf(node: SqlitePlanNode): SqliteRead | undefined {
  const step = sqliteStepOf(node.nodeType);
  if ((step.kind !== 'scan' && step.kind !== 'search') || step.table === undefined) {
    return undefined;
  }
  const table = step.table;
  const alias = step.alias === undefined ? {} : { alias: step.alias };
  const columns = step.terms ? { columns: step.terms.map((term) => term.column) } : {};
  if (step.automatic) return { kind: 'automatic-index', table, ...alias, ...columns };
  const index = step.index ? { index: step.index } : {};
  if (step.kind === 'search') return { kind: 'search', table, ...alias, ...index, ...columns };
  // A scan through an index reads the whole index in its order, not the table's rows.
  return step.index
    ? { kind: 'index-scan', table, ...alias, index: step.index }
    : { kind: 'scan', table, ...alias };
}

/**
 * The names the read steps of a plan give, each one time, in the plan's order: tables, aliases and
 * the names of subqueries. The sidecar asks the file which of them are tables.
 */
export function sqlitePlanReadNames(details: readonly string[]): string[] {
  const names = details.flatMap((detail) => {
    const step = sqliteStepOf(detail);
    return (step.kind === 'scan' || step.kind === 'search') && step.table ? [step.table] : [];
  });
  return [...new Set(names)];
}
