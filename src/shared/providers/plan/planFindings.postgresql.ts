/**
 * A PostgreSQL plan's findings. Pure. Most rules need ANALYZE. An index statement is offered only
 * for a condition `planFilterColumns.postgresql.ts` can parse.
 */
import {
  isAnalyzed,
  isIndexScan,
  type PostgresqlPlanNode,
  relationName
} from '../postgresql/postgresqlPlan';
import {
  castNote,
  filterColumnsOf,
  indexColumnsOf,
  joinFilterColumns,
  postgresqlName,
  sortKeyColumnsOf
} from './planFilterColumns.postgresql';
import {
  countText,
  type PlanFinding,
  type PlanFindingAction,
  percentText,
  sortFindings,
  withActionLabels,
  withSuccess
} from './planFindings';
import { planModelNodes } from './planMath';
import type { PlanModel, PlanNode } from './planModel';
import { postgresqlRelationSchema } from './planStatement';
import { stoppedEarlyOf } from './planStops';

/** A Seq Scan that read fewer rows than this is cheap to read in full, whatever it removed. */
const FILTERED_SCAN_MIN_ROWS = 10_000;
/** The share of the read rows the filter removed: at 90% the scan reads ten rows to keep one. */
const FILTERED_SCAN_MIN_REMOVED = 0.9;
/** A node under this share of the plan's time costs too little to be worth an index. */
const MIN_SHARE = 0.1;
/** An index scan whose filter removed this many times the rows it kept reads mostly waste. */
const INDEX_FILTER_RATIO = 10;
/** Fewer removed rows than this cost little, whatever the ratio. */
const INDEX_FILTER_MIN_ROWS = 1000;
/** An estimate off by this factor per loop can change the plan PostgreSQL picks. */
export const MISESTIMATE_FACTOR = 10;
/** An inner side that ran fewer loops than this is no repeated cost. */
const INNER_LOOPS_MIN = 1000;
/** An inner side under this share of the time is cheap, however many loops it ran. */
const INNER_SHARE_MIN = 0.2;
/** Heap fetches above this share of an index-only scan's rows mean the table is read too. */
const HEAP_FETCH_SHARE = 0.1;
const HEAP_FETCHES_MIN = 1000;
/** A node under this share of the time is not worth a note of where its blocks came from. */
const COLD_READ_SHARE = 0.2;
/** JIT above this share of the execution time is a cost of its own. */
const JIT_SHARE = 0.2;

/** A plan node with its model node and its parent's pair. */
interface Pair {
  pg: PostgresqlPlanNode;
  node: PlanNode;
  parent?: Pair;
  /** The statement the plan is of, when the caller knows it: it confirms a table's schema. */
  statement?: string;
  /** The node's own share of the plan's work, by the plan's `ShareBasis`. */
  share?: number;
}

/** Share of time, else of cost, else of rows read. */
type ShareBasis = 'time' | 'cost' | 'rows';

/** The words of a share's basis in a finding's text. */
const BASIS_WORDS: Record<ShareBasis, string> = {
  time: "the plan's time",
  cost: "the plan's estimated cost",
  rows: 'the rows the plan read'
};

/** Each node's own share of the plan's work, and the share of each node with the nodes under it. */
interface Shares {
  basis: ShareBasis;
  own: Map<string, number>;
  branch: Map<string, number>;
}

/**
 * Without times, rules read cost or rows: a 300,000-row scan keeping 1,500 is a finding either way.
 */
function sharesOf(root: PlanNode): Shares {
  const nodes = planModelNodes(root);
  const basis: ShareBasis = nodes.some((n) => n.metrics.share !== undefined)
    ? 'time'
    : nodes.some((n) => n.metrics.costShare !== undefined)
      ? 'cost'
      : 'rows';
  const own = new Map<string, number>();
  const read = nodes.reduce((sum, n) => sum + (n.metrics.rowsRead ?? 0), 0);
  for (const node of nodes) {
    const { share, costShare, rowsRead } = node.metrics;
    const value =
      basis === 'time'
        ? share
        : basis === 'cost'
          ? costShare
          : rowsRead !== undefined && read > 0
            ? rowsRead / read
            : undefined;
    if (value !== undefined) own.set(node.id, value);
  }
  const branch = new Map<string, number>();
  const visit = (node: PlanNode): number => {
    const sum = node.children.reduce((total, child) => total + visit(child), own.get(node.id) ?? 0);
    branch.set(node.id, sum);
    return sum;
  };
  visit(root);
  return { basis, own, branch };
}

/** Every node of the plan with its model node, the root first. The two trees have one shape. */
function pairsOf(plan: PostgresqlPlanNode, root: PlanNode): Pair[] {
  const out: Pair[] = [];
  const stack: Pair[] = [{ pg: plan, node: root }];
  while (stack.length > 0) {
    const pair = stack.pop() as Pair;
    out.push(pair);
    for (let i = pair.pg.children.length - 1; i >= 0; i--) {
      const node = pair.node.children[i];
      const pg = pair.pg.children[i];
      if (node && pg) stack.push({ pg, node, parent: pair });
    }
  }
  return out;
}

/** The node's name in a title: `Seq Scan on sales.orders`. */
const nameOf = (pair: Pair) => {
  const relation = relationName(pair.pg);
  return relation ? `${pair.pg.nodeType} on ${relation}` : pair.pg.nodeType;
};

/**
 * The relation as SQL, only when a schema confirms which table, so no other table on the path is
 * hit.
 */
function sqlRelation(pg: PostgresqlPlanNode, statement: string | undefined): string | undefined {
  if (pg.relation === undefined) return undefined;
  const known = postgresqlRelationSchema(
    {
      name: pg.relation,
      ...(pg.schema === undefined ? {} : { schema: pg.schema }),
      ...(pg.alias === undefined ? {} : { alias: pg.alias })
    },
    statement
  );
  if (!known) return undefined;
  return [known.schema, pg.relation]
    .flatMap((part) => (part ? [postgresqlName(part)] : []))
    .join('.');
}

/** An index statement on a relation's columns, or undefined when either is unknown. */
function indexStatement(
  pg: PostgresqlPlanNode,
  columns: readonly string[] | null,
  statement: string | undefined
) {
  const relation = sqlRelation(pg, statement);
  if (!relation || !columns || columns.length === 0) return undefined;
  return `CREATE INDEX CONCURRENTLY ON ${relation} (${columns.join(', ')});`;
}

/** An action with its statement only when there is one, and its note with the statement. */
const action = (
  kind: PlanFindingAction['kind'],
  label: string,
  sql: string | undefined,
  note?: string
): PlanFindingAction => ({ kind, label, ...(sql ? { sql, ...(note ? { note } : {}) } : {}) });

/** A row count per loop where the node ran more than one loop. */
const perLoop = (rows: number, loops: number) =>
  loops > 1 ? `${countText(rows)} rows per loop` : `${countText(rows)} rows`;

function filteredScan(pair: Pair, basis: ShareBasis): PlanFinding | undefined {
  const { pg, node, share } = pair;
  const { rowsRead, rowsRemoved, rowsActual } = node.metrics;
  if (pg.nodeType !== 'Seq Scan' || rowsRead === undefined || rowsRemoved === undefined) return;
  if (rowsRead <= FILTERED_SCAN_MIN_ROWS || share === undefined || share < MIN_SHARE) return;
  if (rowsRemoved < FILTERED_SCAN_MIN_REMOVED * rowsRead) return;
  const relation = relationName(pg) ?? 'the table';
  const columns = pg.filter ? filterColumnsOf(pg.filter, pg.alias) : null;
  return {
    ruleId: 'pg.filtered-scan',
    type: 'warning',
    nodeId: node.id,
    title: `${nameOf(pair)} read ${countText(rowsRead)} rows to keep ${countText(rowsActual ?? 0)}`,
    text: `PostgreSQL read ${countText(rowsRead)} rows of ${relation}, and the filter removed ${countText(rowsRemoved)} of them (${percentText(rowsRemoved / rowsRead)}). The scan holds ${percentText(share)} of ${BASIS_WORDS[basis]}.`,
    weight: share,
    actions: [
      action(
        'ddl',
        "An index on the filter's columns can avoid the read",
        indexStatement(pg, columns && indexColumnsOf(columns), pair.statement),
        castNote(columns, columns && indexColumnsOf(columns))
      )
    ]
  };
}

const INDEXED_READS = new Set(['Index Scan', 'Index Only Scan', 'Bitmap Heap Scan']);

function indexThenFilter(pair: Pair): PlanFinding | undefined {
  const { pg, node } = pair;
  const { rowsRemoved, rowsActual, loops } = node.metrics;
  if (!INDEXED_READS.has(pg.nodeType) || rowsRemoved === undefined || rowsActual === undefined) {
    return;
  }
  if (rowsRemoved <= INDEX_FILTER_MIN_ROWS || rowsRemoved <= INDEX_FILTER_RATIO * rowsActual)
    return;
  const byFilter = (pg.rowsRemovedByFilter ?? 0) * (loops ?? 1);
  const remover = byFilter >= rowsRemoved / 2 ? 'its filter' : 'its recheck';
  const through = pg.index ? `through ${pg.index}` : 'through its index';
  const found = rowsActual + rowsRemoved;
  const joined =
    pg.filter === undefined
      ? null
      : (() => {
          const filter = filterColumnsOf(pg.filter, pg.alias);
          const indexed = pg.indexCond ?? pg.recheckCond;
          const cond = indexed === undefined ? null : filterColumnsOf(indexed, pg.alias);
          return filter && cond ? joinFilterColumns(cond, filter) : null;
        })();
  const columns = joined && indexColumnsOf(joined);
  return {
    ruleId: 'pg.index-then-filter',
    type: 'warning',
    nodeId: node.id,
    title: `${nameOf(pair)} removed most of the rows it found`,
    text: `The scan found ${countText(found)} rows ${through}, and ${remover} removed ${countText(rowsRemoved)} of them, keeping ${countText(rowsActual)}.`,
    weight: pair.share ?? 0,
    actions:
      pg.filter === undefined
        ? []
        : [
            action(
              'ddl',
              "The index does not cover the filter's columns",
              indexStatement(pg, columns, pair.statement),
              castNote(joined, columns)
            )
          ]
  };
}

/** Steps a Limit stopped early; a blocking step under it still read everything. */
const stoppedByLimit = (pairs: readonly Pair[]): Set<string> =>
  stoppedEarlyOf(pairs.filter((pair) => !pair.parent).map((pair) => pair.node));

/** A scan of a table: the one node an ANALYZE of a table can act on. */
const isTableScan = (pg: PostgresqlPlanNode) =>
  pg.relation !== undefined && pg.nodeType.endsWith('Scan');

function misestimates(pairs: readonly Pair[], shares: Map<string, number>): PlanFinding[] {
  const stopped = stoppedByLimit(pairs);
  const flagged = new Map<string, 'under' | 'over'>();
  const out: PlanFinding[] = [];
  // The deepest node first: an error that starts low runs up through the nodes above it, and the
  // finding names only the node where it starts.
  for (const pair of [...pairs].reverse()) {
    const { pg, node } = pair;
    const miss = node.metrics.misestimate;
    if (!miss || miss.factor < MISESTIMATE_FACTOR || miss.direction === 'exact') continue;
    if (stopped.has(node.id) || !node.metrics.loops) continue;
    const parent = pair.parent;
    // No node reads the root's estimate, so a wrong one changes no choice of the planner. A node
    // under a Limit root keeps the rule: the Limit's cost reads its input's estimate.
    if (!parent) continue;
    const drivesLoop =
      parent?.pg.nodeType === 'Nested Loop' &&
      parent.pg.children[0] === pg &&
      miss.direction === 'under' &&
      (shares.get(parent.node.id) ?? 0) >= MIN_SHARE;
    const share = shares.get(node.id) ?? 0;
    if (share < MIN_SHARE && !drivesLoop) continue;
    if (node.children.some((child) => flagged.get(child.id) === miss.direction)) {
      flagged.set(node.id, miss.direction);
      continue;
    }
    flagged.set(node.id, miss.direction);
    const loops = node.metrics.loops;
    const expected = (node.metrics.rowsEstimated ?? 0) / loops;
    const got = (node.metrics.rowsActual ?? 0) / loops;
    const factor = countText(miss.factor);
    const how = miss.direction === 'under' ? `${factor} times more` : `${factor} times fewer`;
    const relation = sqlRelation(pg, pair.statement);
    out.push({
      ruleId: 'pg.misestimate',
      type: 'warning',
      nodeId: node.id,
      title: `${nameOf(pair)} returned ${how} rows than the planner expected`,
      text: `The planner expected ${perLoop(expected, loops)} and got ${countText(got)}.`,
      weight: drivesLoop ? Math.max(share, shares.get(parent?.node.id ?? '') ?? 0) : share,
      actions:
        relation && isTableScan(pg)
          ? [action('maintenance', 'One thing to try: ANALYZE the table', `ANALYZE ${relation};`)]
          : []
    });
  }
  return out;
}

function innerLoop(pair: Pair, shares: Shares): PlanFinding | undefined {
  const { pg, node } = pair;
  if (pg.nodeType !== 'Nested Loop') return;
  const at = pg.children.findIndex((child) => child.parentRelationship === 'Inner');
  const index = at === -1 ? 1 : at;
  const inner = pg.children[index];
  const innerNode = node.children[index];
  const loops = innerNode?.metrics.loops;
  if (!inner || !innerNode || loops === undefined || loops < INNER_LOOPS_MIN) return;
  const share = shares.branch.get(innerNode.id) ?? 0;
  const seq = inner.nodeType === 'Seq Scan';
  if (!seq && share < INNER_SHARE_MIN) return;
  const innerName = nameOf({ pg: inner, node: innerNode });
  const each = seq ? ' Each loop read the table in full.' : '';
  return {
    ruleId: 'pg.inner-loop',
    type: 'warning',
    nodeId: innerNode.id,
    title: `The inner side of a Nested Loop ran ${countText(loops)} times`,
    text: `The Nested Loop ran its inner side, ${innerName}, ${countText(loops)} times, and that side holds ${percentText(share)} of ${BASIS_WORDS[shares.basis]}.${each}`,
    weight: share,
    actions:
      seq && inner.relation
        ? [
            action(
              'ddl',
              "An index on the inner table's join columns lets each loop read only its rows",
              undefined
            )
          ]
        : []
  };
}

const WORK_MEM = 'work_mem is the setting that bounds this memory';
const LOSSY_WORK_MEM =
  'When the index is not a BRIN index, which is lossy by design, work_mem is the setting that bounds the bitmap';
const LOSSY_EXACT_WORK_MEM = 'work_mem is the setting that bounds the bitmap';

function spill(pair: Pair): PlanFinding | undefined {
  const { pg, node } = pair;
  const base = { type: 'warning' as const, nodeId: node.id, weight: pair.share ?? 0 };
  const actions = [action('setting', WORK_MEM, undefined)];
  if (pg.nodeType.endsWith('Sort') && pg.sortSpaceType === 'Disk' && pg.sortSpaceUsed) {
    const method = pg.sortMethod ? ` (${pg.sortMethod})` : '';
    return {
      ...base,
      ruleId: 'pg.spill',
      title: `${nameOf(pair)} wrote to disk`,
      text: `The sort wrote ${countText(pg.sortSpaceUsed)} kB to disk${method}, because its rows did not fit in memory.`,
      actions
    };
  }
  const batches = pg.hashBatches;
  const planned = pg.originalHashBatches;
  if (pg.nodeType === 'Hash' && batches && (batches > 1 || (planned && planned !== batches))) {
    const written = node.metrics.buffers?.tempWritten;
    const size = written ? `, and wrote ${countText(written)} blocks to temporary files` : '';
    const plan = planned && planned !== batches ? ` (planned ${countText(planned)})` : '';
    return {
      ...base,
      ruleId: 'pg.spill',
      title: `${nameOf(pair)} split its input into ${countText(batches)} batches`,
      text: `The hash table did not fit in memory, so it used ${countText(batches)} batches${plan}${size}.`,
      actions
    };
  }
  if (pg.nodeType === 'Bitmap Heap Scan' && pg.lossyHeapBlocks) return lossyBlocks(pair, base);
  return undefined;
}

/**
 * Lossy blocks matter when the recheck removed more than it kept; a healthy BRIN scan is all lossy.
 */
function lossyBlocks(
  pair: Pair,
  base: { type: 'warning'; nodeId: string; weight: number }
): PlanFinding | undefined {
  const { pg, node } = pair;
  const lossy = pg.lossyHeapBlocks ?? 0;
  const removed = (pg.rowsRemovedByIndexRecheck ?? 0) * (node.metrics.loops ?? 1);
  const kept = node.metrics.rowsActual ?? 0;
  if (removed <= kept || (pair.share ?? 0) < MIN_SHARE) return undefined;
  const counts = `The recheck removed ${countText(removed)} rows and kept ${countText(kept)}.`;
  const title = `${nameOf(pair)} rechecked ${countText(lossy)} lossy blocks`;
  if (pg.exactHeapBlocks === 0) {
    return {
      ...base,
      ruleId: 'pg.spill',
      title,
      text: `Every heap block of the bitmap scan was lossy, so it rechecked each row of ${countText(lossy)} blocks. ${counts} An index such as BRIN gives whole blocks by design.`,
      actions: []
    };
  }
  return {
    ...base,
    ruleId: 'pg.spill',
    title,
    text: `The bitmap scan rechecked every row of ${countText(lossy)} lossy blocks: for those blocks the bitmap kept the page and not the rows. ${counts}`,
    actions: [action('setting', overWorkMem(pg) ? LOSSY_EXACT_WORK_MEM : LOSSY_WORK_MEM, undefined)]
  };
}

/** work_mem caused the loss only for one non-BRIN index scan with exact blocks too. */
function overWorkMem(pg: PostgresqlPlanNode): boolean {
  if (!pg.exactHeapBlocks) return false;
  const [input] = pg.children;
  if (pg.children.length !== 1 || input?.nodeType !== 'Bitmap Index Scan') return false;
  return !/brin/i.test(input.index ?? '');
}

function heapFetches(pair: Pair): PlanFinding | undefined {
  const { pg, node } = pair;
  const fetches = pg.heapFetches;
  const rows = node.metrics.rowsActual;
  if (pg.nodeType !== 'Index Only Scan' || fetches === undefined || rows === undefined) return;
  if (fetches <= HEAP_FETCHES_MIN || fetches <= HEAP_FETCH_SHARE * rows) return;
  const relation = sqlRelation(pg, pair.statement);
  return {
    ruleId: 'pg.heap-fetches',
    type: 'warning',
    nodeId: node.id,
    title: `${nameOf(pair)} read the table for ${countText(fetches)} rows`,
    text: `It returned ${countText(rows)} rows. The visibility map did not mark the pages of the ${countText(fetches)} as visible, so it read them from the table.`,
    weight: pair.share ?? 0,
    actions: relation
      ? [action('maintenance', 'VACUUM updates the visibility map', `VACUUM ${relation};`)]
      : []
  };
}

function workers(pair: Pair, shares: Map<string, number>): PlanFinding | undefined {
  const { node } = pair;
  const planned = node.metrics.workers?.planned;
  const launched = node.metrics.workers?.launched;
  if (planned === undefined || launched === undefined || launched >= planned) return;
  return {
    ruleId: 'pg.workers',
    type: 'info',
    nodeId: node.id,
    title: `${pair.pg.nodeType} launched ${countText(launched)} of ${countText(planned)} workers`,
    text: 'The work ran in fewer processes than planned.',
    weight: shares.get(node.id) ?? 0,
    actions: []
  };
}

const SORTS = new Set(['Sort', 'Incremental Sort']);

function sortTopN(
  pair: Pair,
  shares: Map<string, number>,
  timed: boolean
): PlanFinding | undefined {
  const { pg, node, parent } = pair;
  const input = pg.children[0];
  if (!SORTS.has(pg.nodeType) || parent?.pg.nodeType !== 'Limit' || !input) return;
  if (!isTableScan(input)) return;
  const relation = relationName(input) ?? 'the table';
  const limit = parent.pg.actualRows ?? parent.pg.rows;
  const first = limit === undefined ? 'its first rows' : `its first ${countText(limit)}`;
  const keys = pg.sortKey ? sortKeyColumnsOf(pg.sortKey) : null;
  // A filter of equalities only: an index on those columns, then the sort keys, gives the rows in
  // order. A range term or a filter that does not parse gives no statement.
  const filter =
    input.filter === undefined
      ? { equality: [], range: [] }
      : filterColumnsOf(input.filter, input.alias);
  const columns =
    keys && filter && filter.range.length === 0 ? [...filter.equality, ...keys] : null;
  const weight = timed
    ? (shares.get(node.id) ?? 0)
    : planModelNodes(node).reduce((sum, n) => sum + (n.metrics.costShare ?? 0), 0);
  return {
    ruleId: 'pg.sort-top-n',
    type: 'info',
    nodeId: node.id,
    title: `The plan sorts ${relation} to return ${first}`,
    // A plain sort takes all of its input first; an incremental sort sorts each group of the
    // presorted keys and can stop early.
    text:
      pg.nodeType === 'Incremental Sort'
        ? 'An incremental sort sorts each group of rows that share the presorted keys, so it can stop after the first groups.'
        : 'A sort reads all of its input before it returns the first row.',
    weight,
    actions: [
      action(
        'ddl',
        `An index on ${relation} in the sort order lets PostgreSQL read the first rows without the sort`,
        indexStatement(input, columns, pair.statement),
        castNote(filter, columns)
      )
    ]
  };
}

function coldRead(pair: Pair): PlanFinding | undefined {
  const { node, share } = pair;
  const { buffers } = node.metrics;
  if (share === undefined || share < COLD_READ_SHARE || !buffers) return;
  const read = buffers.read ?? 0;
  const hit = buffers.hit ?? 0;
  if (read <= hit) return;
  return {
    ruleId: 'pg.cold-read',
    type: 'info',
    nodeId: node.id,
    title: `${nameOf(pair)} read most blocks from outside PostgreSQL's shared buffers`,
    // The counts are buffer accesses, and a read outside the shared buffers can still come from
    // the operating system's cache.
    text: `The node read ${countText(read)} blocks from outside PostgreSQL's shared buffers and found ${countText(hit)} in them. The counts are buffer accesses, not distinct blocks, and a read outside the shared buffers can still come from the operating system's cache. A second run can differ, because this run put the blocks in the shared buffers.`,
    weight: share,
    actions: []
  };
}

function jit(model: PlanModel): PlanFinding | undefined {
  const { jitMs, executionMs } = model.summary;
  if (jitMs === undefined || !executionMs || jitMs <= JIT_SHARE * executionMs) return;
  const share = Math.min(1, jitMs / executionMs);
  return {
    ruleId: 'pg.jit',
    type: 'info',
    title: `JIT took ${percentText(share)} of the execution`,
    text: `JIT compilation took ${jitMs.toFixed(1)} ms of the ${executionMs.toFixed(1)} ms execution.`,
    weight: share,
    actions: []
  };
}

/** A sequential scan above this share makes an index read no good sign. */
const SEQ_SCAN_LEADS = 0.2;

/** The plan's one success: it reads through an index, or no estimate is off by 10 times or more. */
function success(pairs: readonly Pair[], analyzed: boolean): PlanFinding | undefined {
  const close =
    analyzed &&
    pairs.every(({ node }) => (node.metrics.misestimate?.factor ?? 1) < MISESTIMATE_FACTOR);
  const indexed = pairs.find(({ pg }) => isIndexScan(pg.nodeType));
  const estimates = close ? ', and no row estimate is off by 10 times or more' : '';
  // A sequential scan with a large share leads the plan: the index read of another step is then
  // not the plan's good sign, so the success is left out.
  const seqLeads = pairs.some(
    ({ pg, share }) => pg.nodeType === 'Seq Scan' && (share ?? 0) >= SEQ_SCAN_LEADS
  );
  if (indexed && !seqLeads) {
    const index = indexed.pg.index ? ` ${indexed.pg.index}` : ' an index';
    const relation = relationName(indexed.pg);
    return {
      ruleId: 'pg.uses-index',
      type: 'success',
      // The step that reads through the index, so the view can name it, as MongoDB's.
      nodeId: indexed.node.id,
      // What is true of the one step: its table is read through its index.
      title: relation ? `${relation} is read through${index}` : `The plan reads through${index}`,
      text: `The plan reads through${index}${estimates}.`,
      weight: 0,
      actions: []
    };
  }
  if (!close) return undefined;
  return {
    ruleId: 'pg.good-estimates',
    type: 'success',
    title: 'No row estimate is off by 10 times or more',
    text: "The planner's row estimate of each step is within 10 times of the rows the step returned.",
    weight: 0,
    actions: []
  };
}

/**
 * The findings in view order; an index statement names a table only when its schema is confirmed.
 */
export function postgresqlFindings(
  plan: PostgresqlPlanNode,
  model: PlanModel,
  statement?: string
): PlanFinding[] {
  const pairs = pairsOf(plan, model.root);
  for (const pair of pairs) if (statement !== undefined) pair.statement = statement;
  const analyzed = isAnalyzed(plan);
  const shares = sharesOf(model.root);
  for (const pair of pairs) {
    const share = shares.own.get(pair.node.id);
    if (share !== undefined) pair.share = share;
  }
  const out: PlanFinding[] = [];
  const push = (finding: PlanFinding | undefined) => {
    if (finding) out.push(finding);
  };
  for (const pair of pairs) {
    if (analyzed) {
      push(filteredScan(pair, shares.basis));
      push(indexThenFilter(pair));
      push(innerLoop(pair, shares));
      push(spill(pair));
      push(heapFetches(pair));
      push(workers(pair, shares.branch));
      push(coldRead(pair));
    }
    push(sortTopN(pair, shares.branch, analyzed));
  }
  if (analyzed) out.push(...misestimates(pairs, shares.branch));
  push(jit(model));
  const order = planModelNodes(model.root).map((node) => node.id);
  return withActionLabels(sortFindings(withSuccess(out, success(pairs, analyzed)), order));
}
