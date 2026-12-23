/**
 * The findings of a ClickHouse plan, and of a run's profile from `system.query_log`.
 * Pure. `EXPLAIN PLAN indexes = 1` runs nothing, so the plan rules state the plan's selection of
 * granules and parts before the read, never a measured read. The profile rules state what one
 * finished run read and wrote. ClickHouse gives no time or cost per step, so a finding's weight is
 * 0 and the findings keep the plan's order.
 */
import {
  type ClickhouseIndexUse,
  type ClickhousePlanNode,
  granulesOf
} from '../clickhouse/clickhousePlan';
import type { ClickhouseQueryLogProfile } from '../clickhouse/clickhouseQueryLog';
import {
  countText,
  type PlanFinding,
  type PlanFindingAction,
  sortFindings,
  withActionLabels,
  withSuccess
} from './planFindings';
import { planModelNodes } from './planMath';
import type { PlanModel, PlanNode } from './planModel';

/**
 * A read of fewer granules than this reads its table in full at a low cost, so a key that skips
 * nothing there is no finding. The number is the read's size only: the text gives the counts.
 */
const KEY_RULE_MIN_GRANULES = 64;
/** A plan that selects under this share of the granules pruned most of them. */
const PRUNED_SHARE = 0.1;
/** A run that read this many times the rows it returned read mostly rows it did not need. */
const READ_RATIO = 1000;
/** A run that read fewer rows than this is cheap, whatever the ratio. */
const READ_MIN_ROWS = 1_000_000;

/** The table a MergeTree read names: its description, `db.table`. */
const tableOf = (node: ClickhousePlanNode) => node.description ?? 'the table';

/** A key column in a condition: the name with no word character or dot on either side. */
const names = (condition: string, key: string) =>
  new RegExp(`(?<![\\w.])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`).test(condition);

/**
 * The primary key entry of a read that selects every granule it was given while its condition is
 * not `true` and does not name the key's first column: the filter has a condition on the key, but
 * not on a prefix of it, so the key skips nothing. Undefined for any other read, and for a read
 * whose key columns the plan does not give.
 */
export function keyNotUsedOf(node: ClickhousePlanNode): ClickhouseIndexUse | undefined {
  if (node.nodeType !== 'ReadFromMergeTree') return undefined;
  const key = node.indexes.find((index) => index.type === 'PrimaryKey');
  const granules = granulesOf(node);
  const first = key?.keys?.[0];
  if (!key || !granules || first === undefined || granules.initial < KEY_RULE_MIN_GRANULES) {
    return undefined;
  }
  if (key.condition === undefined || key.condition === 'true') return undefined;
  if (key.initialGranules === undefined || key.selectedGranules !== key.initialGranules) {
    return undefined;
  }
  return names(key.condition, first) ? undefined : key;
}

function keyNotUsed(read: ClickhousePlanNode, node: PlanNode): PlanFinding | undefined {
  const key = keyNotUsedOf(read);
  if (!key) return undefined;
  const table = tableOf(read);
  const all = key.initialGranules ?? 0;
  const actions: PlanFindingAction[] = [
    { kind: 'ddl', label: 'A skip index on the filtered columns can skip granules' },
    { kind: 'ddl', label: 'A projection ordered by the filtered columns can serve this filter' }
  ];
  return {
    ruleId: 'ch.key-not-used',
    type: 'warning',
    nodeId: node.id,
    title: `The primary key of ${table} skips no granule`,
    text: `The primary key (${(key.keys ?? []).join(', ')}) of ${table} selects ${countText(all)} of ${countText(all)} granules (100%). The filter has a condition on the key, but not on a prefix of it.`,
    weight: 0,
    actions
  };
}

/** The share of the plan's time from which an idle skip index is a warning. */
const HEAVY_READ_SHARE = 0.5;

function idleSkipIndexes(read: ClickhousePlanNode, node: PlanNode): PlanFinding[] {
  return read.indexes.flatMap((index): PlanFinding[] => {
    const { initialGranules: initial, selectedGranules: selected } = index;
    if (index.type !== 'Skip' || !initial || selected !== initial) return [];
    const kind = index.description ? ` (${index.description})` : '';
    // A skip index the plan gives no name is "A skip index on its keys".
    const on = index.keys?.length ? ` on ${index.keys.join(', ')}` : '';
    const named = index.name !== undefined && index.name !== '';
    const title = named
      ? `The skip index ${index.name} skipped no granule`
      : `A skip index${on} skipped no granule`;
    const text = named
      ? `The skip index ${index.name}${kind} on ${tableOf(read)} selected all ${countText(initial)} granules it checked.`
      : `A skip index${on}${kind} of ${tableOf(read)} selected all ${countText(initial)} granules it checked.`;
    // A skip index that skipped nothing on the read that holds most of the time is a problem to
    // look at; on a cheap read it stays a note.
    const heavy = (node.metrics.share ?? 0) >= HEAVY_READ_SHARE;
    return [
      {
        ruleId: 'ch.skip-index-idle',
        type: heavy ? 'warning' : 'info',
        nodeId: node.id,
        title,
        text,
        weight: 0,
        actions: []
      }
    ];
  });
}

const PARTITION_TYPES = new Set(['MinMax', 'Partition']);

function partitionAll(read: ClickhousePlanNode, node: PlanNode): PlanFinding | undefined {
  // The partition entries run one after the other: the first one's parts, the last one's selection.
  const entries = read.indexes.filter((index) => PARTITION_TYPES.has(index.type));
  const total = entries.find((index) => index.initialParts !== undefined)?.initialParts;
  const selected = entries.findLast((index) => index.selectedParts !== undefined)?.selectedParts;
  if (total === undefined || selected !== total) return undefined;
  if (!entries.some((index) => index.condition !== undefined && index.condition !== 'true')) {
    return undefined;
  }
  return {
    ruleId: 'ch.partition-all',
    type: 'info',
    nodeId: node.id,
    title: `The partition key of ${tableOf(read)} selects every part`,
    text: `The partition key selects ${countText(selected)} of ${countText(total)} parts of ${tableOf(read)} for this filter.`,
    weight: 0,
    actions: []
  };
}

/**
 * The share of the granules the plan left out, with one decimal: `99.8%`. A plan that selects any
 * granule never says 100%.
 */
export function prunedShareText(selected: number, total: number): string {
  const share = Math.round((1 - selected / total) * 1000) / 10;
  const shown = selected > 0 ? Math.min(share, 99.9) : share;
  return `${shown.toFixed(1)}%`;
}

function pruned(reads: readonly ClickhousePlanNode[]): PlanFinding | undefined {
  const counts = reads.flatMap((read) => granulesOf(read) ?? []);
  const total = counts.reduce((sum, count) => sum + count.initial, 0);
  const selected = counts.reduce((sum, count) => sum + count.selected, 0);
  if (total === 0 || selected >= PRUNED_SHARE * total) return undefined;
  return {
    ruleId: 'ch.pruned',
    type: 'success',
    title: `The plan selects ${countText(selected)} of ${countText(total)} granules`,
    text: `That is ${prunedShareText(selected, total)} pruned. The share comes from the plan's selection before the read.`,
    weight: 0,
    actions: []
  };
}

/** Every read of the plan with its model node. The model stops at its deepest node. */
function readsOf(plan: ClickhousePlanNode, root: PlanNode): Array<[ClickhousePlanNode, PlanNode]> {
  const out: Array<[ClickhousePlanNode, PlanNode]> = [];
  const stack: Array<[ClickhousePlanNode, PlanNode]> = [[plan, root]];
  while (stack.length > 0) {
    const [step, node] = stack.pop() as [ClickhousePlanNode, PlanNode];
    if (step.nodeType === 'ReadFromMergeTree') out.push([step, node]);
    for (let i = step.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child) stack.push([step.children[i] as ClickhousePlanNode, child]);
    }
  }
  return out;
}

/** The findings of a ClickHouse plan and its model, in the plan's order. */
export function clickhouseFindings(plan: ClickhousePlanNode, model: PlanModel): PlanFinding[] {
  const reads = readsOf(plan, model.root);
  const out: PlanFinding[] = [];
  for (const [read, node] of reads) {
    const key = keyNotUsed(read, node);
    if (key) out.push(key);
    out.push(...idleSkipIndexes(read, node));
    const partitions = partitionAll(read, node);
    if (partitions) out.push(partitions);
  }
  const success = pruned(reads.map(([read]) => read));
  const order = planModelNodes(model.root).map((node) => node.id);
  return withActionLabels(sortFindings(withSuccess(out, success), order));
}

/** A byte count as a finding writes it: `1.5 MB`. */
function bytesText(bytes: number): string {
  const units = ['bytes', 'kB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${countText(value)} bytes` : `${value.toFixed(1)} ${units[unit]}`;
}

/** The spill events of a run: each kind of work that wrote to disk, and its setting. */
const SPILLS = [
  {
    what: 'sort',
    parts: 'ExternalSortWritePart',
    bytes: 'ExternalSortUncompressedBytes',
    setting: 'max_bytes_before_external_sort'
  },
  {
    what: 'aggregation',
    parts: 'ExternalAggregationWritePart',
    bytes: 'ExternalAggregationUncompressedBytes',
    setting: 'max_bytes_before_external_group_by'
  },
  {
    what: 'join',
    parts: 'ExternalJoinWritePart',
    bytes: 'ExternalJoinUncompressedBytes',
    setting: undefined
  }
] as const;

/**
 * The findings of one finished run, from its row of `system.query_log`: what it read against what
 * it returned, the work that wrote to disk, and the notes a reader of the numbers must know.
 */
export function clickhouseProfileFindings(profile: ClickhouseQueryLogProfile): PlanFinding[] {
  const out: PlanFinding[] = [];
  const { readRows, resultRows } = profile;
  if (readRows > READ_MIN_ROWS && readRows > READ_RATIO * resultRows) {
    out.push({
      ruleId: 'ch.read-ratio',
      type: 'warning',
      title: `The run read ${countText(readRows)} rows to return ${countText(resultRows)}`,
      text: `The read was ${bytesText(profile.readBytes)}.`,
      weight: 0,
      actions: [
        {
          kind: 'ddl',
          label:
            'A filter on a prefix of the primary key, a skip index or a projection can cut the rows the run reads'
        }
      ]
    });
  }
  for (const spill of SPILLS) {
    const parts = profile.events[spill.parts] ?? 0;
    if (parts <= 0) continue;
    const bytes = profile.events[spill.bytes] ?? 0;
    const size = bytes > 0 ? ` (${bytesText(bytes)} uncompressed)` : '';
    out.push({
      ruleId: 'ch.spill',
      type: 'warning',
      title: `The ${spill.what} wrote to disk`,
      text: `The run's ${spill.what} wrote ${countText(parts)} ${parts === 1 ? 'part' : 'parts'} to disk${size}.`,
      weight: 0,
      actions: spill.setting
        ? [{ kind: 'setting', label: `${spill.setting} is the setting that bounds this memory` }]
        : []
    });
  }
  if (profile.notes.length > 0) {
    out.push({
      ruleId: 'ch.distributed',
      type: 'info',
      title: profile.distributed
        ? 'The run read other servers'
        : 'The run is part of a distributed query',
      text: profile.notes.join(' '),
      weight: 0,
      actions: []
    });
  }
  return out;
}
