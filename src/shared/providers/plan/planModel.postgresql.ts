/**
 * A PostgreSQL plan in the engine-neutral model. PostgreSQL reports one loop, so time is that times
 * the loops, divided by the processes under a Gather. InitPlans, SubPlans and CTEs count in their
 * parent or reader; nodes near workers or subplans are `approximate`.
 */
import {
  actualRowsOf,
  isAnalyzed,
  type PostgresqlPlanNode,
  planNodes,
  postgresqlRowsToChange,
  relationName
} from '../postgresql/postgresqlPlan';
import type {
  PostgresqlBuffers,
  PostgresqlWal,
  PostgresqlWorker
} from '../postgresql/postgresqlPlanFields';
import { capPlanDepth, MORE_STEPS, moreStepsNode } from './planDepth';
import {
  POSTGRESQL_NODE_DESCRIPTIONS,
  POSTGRESQL_OPERATION_DESCRIPTIONS
} from './planDescriptions.postgresql';
import { postgresqlFindings } from './planFindings.postgresql';
import { derivePlanMetrics, overLoops, planModelNodes, rowsRemovedOf } from './planMath';
import {
  childId,
  type PlanBuffers,
  type PlanCondition,
  type PlanExtra,
  type PlanMetrics,
  type PlanModel,
  type PlanNode,
  type PlanSummary,
  ROOT_ID
} from './planModel';

/** The nodes that collect the rows of parallel workers. */
const GATHER_NODES = new Set(['Gather', 'Gather Merge']);

/** Their actual rows do not compare with the planner's, so they get no misestimate. */
const ROWS_NOT_COMPARABLE = new Set(['BitmapAnd', 'BitmapOr', 'Bitmap Index Scan']);

/** The server's plan node that stands for the steps under the deepest level. */
const moreStepsPlan = (): PostgresqlPlanNode => ({ nodeType: MORE_STEPS, children: [] });

/** The InitPlan of a CTE, `CTE recent`: its name, or `undefined` for another node. */
function cteOf(node: PostgresqlPlanNode): string | undefined {
  const name = node.subplanName;
  return node.parentRelationship === 'InitPlan' && name?.startsWith('CTE ')
    ? name.slice('CTE '.length)
    : undefined;
}

/** A node is a subplan: PostgreSQL runs it for its parent's expressions. */
const isSubplan = (node: PostgresqlPlanNode) =>
  node.parentRelationship === 'InitPlan' || node.parentRelationship === 'SubPlan';

/** The processes of the Gather above a node: its launched workers and the leader. */
type Processes = number | undefined;

/** A node's time with the nodes under it, over its loops, as wall time. 0 for a node that never ran. */
function totalMsOf(node: PostgresqlPlanNode, processes: Processes): number | undefined {
  const { actualTotalTime: perLoop, actualLoops: loops } = node;
  if (perLoop === undefined || loops === undefined) return undefined;
  if (loops === 0) return 0;
  return (perLoop * loops) / (processes ?? 1);
}

/** A node's conditions, each under its own label. */
function conditionsOf(node: PostgresqlPlanNode): PlanCondition[] {
  const out: PlanCondition[] = [];
  const add = (role: PlanCondition['role'], label: string, text: string | undefined) => {
    if (text !== undefined) out.push({ role, label, text });
  };
  add('filter', 'Filter', node.filter);
  add('index', 'Index condition', node.indexCond);
  add('index', 'Recheck condition', node.recheckCond);
  add('join', 'Join condition', node.joinCond);
  add('join', 'Join filter', node.joinFilter);
  if (node.sortKey?.length) add('sort', 'Sort key', node.sortKey.join(', '));
  if (node.presortedKey?.length) add('sort', 'Presorted key', node.presortedKey.join(', '));
  if (node.groupKey?.length) add('group', 'Group key', node.groupKey.join(', '));
  return out;
}

/** PostgreSQL's buffers in the model's words: shared and local blocks together, then temporary. */
function planBuffersOf(buffers: PostgresqlBuffers): PlanBuffers {
  const both = (shared: number | undefined, local: number | undefined) =>
    shared === undefined && local === undefined ? undefined : (shared ?? 0) + (local ?? 0);
  const time = (main: number | undefined, temp: number | undefined) =>
    main === undefined && temp === undefined ? undefined : (main ?? 0) + (temp ?? 0);
  const fields: PlanBuffers = {
    hit: both(buffers.sharedHit, buffers.localHit),
    read: both(buffers.sharedRead, buffers.localRead),
    dirtied: both(buffers.sharedDirtied, buffers.localDirtied),
    written: both(buffers.sharedWritten, buffers.localWritten),
    tempRead: buffers.tempRead,
    tempWritten: buffers.tempWritten,
    ioReadMs: time(buffers.ioReadTime, buffers.tempIoReadTime),
    ioWriteMs: time(buffers.ioWriteTime, buffers.tempIoWriteTime)
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as PlanBuffers;
}

/** The detail rows of PostgreSQL's buffers, by kind: `Shared hit 937`. */
function bufferExtras(group: string, buffers: PostgresqlBuffers | undefined): PlanExtra[] {
  if (buffers === undefined) return [];
  const rows: Array<[string, number | undefined, string]> = [
    ['Shared hit', buffers.sharedHit, 'blocks'],
    ['Shared read', buffers.sharedRead, 'blocks'],
    ['Shared dirtied', buffers.sharedDirtied, 'blocks'],
    ['Shared written', buffers.sharedWritten, 'blocks'],
    ['Local hit', buffers.localHit, 'blocks'],
    ['Local read', buffers.localRead, 'blocks'],
    ['Local dirtied', buffers.localDirtied, 'blocks'],
    ['Local written', buffers.localWritten, 'blocks'],
    ['Temp read', buffers.tempRead, 'blocks'],
    ['Temp written', buffers.tempWritten, 'blocks'],
    ['I/O read time', buffers.ioReadTime, 'ms'],
    ['I/O write time', buffers.ioWriteTime, 'ms'],
    ['Temp I/O read time', buffers.tempIoReadTime, 'ms'],
    ['Temp I/O write time', buffers.tempIoWriteTime, 'ms']
  ];
  // A count of 0 says nothing a reader needs: the row shows only what the node used.
  return rows.flatMap(([label, value, unit]) =>
    value === undefined || value === 0 ? [] : [{ group, label, value, unit }]
  );
}

/** WAL detail rows; `zeros` keeps 0 rows so a read that wrote none says so. */
function walExtras(group: string, wal: PostgresqlWal | undefined, zeros: boolean): PlanExtra[] {
  if (wal === undefined) return [];
  const rows: Array<[string, number | undefined, string | undefined]> = [
    ['Records', wal.records, undefined],
    ['Full page images', wal.fullPageImages, undefined],
    ['Bytes', wal.bytes, 'bytes'],
    ['Buffers full', wal.buffersFull, undefined]
  ];
  return rows.flatMap(([label, value, unit]) =>
    value === undefined || (value === 0 && !zeros)
      ? []
      : [{ group, label, value, ...(unit ? { unit } : {}) }]
  );
}

/** A count and the planner's count before it grew: `16`, or `16 (planned 4)`. */
const grown = (value: number | undefined, original: number | undefined) =>
  value === undefined
    ? undefined
    : original === undefined || original === value
      ? value
      : `${value} (planned ${original})`;

/** One worker's line: its rows and time, or its sort. */
function workerLine(worker: PostgresqlWorker): string {
  const parts: string[] = [];
  if (worker.actualRows !== undefined) parts.push(`${worker.actualRows} rows`);
  if (worker.actualTotalTime !== undefined) parts.push(`${worker.actualTotalTime} ms`);
  if (worker.sortMethod !== undefined) parts.push(worker.sortMethod);
  if (worker.sortSpaceUsed !== undefined) {
    parts.push(`${worker.sortSpaceUsed} kB ${worker.sortSpaceType ?? ''}`.trim());
  }
  return parts.join(', ');
}

/** A node's other facts, for its detail panel. */
function extrasOf(node: PostgresqlPlanNode): PlanExtra[] {
  const out: PlanExtra[] = [];
  const add = (group: string, label: string, value: string | number | undefined, unit?: string) => {
    if (value !== undefined) out.push({ group, label, value, ...(unit ? { unit } : {}) });
  };
  add('Plan', 'Strategy', node.strategy);
  add('Plan', 'Partial mode', node.partialMode);
  add('Plan', 'CTE', node.cteName);
  add('Plan', 'Operation', node.operation);
  add('Plan', 'Parent relationship', node.parentRelationship);
  add('Plan', 'Subplan', node.subplanName);
  add('Plan', 'Startup cost', node.startupCost);
  add('Plan', 'Width', node.width, 'bytes');
  if (node.parallelAware === true) add('Plan', 'Parallel aware', 'yes');
  if (node.disabled === true) add('Plan', 'Disabled', 'a setting disabled this kind of node');
  if (node.output?.length) add('Plan', 'Output', node.output.join(', '));
  add('Time', 'Startup time per loop', node.actualStartupTime, 'ms');
  add('Rows', 'Removed by filter per loop', node.rowsRemovedByFilter);
  add('Rows', 'Removed by index recheck per loop', node.rowsRemovedByIndexRecheck);
  add('Rows', 'Removed by join filter per loop', node.rowsRemovedByJoinFilter);
  add('Rows', 'Heap fetches', node.heapFetches);
  add('Rows', 'Index searches', node.indexSearches);
  add('Sort', 'Sort method', node.sortMethod);
  if (node.sortSpaceUsed !== undefined) {
    add('Sort', `Sort space (${node.sortSpaceType ?? 'unknown'})`, node.sortSpaceUsed, 'kB');
  }
  add('Hash', 'Buckets', grown(node.hashBuckets, node.originalHashBuckets));
  add('Hash', 'Batches', grown(node.hashBatches, node.originalHashBatches));
  add('Memory', 'Peak memory', node.peakMemoryUsage, 'kB');
  add('Heap', 'Exact heap blocks', node.exactHeapBlocks);
  add('Heap', 'Lossy heap blocks', node.lossyHeapBlocks);
  for (const worker of node.workers ?? []) {
    add('Workers', `Worker ${worker.number}`, workerLine(worker));
  }
  // The buffers as PostgreSQL gives them: with the nodes under this one.
  out.push(...bufferExtras('Buffers with the nodes under it', node.buffers));
  out.push(...walExtras('WAL with the nodes under it', node.wal, false));
  return out;
}

/** A node's numbers, without the derived ones. */
function metricsOf(node: PostgresqlPlanNode, processes: Processes): PlanMetrics {
  const loops = node.actualLoops;
  const rowsRemoved = rowsRemovedOf(
    [node.rowsRemovedByFilter, node.rowsRemovedByIndexRecheck, node.rowsRemovedByJoinFilter],
    loops
  );
  const rowsActual = overLoops(node.actualRows, loops);
  const metrics: PlanMetrics = {};
  const put = <K extends keyof PlanMetrics>(key: K, value: PlanMetrics[K] | undefined) => {
    if (value !== undefined) metrics[key] = value;
  };
  put('totalMs', totalMsOf(node, processes));
  put('costTotal', node.totalCost);
  // Per-loop estimates; a `ModifyTable` shows none, since the summary says what it changes.
  if (node.nodeType !== 'ModifyTable') {
    put('rowsEstimated', overLoops(node.rows, loops === 0 ? 1 : loops));
  }
  put('rowsActual', rowsActual);
  put('loops', loops);
  put('rowsRemoved', rowsRemoved);
  // A scan read the rows it returned and the rows its filter and recheck removed.
  if (node.relation !== undefined && rowsActual !== undefined) {
    put('rowsRead', rowsActual + (rowsRemoved ?? 0));
  }
  if (node.buffers !== undefined) put('buffersTotal', planBuffersOf(node.buffers));
  // A sort in memory or on disk, a hash's or a Memoize's peak memory, in kB.
  const disk = node.sortSpaceType === 'Disk';
  put('memoryKb', disk ? undefined : (node.sortSpaceUsed ?? node.peakMemoryUsage));
  put('diskKb', disk ? node.sortSpaceUsed : undefined);
  if (node.workersPlanned !== undefined) {
    metrics.workers = {
      planned: node.workersPlanned,
      ...(node.workersLaunched === undefined ? {} : { launched: node.workersLaunched })
    };
  }
  return metrics;
}

/** The loops of a Gather's first child, else launched workers plus the leader. */
function processesUnder(gather: PostgresqlPlanNode): number {
  const loops = gather.children[0]?.actualLoops;
  return loops !== undefined && loops > 0 ? loops : (gather.workersLaunched ?? 0) + 1;
}

/**
 * A model node without derived numbers; `hidden` counts the steps a "More steps" node stands for.
 */
function modelNodeOf(
  node: PostgresqlPlanNode,
  id: string,
  processes: Processes,
  inSubplan: boolean,
  hidden: (node: PostgresqlPlanNode) => number | undefined
): PlanNode {
  const more = hidden(node);
  if (more !== undefined) return moreStepsNode(id, more);
  const gather = GATHER_NODES.has(node.nodeType);
  const childProcesses = gather ? processesUnder(node) : processes;
  const subplan = inSubplan || isSubplan(node);
  const description =
    (node.operation && POSTGRESQL_OPERATION_DESCRIPTIONS[node.operation]) ||
    POSTGRESQL_NODE_DESCRIPTIONS[node.nodeType];
  const relation = relationName(node);
  return {
    id,
    kind: node.nodeType,
    ...(description ? { description } : {}),
    ...(relation ? { relation } : {}),
    ...(node.alias !== undefined && node.alias !== node.relation ? { alias: node.alias } : {}),
    ...(node.index ? { index: node.index } : {}),
    ...(node.joinType ? { joinType: node.joinType } : {}),
    children: node.children.map((child, i) =>
      modelNodeOf(child, childId(id, i), childProcesses, subplan, hidden)
    ),
    metrics: metricsOf(node, processes),
    conditions: conditionsOf(node),
    extras: extrasOf(node),
    approximate: subplan || gather || processes !== undefined || node.children.some(isSubplan)
  };
}

/**
 * Each CTE's time goes to the CTE Scan that ran it: the longest reader in its own query scope,
 * first on a tie. Shared CTEs split their time, approximately.
 */
function ownCtes(plan: PostgresqlPlanNode, root: PlanNode): PlanNode {
  // The plan's nodes with their model nodes and their parents, in the plan's order, with a stack.
  const pairs: Array<{ pg: PostgresqlPlanNode; model: PlanNode; parent: number }> = [];
  const stack = [{ pg: plan, model: root, parent: -1 }];
  while (stack.length > 0) {
    const entry = stack.pop() as (typeof pairs)[number];
    const index = pairs.length;
    pairs.push(entry);
    for (let k = entry.pg.children.length - 1; k >= 0; k--) {
      const model = entry.model.children[k];
      const pg = entry.pg.children[k];
      if (model && pg) stack.push({ pg, model, parent: index });
    }
  }
  /** The producer of a CTE Scan: the InitPlan `CTE name` of the nearest node above it. */
  const producerOf = (scan: number, name: string): number | undefined => {
    for (let at = pairs[scan]?.parent ?? -1; at >= 0; at = pairs[at]?.parent ?? -1) {
      const found = pairs.findIndex((pair) => pair.parent === at && cteOf(pair.pg) === name);
      if (found >= 0) return found;
    }
    return undefined;
  };
  const scansOf = new Map<number, string[]>();
  const producerIdOf = new Map<string, string>();
  pairs.forEach(({ pg, model }, index) => {
    if (pg.nodeType !== 'CTE Scan' || pg.cteName === undefined) return;
    const producer = producerOf(index, pg.cteName);
    if (producer !== undefined) scansOf.set(producer, [...(scansOf.get(producer) ?? []), model.id]);
    const producerId = producer === undefined ? undefined : pairs[producer]?.model.id;
    if (producerId !== undefined) producerIdOf.set(model.id, producerId);
  });
  const owners = new Map<string, string>();
  const shared = new Set<string>();
  const totalOf = new Map(pairs.map(({ model }) => [model.id, model.metrics.totalMs ?? 0]));
  for (const [producer, scans] of scansOf) {
    const runner = scans.reduce<string | undefined>(
      (best, scan) =>
        best === undefined || (totalOf.get(scan) ?? 0) > (totalOf.get(best) ?? 0) ? scan : best,
      undefined
    );
    const model = pairs[producer]?.model;
    if (runner === undefined || !model) continue;
    owners.set(model.id, runner);
    if (scans.length > 1) for (const scan of scans) shared.add(scan);
  }
  const mark = (node: PlanNode): PlanNode => {
    const owner = owners.get(node.id);
    const producer = producerIdOf.get(node.id);
    return {
      ...node,
      ...(owner === undefined ? {} : { timeOwner: owner }),
      ...(producer === undefined ? {} : { cteProducer: producer }),
      approximate: node.approximate || shared.has(node.id),
      children: node.children.map(mark)
    };
  };
  return mark(root);
}

/** The typed EXPLAIN's options, read from what the plan holds. */
function optionsOf(plan: PostgresqlPlanNode): string[] {
  const nodes = planNodes(plan);
  return [
    ...(isAnalyzed(plan) ? ['ANALYZE'] : []),
    ...(plan.buffers !== undefined ? ['BUFFERS'] : []),
    ...(nodes.some((node) => node.output !== undefined) ? ['VERBOSE'] : []),
    ...(plan.settings !== undefined ? ['SETTINGS'] : []),
    ...(plan.wal !== undefined ? ['WAL'] : []),
    // ANALYZE with no time on a node that ran: TIMING OFF.
    ...(isAnalyzed(plan) && plan.actualLoops !== 0 && plan.actualTotalTime === undefined
      ? ['TIMING OFF']
      : []),
    ...(plan.serialization !== undefined ? ['SERIALIZE'] : []),
    ...(plan.planningMemory !== undefined ? ['MEMORY'] : [])
  ];
}

/** The plan's own facts: the planning buffers, JIT, the triggers and the settings. */
function summaryExtrasOf(plan: PostgresqlPlanNode): PlanExtra[] {
  const out: PlanExtra[] = bufferExtras('Planning buffers', plan.planningBuffers);
  const { jit } = plan;
  if (jit) {
    const add = (label: string, value: number | undefined, unit?: string) => {
      if (value !== undefined) out.push({ group: 'JIT', label, value, ...(unit ? { unit } : {}) });
    };
    add('Functions', jit.functions);
    add('Generation', jit.generationMs, 'ms');
    add('Inlining', jit.inliningMs, 'ms');
    add('Optimization', jit.optimizationMs, 'ms');
    add('Emission', jit.emissionMs, 'ms');
    if (jit.options.length > 0) {
      out.push({ group: 'JIT', label: 'Options', value: jit.options.join(', ') });
    }
  }
  for (const trigger of plan.triggers ?? []) {
    const on = trigger.relation ? ` on ${trigger.relation}` : '';
    const calls = trigger.calls === undefined ? '' : `, ${trigger.calls} calls`;
    out.push({
      group: 'Triggers',
      label: `${trigger.name}${on}`,
      value: `${trigger.timeMs ?? 0} ms${calls}`
    });
  }
  for (const [name, value] of Object.entries(plan.settings ?? {})) {
    out.push({ group: 'Settings', label: name, value });
  }
  // The root's WAL holds every node's: the plan's total, 0 included.
  out.push(...walExtras('WAL', plan.wal, true));
  const { serialization, planningMemory } = plan;
  const add = (group: string, label: string, value: string | number | undefined, unit?: string) => {
    if (value !== undefined) out.push({ group, label, value, ...(unit ? { unit } : {}) });
  };
  add('Serialization', 'Time', serialization?.timeMs, 'ms');
  add('Serialization', 'Output', serialization?.outputKb, 'kB');
  add('Serialization', 'Format', serialization?.format);
  out.push(...bufferExtras('Serialization buffers', serialization?.buffers));
  add('Planning memory', 'Used', planningMemory?.usedKb, 'kB');
  add('Planning memory', 'Allocated', planningMemory?.allocatedKb, 'kB');
  return out;
}

/** A PostgreSQL plan in the engine-neutral model, with its derived numbers. */
export function postgresqlPlanModel(plan: PostgresqlPlanNode, statement?: string): PlanModel {
  const analyzed = isAnalyzed(plan);
  const rowsToChange = postgresqlRowsToChange(plan);
  const summary: PlanSummary = {
    engine: 'postgresql',
    // A typed EXPLAIN names no request: its plan says what it holds.
    mode: plan.request?.mode ?? (analyzed ? 'analyze' : 'estimate'),
    options: plan.request?.options ?? optionsOf(plan),
    ...(plan.request ? { requested: true as const } : {}),
    extras: summaryExtrasOf(plan)
  };
  const put = <K extends keyof PlanSummary>(key: K, value: PlanSummary[K] | undefined) => {
    if (value !== undefined) summary[key] = value;
  };
  put('executionMs', plan.executionTime);
  put('planningMs', plan.planningTime);
  put('jitMs', plan.jit?.totalMs);
  put('rowsReturned', actualRowsOf(plan));
  put('rowsEstimated', rowsToChange === undefined ? plan.rows : undefined);
  put('rowsToChange', rowsToChange);
  put('cost', plan.totalCost);
  // The plan cut at the deepest level the model holds; the findings read the same tree.
  const { root: capped, hidden } = capPlanDepth(plan, moreStepsPlan);
  const root = derivePlanMetrics(
    ownCtes(capped, modelNodeOf(capped, ROOT_ID, undefined, false, hidden))
  );
  for (const node of planModelNodes(root)) {
    if (ROWS_NOT_COMPARABLE.has(node.kind)) delete node.metrics.misestimate;
  }
  const model: PlanModel = { summary, root };
  return { ...model, findings: postgresqlFindings(capped, model, statement) };
}
