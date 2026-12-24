/**
 * The fields of a PostgreSQL JSON plan, read from PostgreSQL's own key names. Pure.
 * `postgresqlPlan.ts` walks the tree and reads each node's fields here, and the root's fields that
 * PostgreSQL writes beside "Plan". A field the server did not give stays absent, never 0.
 *
 * PostgreSQL gives the rows, the times and the removed rows of one loop, and the buffers and the
 * I/O times of the node with every node under it. BUFFERS gives the blocks; `track_io_timing`
 * gives the I/O times. PostgreSQL 17 and later name the I/O times by buffer kind (`Shared I/O Read
 * Time`); 16 and earlier give one `I/O Read Time`.
 */

/** A node's buffers in blocks and its I/O times in ms, with the nodes under it. */
export interface PostgresqlBuffers {
  sharedHit?: number;
  sharedRead?: number;
  sharedDirtied?: number;
  sharedWritten?: number;
  localHit?: number;
  localRead?: number;
  localDirtied?: number;
  localWritten?: number;
  tempRead?: number;
  tempWritten?: number;
  /** The time of reads and writes of shared and local blocks. */
  ioReadTime?: number;
  ioWriteTime?: number;
  /** The time of reads and writes of temporary blocks (PostgreSQL 15 and later). */
  tempIoReadTime?: number;
  tempIoWriteTime?: number;
}

/** One parallel worker's part of a node, as `Workers` lists it. */
export interface PostgresqlWorker {
  number: number;
  actualStartupTime?: number;
  actualTotalTime?: number;
  actualRows?: number;
  actualLoops?: number;
  sortMethod?: string;
  sortSpaceUsed?: number;
  sortSpaceType?: string;
  buffers?: PostgresqlBuffers;
}

/** The fields of one node, in the names PostgreSQL's JSON gives. */
export interface PostgresqlNodeFields {
  relation?: string;
  schema?: string;
  alias?: string;
  index?: string;
  /** The join type of a join node, the strategy of an aggregate. */
  joinType?: string;
  strategy?: string;
  startupCost?: number;
  totalCost?: number;
  /** The planner's estimate of the rows of one loop. */
  rows?: number;
  width?: number;
  /**
   * The conditions, as PostgreSQL writes them. `joinCond` is a hash or merge join's `Hash Cond`
   * or `Merge Cond`, and `joinFilter` the `Join Filter` a join checks after it: one join can have
   * both. `recheckCond` is a bitmap heap scan's `Recheck Cond`, apart from an `Index Cond`.
   */
  filter?: string;
  indexCond?: string;
  recheckCond?: string;
  joinCond?: string;
  joinFilter?: string;
  sortKey?: string[];
  /** An Incremental Sort's keys that its input already has in order. */
  presortedKey?: string[];
  groupKey?: string[];
  cteName?: string;
  /** The change a `ModifyTable` node makes: `Insert`, `Update`, `Delete` or `Merge`. */
  operation?: string;
  /** With ANALYZE: the rows of one loop, the loops, and the times of one loop in ms. */
  actualRows?: number;
  actualLoops?: number;
  actualStartupTime?: number;
  actualTotalTime?: number;
  /** With ANALYZE: the rows of one loop that the filter, the recheck and the join filter removed. */
  rowsRemovedByFilter?: number;
  rowsRemovedByIndexRecheck?: number;
  rowsRemovedByJoinFilter?: number;
  /**
   * How the node feeds its parent: `Outer`, `Inner`, `InitPlan`, `SubPlan`, `Member`. An InitPlan
   * or SubPlan has its `subplanName`: `CTE recent`, `SubPlan 1`, `InitPlan 2 (returns $1)`.
   */
  parentRelationship?: string;
  subplanName?: string;
  /** A Gather's workers: the planner's count and the count that started. */
  workersPlanned?: number;
  workersLaunched?: number;
  /** Each worker's part of the node, with ANALYZE. */
  workers?: PostgresqlWorker[];
  /** The node runs in parallel workers, each on its part of the input. */
  parallelAware?: boolean;
  /** An aggregate's part in a parallel plan: `Simple`, `Partial` or `Finalize`. */
  partialMode?: string;
  /** A sort's method (`quicksort`, `external merge`), the kB it used, and `Memory` or `Disk`. */
  sortMethod?: string;
  sortSpaceUsed?: number;
  sortSpaceType?: string;
  /** A hash table's buckets and batches, and the planner's counts before it grew. */
  hashBuckets?: number;
  originalHashBuckets?: number;
  hashBatches?: number;
  originalHashBatches?: number;
  /** The most memory in kB a hash or a Memoize used. */
  peakMemoryUsage?: number;
  /** An Index Only Scan's visits to the table for rows the visibility map did not cover. */
  heapFetches?: number;
  /** A bitmap heap scan's pages: exact ones, and lossy ones whose every row it rechecked. */
  exactHeapBlocks?: number;
  lossyHeapBlocks?: number;
  /** The index descents of an index scan (PostgreSQL 18). */
  indexSearches?: number;
  /** The columns the node gives (VERBOSE). */
  output?: string[];
  /** The planner took the node though a setting disabled its kind (PostgreSQL 18). */
  disabled?: boolean;
  buffers?: PostgresqlBuffers;
  /** The write-ahead log the node wrote, with the nodes under it (WAL). */
  wal?: PostgresqlWal;
}

/**
 * The write-ahead log a node wrote (WAL, PostgreSQL 13 and later): its records, its full page
 * images, its bytes, and the times the WAL buffers were full (PostgreSQL 18).
 */
export interface PostgresqlWal {
  records?: number;
  fullPageImages?: number;
  bytes?: number;
  buffersFull?: number;
}

/** The output's cost (SERIALIZE, PostgreSQL 17 and later): its time in ms and its size in kB. */
interface PostgresqlSerialization {
  timeMs?: number;
  outputKb?: number;
  /** `text` or `binary`. */
  format?: string;
  buffers?: PostgresqlBuffers;
}

/** The planner's memory in kB (MEMORY, PostgreSQL 17 and later). */
interface PostgresqlPlanningMemory {
  usedKb?: number;
  allocatedKb?: number;
}

/** A trigger's run of a data change (`Triggers`, with ANALYZE). */
interface PostgresqlTrigger {
  name: string;
  relation?: string;
  timeMs?: number;
  calls?: number;
}

/** What JIT compiled and the time it took, in ms (`JIT`). */
interface PostgresqlJit {
  functions?: number;
  generationMs?: number;
  inliningMs?: number;
  optimizationMs?: number;
  emissionMs?: number;
  totalMs?: number;
  /** The JIT options that were on: `Inlining`, `Optimization`, `Expressions`, `Deforming`. */
  options: string[];
}

/** The fields PostgreSQL writes beside "Plan": the root's only. */
export interface PostgresqlRootFields {
  /** With ANALYZE: the times in ms. */
  executionTime?: number;
  planningTime?: number;
  /** The buffers the planning used (BUFFERS, PostgreSQL 13 and later). */
  planningBuffers?: PostgresqlBuffers;
  jit?: PostgresqlJit;
  triggers?: PostgresqlTrigger[];
  /** The settings that differ from their default (SETTINGS). */
  settings?: Record<string, string>;
  /** The output's cost (SERIALIZE). */
  serialization?: PostgresqlSerialization;
  /** The planner's memory (MEMORY). */
  planningMemory?: PostgresqlPlanningMemory;
}

type Raw = Record<string, unknown>;

const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;
const number = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const flag = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;
const texts = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : undefined;
const object = (value: unknown): Raw | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : undefined;

/** An object with no key whose value is `undefined`. */
function defined<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

/** The sum of the counts given, or `undefined` when none is given. */
function sum(...values: Array<number | undefined>): number | undefined {
  const given = values.filter((value): value is number => value !== undefined);
  return given.length === 0 ? undefined : given.reduce((left, right) => left + right, 0);
}

/** The buffers and I/O times of a node, a worker or the planning, or `undefined` with none. */
export function buffersOf(raw: Raw): PostgresqlBuffers | undefined {
  const buffers = defined<PostgresqlBuffers>({
    sharedHit: number(raw['Shared Hit Blocks']),
    sharedRead: number(raw['Shared Read Blocks']),
    sharedDirtied: number(raw['Shared Dirtied Blocks']),
    sharedWritten: number(raw['Shared Written Blocks']),
    localHit: number(raw['Local Hit Blocks']),
    localRead: number(raw['Local Read Blocks']),
    localDirtied: number(raw['Local Dirtied Blocks']),
    localWritten: number(raw['Local Written Blocks']),
    tempRead: number(raw['Temp Read Blocks']),
    tempWritten: number(raw['Temp Written Blocks']),
    ioReadTime: sum(
      number(raw['I/O Read Time']),
      number(raw['Shared I/O Read Time']),
      number(raw['Local I/O Read Time'])
    ),
    ioWriteTime: sum(
      number(raw['I/O Write Time']),
      number(raw['Shared I/O Write Time']),
      number(raw['Local I/O Write Time'])
    ),
    tempIoReadTime: number(raw['Temp I/O Read Time']),
    tempIoWriteTime: number(raw['Temp I/O Write Time'])
  });
  return Object.keys(buffers).length === 0 ? undefined : buffers;
}

function workerOf(raw: unknown): PostgresqlWorker[] {
  const worker = object(raw);
  const workerNumber = number(worker?.['Worker Number']);
  if (worker === undefined || workerNumber === undefined) return [];
  return [
    defined<PostgresqlWorker>({
      number: workerNumber,
      actualStartupTime: number(worker['Actual Startup Time']),
      actualTotalTime: number(worker['Actual Total Time']),
      actualRows: number(worker['Actual Rows']),
      actualLoops: number(worker['Actual Loops']),
      sortMethod: text(worker['Sort Method']),
      sortSpaceUsed: number(worker['Sort Space Used']),
      sortSpaceType: text(worker['Sort Space Type']),
      buffers: buffersOf(worker)
    })
  ];
}

/** The WAL fields of a node, or `undefined` with none. */
function walOf(raw: Raw): PostgresqlWal | undefined {
  const wal = defined<PostgresqlWal>({
    records: number(raw['WAL Records']),
    fullPageImages: number(raw['WAL FPI']),
    bytes: number(raw['WAL Bytes']),
    buffersFull: number(raw['WAL Buffers Full'])
  });
  return Object.keys(wal).length === 0 ? undefined : wal;
}

/** The fields of one node of a plan, with no `Plans`. */
export function nodeFieldsOf(plan: Raw): PostgresqlNodeFields {
  const workers = Array.isArray(plan['Workers']) ? plan['Workers'].flatMap(workerOf) : [];
  return defined<PostgresqlNodeFields>({
    relation: text(plan['Relation Name']),
    schema: text(plan['Schema']),
    alias: text(plan['Alias']),
    index: text(plan['Index Name']),
    joinType: text(plan['Join Type']),
    strategy: text(plan['Strategy']),
    startupCost: number(plan['Startup Cost']),
    totalCost: number(plan['Total Cost']),
    rows: number(plan['Plan Rows']),
    width: number(plan['Plan Width']),
    filter: text(plan['Filter']),
    indexCond: text(plan['Index Cond']),
    recheckCond: text(plan['Recheck Cond']),
    joinCond: text(plan['Hash Cond']) ?? text(plan['Merge Cond']),
    joinFilter: text(plan['Join Filter']),
    sortKey: texts(plan['Sort Key']),
    presortedKey: texts(plan['Presorted Key']),
    groupKey: texts(plan['Group Key']),
    cteName: text(plan['CTE Name']),
    operation: text(plan['Operation']),
    actualRows: number(plan['Actual Rows']),
    actualLoops: number(plan['Actual Loops']),
    actualStartupTime: number(plan['Actual Startup Time']),
    actualTotalTime: number(plan['Actual Total Time']),
    rowsRemovedByFilter: number(plan['Rows Removed by Filter']),
    rowsRemovedByIndexRecheck: number(plan['Rows Removed by Index Recheck']),
    rowsRemovedByJoinFilter: number(plan['Rows Removed by Join Filter']),
    parentRelationship: text(plan['Parent Relationship']),
    subplanName: text(plan['Subplan Name']),
    workersPlanned: number(plan['Workers Planned']),
    workersLaunched: number(plan['Workers Launched']),
    workers: workers.length > 0 ? workers : undefined,
    parallelAware: flag(plan['Parallel Aware']),
    partialMode: text(plan['Partial Mode']),
    sortMethod: text(plan['Sort Method']),
    sortSpaceUsed: number(plan['Sort Space Used']),
    sortSpaceType: text(plan['Sort Space Type']),
    hashBuckets: number(plan['Hash Buckets']),
    originalHashBuckets: number(plan['Original Hash Buckets']),
    hashBatches: number(plan['Hash Batches']),
    originalHashBatches: number(plan['Original Hash Batches']),
    peakMemoryUsage: number(plan['Peak Memory Usage']),
    heapFetches: number(plan['Heap Fetches']),
    exactHeapBlocks: number(plan['Exact Heap Blocks']),
    lossyHeapBlocks: number(plan['Lossy Heap Blocks']),
    indexSearches: number(plan['Index Searches']),
    output: texts(plan['Output']),
    disabled: flag(plan['Disabled']),
    buffers: buffersOf(plan),
    wal: walOf(plan)
  });
}

/** A JIT time: a number, or PostgreSQL 17's object with its `Total`. */
const jitTime = (value: unknown): number | undefined =>
  number(value) ?? number(object(value)?.['Total']);

function jitOf(raw: unknown): PostgresqlJit | undefined {
  const jit = object(raw);
  if (jit === undefined) return undefined;
  const timing = object(jit['Timing']) ?? {};
  const options = Object.entries(object(jit['Options']) ?? {})
    .filter(([, on]) => on === true)
    .map(([name]) => name);
  return defined<PostgresqlJit>({
    functions: number(jit['Functions']),
    generationMs: jitTime(timing['Generation']),
    inliningMs: jitTime(timing['Inlining']),
    optimizationMs: jitTime(timing['Optimization']),
    emissionMs: jitTime(timing['Emission']),
    totalMs: jitTime(timing['Total']),
    options
  });
}

function triggerOf(raw: unknown): PostgresqlTrigger[] {
  const trigger = object(raw);
  const name = text(trigger?.['Trigger Name']);
  if (trigger === undefined || name === undefined) return [];
  return [
    defined<PostgresqlTrigger>({
      name,
      relation: text(trigger['Relation']),
      timeMs: number(trigger['Time']),
      calls: number(trigger['Calls'])
    })
  ];
}

/** The fields PostgreSQL writes beside "Plan". */
export function rootFieldsOf(top: Raw): PostgresqlRootFields {
  const triggers = Array.isArray(top['Triggers']) ? top['Triggers'].flatMap(triggerOf) : [];
  const settings = Object.fromEntries(
    Object.entries(object(top['Settings']) ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  );
  const planning = object(top['Planning']);
  const serialization = object(top['Serialization']);
  const memory = planning
    ? defined<PostgresqlPlanningMemory>({
        usedKb: number(planning['Memory Used']),
        allocatedKb: number(planning['Memory Allocated'])
      })
    : {};
  return defined<PostgresqlRootFields>({
    executionTime: number(top['Execution Time']),
    planningTime: number(top['Planning Time']),
    planningBuffers: planning ? buffersOf(planning) : undefined,
    jit: jitOf(top['JIT']),
    triggers: triggers.length > 0 ? triggers : undefined,
    settings: Object.keys(settings).length > 0 ? settings : undefined,
    serialization: serialization
      ? defined<PostgresqlSerialization>({
          timeMs: number(serialization['Time']),
          outputKb: number(serialization['Output Volume']),
          format: text(serialization['Format']),
          buffers: buffersOf(serialization)
        })
      : undefined,
    planningMemory: Object.keys(memory).length > 0 ? memory : undefined
  });
}
