/**
 * ClickHouse's Explain of a read: `EXPLAIN PLAN indexes = 1, projections = 1, sorting = 1, json =
 * 1` before the statement, answered as one String cell of JSON. The reader builds a node tree, root
 * first: each step, its description, and on a MergeTree read the parts and granules each index
 * selected of the total; `EXPLAIN ESTIMATE` gives the rows and marks to read. It also keeps step
 * IDs, skip index descriptions, the key's search and analyzed projections, and with `actions = 1`
 * (not requested) the read order, prewhere and sort; `sorting = 1` adds nothing on 26.3 and 26.8. A
 * server that refuses an option gets the old prefix (`legacyExplainText`).
 */
import type { SqlExplainRequest } from '../sql/sqlExplain';
import type { SqlResult } from '../sql/sqlResult';
import { CLICKHOUSE_EXPLAIN_PREFIX } from './clickhouseExplain';

// The prefix lives with the kinds, so the client loads this reader only with the first plan
// (`clickhouseExplain.ts`). The server and the tests read it here too.
export { CLICKHOUSE_EXPLAIN_PREFIX } from './clickhouseExplain';

/**
 * The prefix before `projections` and `sorting`, padded with spaces to the length of
 * `CLICKHOUSE_EXPLAIN_PREFIX`, so an error's position holds in either text.
 */
export const CLICKHOUSE_LEGACY_EXPLAIN_PREFIX = 'EXPLAIN PLAN indexes = 1, json = 1 '.padEnd(
  CLICKHOUSE_EXPLAIN_PREFIX.length
);

/** The server's code of an unknown setting, also of an unknown EXPLAIN option. */
const UNKNOWN_SETTING = 115;

/**
 * The text of an Explain with the legacy prefix, when the server refused an option of the prefix
 * as unknown (code 115 that names `projections` or `sorting`); null for another error or text.
 */
export function legacyExplainText(
  error: { code?: unknown; message?: unknown },
  text: string
): string | null {
  if (error.code !== UNKNOWN_SETTING || !text.startsWith(CLICKHOUSE_EXPLAIN_PREFIX)) return null;
  if (typeof error.message !== 'string' || !/\b(projections|sorting)\b/.test(error.message)) {
    return null;
  }
  return `${CLICKHOUSE_LEGACY_EXPLAIN_PREFIX}${text.slice(CLICKHOUSE_EXPLAIN_PREFIX.length)}`;
}

/** One index's use on a MergeTree read. */
export interface ClickhouseIndexUse {
  /**
   * `MinMax`, `Partition`, `Statistics` (26.8), `PrimaryKey` or `Skip`; 26.8's `Min-Max` reads as
   * `MinMax`.
   */
  type: string;
  /** A skip index's name. */
  name?: string;
  /** A skip index's type and granularity, such as `bloom_filter GRANULARITY 1`. */
  description?: string;
  keys?: string[];
  condition?: string;
  /** How the key found its ranges, such as `binary search`. */
  searchAlgorithm?: string;
  initialParts?: number;
  selectedParts?: number;
  initialGranules?: number;
  selectedGranules?: number;
}

/** A projection a MergeTree read analyzed to rule out parts (`projections = 1`). */
export interface ClickhouseProjectionUse {
  name: string;
  description?: string;
  condition?: string;
  searchAlgorithm?: string;
  selectedParts?: number;
  selectedMarks?: number;
  selectedRanges?: number;
  selectedRows?: number;
  /** The parts the projection ruled out. */
  filteredParts?: number;
}

/** One column of a sort description. */
export interface ClickhouseSortColumn {
  column: string;
  ascending: boolean;
  withFill?: true;
}

/** One stage of a step's run time, such as `partial aggregation` (`EXPLAIN ANALYZE`). */
interface ClickhouseStepStage {
  /** Absent for a step with one stage. */
  name?: string;
  timeMs: number;
  /** The share of the query's time, in percent. */
  share: number;
  /** The mean number of threads that worked on the stage. */
  parallelism: number;
  /** The threads the stage had. */
  threads: number;
}

/**
 * What `EXPLAIN ANALYZE` measured for one step. The server rounds its numbers to three digits
 * (`1.99 thousand`), so a count is near the true one, not exact.
 */
export interface ClickhouseStepRuntime {
  rowsIn?: number;
  rowsOut?: number;
  bytesIn?: number;
  bytesOut?: number;
  /** The sum of the stages' times. */
  timeMs?: number;
  /** The sum of the stages' shares of the query's time, in percent. */
  timeShare?: number;
  stages: ClickhouseStepStage[];
}

/** The query summary at the top of an `EXPLAIN ANALYZE` answer. */
export interface ClickhouseAnalyzeSummary {
  timeMs?: number;
  planningMs?: number;
  executionMs?: number;
  readRows?: number;
  readBytes?: number;
  peakMemoryBytes?: number;
}

export interface ClickhousePlanNode {
  nodeType: string;
  /** The server's ID of the step, such as `ReadFromMergeTree_0`. */
  nodeId?: string;
  description?: string;
  indexes: ClickhouseIndexUse[];
  /** The projections a read analyzed for its parts; absent when there are none. */
  projections?: ClickhouseProjectionUse[];
  /** How a read reads its parts: `Default`, `InOrder` or `InReverseOrder` (`actions = 1`). */
  readType?: string;
  /** The parts and granules a read reads after every index (`actions = 1`). */
  parts?: number;
  granules?: number;
  /** A read's prewhere filter (`actions = 1`). */
  prewhere?: string;
  /**
   * The sort of a step (`actions = 1`): a full sort's description, or the prefix that the input
   * already has (a read in order) and the sort of the result.
   */
  sort?: {
    description?: ClickhouseSortColumn[];
    prefix?: ClickhouseSortColumn[];
    result?: ClickhouseSortColumn[];
  };
  /** What `EXPLAIN ANALYZE` measured; absent in a plan. */
  runtime?: ClickhouseStepRuntime;
  children: ClickhousePlanNode[];
  /** The root's estimate from `EXPLAIN ESTIMATE`, when the run read one. */
  estimate?: { parts: number; rows: number; marks: number };
  /** The root of an `EXPLAIN ANALYZE` only: the query summary. */
  analyze?: ClickhouseAnalyzeSummary;
  /** The root only: the Explain request the result names; absent on an older result. */
  request?: SqlExplainRequest;
}

const numberOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Sets each defined value on `target`, so an absent field stays absent. */
function putDefined<T extends object>(target: T, values: { [K in keyof T]?: T[K] | undefined }) {
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  }
}

function indexOf(raw: Record<string, unknown>): ClickhouseIndexUse {
  const type = textOf(raw['Type']) ?? 'Index';
  const keys = Array.isArray(raw['Keys']) ? raw['Keys'].filter((k) => typeof k === 'string') : [];
  const use: ClickhouseIndexUse = { type: type === 'Min-Max' ? 'MinMax' : type };
  putDefined(use, {
    name: textOf(raw['Name']),
    description: textOf(raw['Description']),
    keys: keys.length > 0 ? (keys as string[]) : undefined,
    condition: textOf(raw['Condition']),
    searchAlgorithm: textOf(raw['Search Algorithm']),
    initialParts: numberOf(raw['Initial Parts']),
    selectedParts: numberOf(raw['Selected Parts']),
    initialGranules: numberOf(raw['Initial Granules']),
    selectedGranules: numberOf(raw['Selected Granules'])
  });
  return use;
}

function projectionOf(raw: Record<string, unknown>): ClickhouseProjectionUse {
  const use: ClickhouseProjectionUse = { name: textOf(raw['Name']) ?? '' };
  putDefined(use, {
    description: textOf(raw['Description']),
    condition: textOf(raw['Condition']),
    searchAlgorithm: textOf(raw['Search Algorithm']),
    selectedParts: numberOf(raw['Selected Parts']),
    selectedMarks: numberOf(raw['Selected Marks']),
    selectedRanges: numberOf(raw['Selected Ranges']),
    selectedRows: numberOf(raw['Selected Rows']),
    filteredParts: numberOf(raw['Filtered Parts'])
  });
  return use;
}

/** The columns of a sort description; undefined for a value that is not a list. */
function sortColumnsOf(value: unknown): ClickhouseSortColumn[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const columns: ClickhouseSortColumn[] = [];
  for (const item of value) {
    const record = recordOf(item);
    const column = textOf(record?.['Column']);
    if (!record || column === undefined) continue;
    const entry: ClickhouseSortColumn = { column, ascending: record['Ascending'] !== false };
    if (record['With Fill'] === true) entry.withFill = true;
    columns.push(entry);
  }
  return columns;
}

/** The fields of a step past its type, description, indexes and children. */
function putExtras(record: Record<string, unknown>, node: ClickhousePlanNode): void {
  const projections = Array.isArray(record['Projections'])
    ? record['Projections'].flatMap((raw) => {
        const projection = recordOf(raw);
        return projection ? [projectionOf(projection)] : [];
      })
    : [];
  const prewhere = recordOf(recordOf(record['Prewhere info'])?.['Prewhere filter']);
  const sort: NonNullable<ClickhousePlanNode['sort']> = {};
  putDefined(sort, {
    description: sortColumnsOf(record['Sort Description']),
    prefix: sortColumnsOf(record['Prefix Sort Description']),
    result: sortColumnsOf(record['Result Sort Description'])
  });
  putDefined(node, {
    nodeId: textOf(record['Node Id']),
    projections: projections.length > 0 ? projections : undefined,
    readType: textOf(record['Read Type']),
    parts: numberOf(record['Parts']),
    granules: numberOf(record['Granules']),
    prewhere: textOf(prewhere?.['Prewhere filter column']),
    sort: Object.keys(sort).length > 0 ? sort : undefined
  });
}

/** A node of the server's JSON; null for a value that is not one. Deep plans walk a stack. */
function nodeOf(raw: unknown): ClickhousePlanNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const root: ClickhousePlanNode = { nodeType: '', indexes: [], children: [] };
  const stack: Array<[Record<string, unknown>, ClickhousePlanNode]> = [
    [raw as Record<string, unknown>, root]
  ];
  while (stack.length > 0) {
    const [record, node] = stack.pop()!;
    node.nodeType = textOf(record['Node Type']) ?? 'Step';
    const description = textOf(record['Description']);
    if (description !== undefined) node.description = description;
    putExtras(record, node);
    if (Array.isArray(record['Indexes'])) {
      node.indexes = record['Indexes']
        .filter((index) => index && typeof index === 'object')
        .map((index) => indexOf(index as Record<string, unknown>));
    }
    for (const child of Array.isArray(record['Plans']) ? record['Plans'] : []) {
      if (!child || typeof child !== 'object') continue;
      const next: ClickhousePlanNode = { nodeType: '', indexes: [], children: [] };
      node.children.push(next);
      stack.push([child as Record<string, unknown>, next]);
    }
  }
  return root;
}

/** The plan in the text of `EXPLAIN PLAN ... json = 1`: `[{"Plan": {...}}]`; null for another. */
export function parseClickhousePlan(text: string): ClickhousePlanNode | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const first = Array.isArray(value) ? value[0] : value;
  if (!first || typeof first !== 'object') return null;
  return nodeOf((first as Record<string, unknown>)['Plan']);
}

/** The plan of an Explain result: its one cell, with the run's estimate; null for any other result. */
export function readClickhousePlan(result: SqlResult | null): ClickhousePlanNode | null {
  if (result?.providerId !== 'clickhouse' || result.payload?.kind !== 'tabular') return null;
  const { columns, rows } = result.payload;
  if (columns.length !== 1 || columns[0]!.name !== 'explain' || rows.length !== 1) return null;
  const cell = rows[0]![0];
  if (typeof cell !== 'string') return null;
  const plan = parseClickhousePlan(cell);
  if (!plan) return null;
  const estimate = result.estimate;
  if (estimate) {
    plan.estimate = {
      parts: Number(estimate.parts),
      rows: Number(estimate.rows),
      marks: Number(estimate.marks)
    };
  }
  return plan;
}

/** Every node of a plan, the root first. */
export function clickhousePlanNodes(plan: ClickhousePlanNode): ClickhousePlanNode[] {
  const out: ClickhousePlanNode[] = [];
  const stack = [plan];
  while (stack.length > 0) {
    const node = stack.pop()!;
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return out;
}

/**
 * The granules a read selected of its total: the first index's total and the last index's
 * selected. Each index starts from what the one before it left (`Skip` reads `1 of 1` after the
 * key chose `1 of 98`).
 */
export function granulesOf(node: ClickhousePlanNode): { selected: number; initial: number } | null {
  const initial = node.indexes.find(
    (index) => index.initialGranules !== undefined
  )?.initialGranules;
  const selected = node.indexes.findLast(
    (index) => index.selectedGranules !== undefined
  )?.selectedGranules;
  return initial === undefined || selected === undefined ? null : { selected, initial };
}
