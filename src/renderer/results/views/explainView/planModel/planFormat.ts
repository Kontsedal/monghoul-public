/** The plan view's words and number formats, pure, so the view and its text copies agree. */
import { formatBytes } from '@renderer/utils/formatters';
import {
  countText,
  type PlanFinding,
  type PlanFindingAction
} from '@shared/providers/plan/planFindings';
import { planModelNodes } from '@shared/providers/plan/planMath';
import {
  MONGODB_PIPELINE,
  type PlanCondition,
  type PlanMisestimate,
  type PlanModel,
  type PlanNode,
  type PlanSummary
} from '@shared/providers/plan/planModel';

/** A count in the en-US grouping, `1,032`, and `about 9.0e15` above 2^53: the findings' words. */
export { countText };

/** A time in ms, its digits by its size: `0.21`, `4.61`, `38.2`, `1,204`. */
export function msText(ms: number): string {
  if (ms >= 100) return countText(ms);
  if (ms >= 10) return ms.toFixed(1);
  return ms.toFixed(2);
}

/** `~2.39` for approximate, `<0.01` below the unit, and `<1` for whole-ms zeros. */
export function approxMsText(ms: number, approximate: boolean, wholeMs = false): string {
  if (approximate && ms === 0) return wholeMs ? '<1' : '<0.01';
  if (ms > 0 && ms < 0.005) return '<0.01';
  return `${approximate ? '~' : ''}${msText(ms)}`;
}

/** A share of 0 to 1 as a whole percent; a share above 0 and under 1% reads `<1%`. */
export function shareText(share: number): string {
  if (share > 0 && share < 0.005) return '<1%';
  return `${Math.round(share * 100)}%`;
}

/** The smallest factor the Est. cell names: under it the estimate reads as right. */
export const MISESTIMATE_SHOWN = 2;

/** A misestimate as plain words, `×48 under`; `undefined` when the estimate is near right. */
export function factorText(misestimate: PlanMisestimate | undefined): string | undefined {
  if (!misestimate || misestimate.direction === 'exact') return undefined;
  if (misestimate.factor < MISESTIMATE_SHOWN) return undefined;
  const factor =
    misestimate.factor >= 10 ? countText(misestimate.factor) : misestimate.factor.toFixed(1);
  return `×${factor} ${misestimate.direction}`;
}

/** `×12 over`, but never against zero rows, and "stopped early" under a Limit. */
export function misestimateAsideOf(
  estimated: number | undefined,
  actual: number | undefined,
  misestimate: PlanMisestimate | undefined,
  stopped = false
): string | undefined {
  const factor = factorText(misestimate);
  if (factor === undefined) return undefined;
  if (stopped) return 'stopped early';
  // Beside the estimate's count: "12 expected, 0 came".
  if (actual === 0 || estimated === 0) return `expected, ${countText(actual ?? 0)} came`;
  return factor;
}

/** How many documents a stage examined for one it returned: `×7.0`, `×1,500`. */
export const ratioText = (ratio: number): string =>
  `×${ratio >= 10 ? countText(ratio) : ratio.toFixed(1)}`;

/** A factor or a ratio as a number of words: `7.0`, `1,500`. */
const timesText = (n: number): string => (n >= 10 ? countText(n) : n.toFixed(1));

/** "46,050 documents examined for each one returned". */
export function examinedSentence(read: number, returned: number): string {
  if (returned === 0) return `${countText(read)} documents examined and none returned`;
  return `${timesText(read / returned)} documents examined for each one returned`;
}

/** The examined count with its ratio in words, for the step panel: "1,842,006, 46,050 for each one returned". */
export function examinedPanelText(read: number, returned: number | undefined): string {
  if (returned === undefined || read <= returned) return countText(read);
  if (returned === 0) return `${countText(read)}, none returned`;
  return `${countText(read)}, ${timesText(read / returned)} for each one returned`;
}

/** The planner's misestimate in words; zero on either side states both numbers. */
export function misestimateSentence(
  estimated: number,
  actual: number,
  misestimate: PlanMisestimate | undefined
): string | undefined {
  if (factorText(misestimate) === undefined || !misestimate) return undefined;
  if (estimated === 0) return `The planner expected no rows, and ${countText(actual)} came`;
  if (actual === 0) return `The planner expected ${countText(estimated)} rows, and none came`;
  const more = misestimate.direction === 'over' ? 'more' : 'fewer';
  return `The planner expected ${timesText(misestimate.factor)} times ${more} rows than came`;
}

/** The misestimate for the step panel: "12 times more than came", or the two numbers at an edge. */
export function misestimatePanelText(
  estimated: number,
  actual: number | undefined,
  misestimate: PlanMisestimate | undefined
): string | undefined {
  if (factorText(misestimate) === undefined || !misestimate || actual === undefined) {
    return undefined;
  }
  if (actual === 0) return `0 rows, ${countText(estimated)} expected`;
  if (estimated === 0) return `${countText(actual)} came`;
  const more = misestimate.direction === 'over' ? 'more' : 'fewer';
  return `${timesText(misestimate.factor)} times ${more} than came`;
}

/** A join type in words: `Inner` reads `inner join`. */
export const joinWords = (joinType: string | undefined): string | undefined =>
  joinType ? `${joinType.toLowerCase()} join` : undefined;

/** A node's name in one line: `Seq Scan on sales.orders o using orders_pkey`. */
export function nodeTitle(node: PlanNode): string {
  const parts = [node.kind];
  if (node.relation) {
    parts.push(`on ${node.relation}`);
    if (node.alias && node.alias !== node.relation) parts.push(node.alias);
  }
  // SQLite's words of how a read finds its rows hold the index.
  if (node.access) parts.push(node.access);
  else if (node.index) parts.push(`using ${node.index}`);
  return parts.join(' ');
}

/** A count of selected of total: `3 / 1,256`. */
export const ofText = (part: { selected: number; total: number }): string =>
  `${countText(part.selected)} / ${countText(part.total)}`;

/** The mode in the server's words when they add a fact. */
export function modeWords(summary: PlanSummary): string {
  if (summary.engine === 'clickhouse') return summary.mode === 'analyze' ? 'ANALYZE' : '';
  if (summary.engine === 'sqlite') return '';
  if (summary.options.length > 0) return summary.options.join(' · ');
  return summary.mode === 'estimate' ? 'Estimate' : 'Analyze';
}

/** PostgreSQL's TIMING OFF: the run counted rows and timed no step. */
export const timedNoStep = (summary: PlanSummary): boolean =>
  summary.mode === 'analyze' && summary.options.includes('TIMING OFF');

/** The header's note of a run that timed no step, or `undefined`. */
export const timingNote = (summary: PlanSummary): string | undefined =>
  timedNoStep(summary)
    ? 'Row counts only: the server timed no step, so the table shows rows and loops.'
    : undefined;

/** What ran to give a MongoDB plan's numbers, by its verbosity. */
function mongodbRunNote(summary: PlanSummary): string {
  // The planner can run each candidate for a short trial, so the words do not say nothing ran.
  if (summary.mode !== 'analyze') return 'Execution statistics were not requested.';
  return summary.options.includes('allPlansExecution')
    ? 'The query ran with each candidate plan to measure them.'
    : 'The query ran to measure it.';
}

/** What ran to give the plan's numbers, in one sentence. */
export function runNote(summary: PlanSummary): string {
  if (summary.engine === 'mongodb') return mongodbRunNote(summary);
  if (summary.mode === 'analyze') {
    // Only a PostgreSQL read the app's Explain sent runs in a read-only transaction.
    return summary.requested && summary.engine === 'postgresql'
      ? 'The query ran in a read-only transaction to measure it.'
      : 'The query ran to measure it.';
  }
  if (summary.mode === 'profile') return "The numbers are a real run's, from the server's log.";
  if (summary.engine === 'clickhouse') return "Nothing ran. The counts are the plan's selection.";
  if (summary.engine === 'sqlite') return 'Nothing ran.';
  return "Nothing ran. The numbers are the planner's estimates.";
}

/** A PostgreSQL option's words in the header sentence; TIMING OFF has the timing note. */
const OPTION_WORDS: Record<string, string> = {
  BUFFERS: 'buffers',
  VERBOSE: 'verbose output',
  SETTINGS: 'settings',
  WAL: 'WAL',
  SERIALIZE: 'serialization',
  MEMORY: 'planner memory'
};

const VERBOSITY_WORDS: Record<string, string> = {
  queryPlanner: 'Query planner',
  executionStats: 'Execution stats',
  allPlansExecution: 'All plans execution'
};

/** Words as a list: `a`, `a and b`, `a, b and c`. */
function listWords(words: readonly string[]): string {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The mode of a plan as the first words of the header sentence, or '' when it adds no fact. */
function modeLead(summary: PlanSummary): string {
  if (summary.engine === 'sqlite') return '';
  if (summary.engine === 'clickhouse') return summary.mode === 'analyze' ? 'Analyze' : '';
  if (summary.engine === 'mongodb') {
    const [verbosity] = summary.options;
    return verbosity === undefined ? '' : (VERBOSITY_WORDS[verbosity] ?? verbosity);
  }
  const lead = summary.mode === 'estimate' ? 'Estimate' : 'Analyze';
  const words = summary.options.flatMap((option) => {
    const word = OPTION_WORDS[option];
    return word === undefined ? [] : [word];
  });
  return words.length > 0 ? `${lead} with ${listWords(words)}` : lead;
}

/** A short mode beside "Plan"; `modeSentence` is its title. */
export function modeShort(summary: PlanSummary): string {
  const rowsOnly = timedNoStep(summary) ? ', rows only' : '';
  if (summary.mode === 'profile') return "From the server's log";
  // MongoDB's queryPlanner may trial-run candidates, so it does not say nothing ran.
  if (summary.engine === 'mongodb' && summary.mode === 'estimate') {
    return 'Execution statistics were not requested';
  }
  if (summary.mode === 'estimate') return 'Planned only, nothing ran';
  if (summary.engine === 'sqlite') return 'Planned only, nothing ran';
  if (summary.engine === 'mongodb') {
    return summary.options.includes('allPlansExecution')
      ? 'Ran each candidate plan'
      : 'Ran with execution stats';
  }
  if (summary.engine === 'clickhouse') return 'Ran to measure it';
  const lead = modeLead(summary);
  const readOnly = summary.requested ? ', in a read-only transaction' : '';
  return `${lead}${readOnly}${rowsOnly}`;
}

/** The header sentence: mode, what ran, then the timing note. */
export function modeSentence(summary: PlanSummary): string {
  const lead = modeLead(summary);
  const timing = timingNote(summary);
  return [lead ? `${lead}.` : '', runNote(summary), timing ?? ''].filter(Boolean).join(' ');
}

/** The words that carry no fact of their own when a body sentence is set beside the title. */
const LINK_WORDS = new Set(
  'a an the of and or it its in into to by for so with is was are that this these them they from on at as be has have its'.split(
    ' '
  )
);

/** The words of a text that carry a fact: lower case, with no punctuation at their ends. */
function factWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[("']+|[)"'.,:;]+$/g, ''))
    .filter((word) => word.length > 0 && !LINK_WORDS.has(word));
}

/** A finding's sentences minus those that repeat its title. */
export function findingBody(finding: Pick<PlanFinding, 'title' | 'text'>): string {
  const title = new Set(factWords(finding.title));
  const sentences = finding.text.split(/(?<=\.)\s+(?=[A-Z$])/);
  return sentences
    .filter((sentence) => factWords(sentence).some((word) => !title.has(word)))
    .join(' ');
}

/** The characters of about four lines of the step panel's mono text. */
const LONG_CONDITION_CHARS = 280;
const LONG_CONDITION_LINES = 4;

/** Over about four lines as drawn, so the panel folds it. */
export const isLongCondition = (condition: PlanCondition, shown = condition.text): boolean =>
  shown.length > LONG_CONDITION_CHARS || shown.split('\n').length > LONG_CONDITION_LINES;

/** A sharded aggregate's merge part, which the captured 7.0 and 8.0 explains leave unnumbered. */
export function mergeSentence(model: PlanModel): string | undefined {
  const { root, summary } = model;
  if (summary.mode === 'estimate' || root.kind !== MONGODB_PIPELINE) return undefined;
  if (root.children[0]?.kind !== '$mergeCursors') return undefined;
  return 'The numbers cover the shard pipelines. Explain did not run the merge part.';
}

/** The shard that ran a whole aggregate alone, when the plan is one. */
function onlyShardOf(model: PlanModel): string | undefined {
  const { root } = model;
  if (root.kind !== MONGODB_PIPELINE || root.children.length !== 1) return undefined;
  const kind = root.children[0]?.kind ?? '';
  return kind.startsWith('Shard ') ? kind.slice('Shard '.length) : undefined;
}

/** The rules whose index statement is built from the filter's columns. */
const FILTER_INDEX_RULES = new Set(['pg.filtered-scan', 'pg.index-then-filter']);

/** The app built this index from the plan; it is not the engine's advice. */
export function candidateNote(ruleId: string, action: PlanFindingAction): string | undefined {
  if (action.kind !== 'ddl' || !action.sql) return undefined;
  return FILTER_INDEX_RULES.has(ruleId)
    ? "A candidate from the filter's columns. Check it on your data."
    : 'A candidate. Check it on your data.';
}

/** A stable key, so a colour does not hang on a label. */
export type ReadoutKey = 'docsExamined' | 'rowsRead';

/** One number of the readout. */
export interface PlanReadoutItem {
  /** Set on the numbers a rule can be about (`READOUT_RULES` in `planColor.ts`). */
  key?: ReadoutKey;
  label: string;
  value: string;
  tooltip: string;
  /** The value as a number that is better lower (a time, a count read), for a compare's colour. */
  amount?: number;
  /** The unit of `amount`: a time's change must also pass a floor in ms. */
  unit?: 'ms' | 'count';
  /** A compare's older value and the shown one, apart; `value` holds both with an arrow. */
  previous?: string;
  current?: string;
  previousAmount?: number;
  /** A compare's change in words: `4.5× faster`, `about the same`. */
  changeWords?: string;
}

/** Top-level rows, skipping SQLite's `QUERY PLAN` and MongoDB's `Pipeline` roots. */
export function tableRootsOf(model: PlanModel): PlanNode[] {
  const { root } = model;
  const { engine } = model.summary;
  // MongoDB's aggregate draws its stages at the top, as SQLite's steps.
  const synthetic =
    (engine === 'sqlite' && root.kind === 'QUERY PLAN') ||
    (engine === 'mongodb' && root.kind === MONGODB_PIPELINE);
  return synthetic ? root.children : [root];
}

/** Every node of the table: the nodes under each table root. */
export const tableNodesOf = (model: PlanModel): PlanNode[] =>
  tableRootsOf(model).flatMap(planModelNodes);

/** The sum of selected of total over the nodes that have the count. */
function sumOf(
  nodes: readonly PlanNode[],
  pick: (node: PlanNode) => { selected: number; total: number } | undefined
): { selected: number; total: number } | undefined {
  let found = false;
  const sum = { selected: 0, total: 0 };
  for (const node of nodes) {
    const part = pick(node);
    if (!part) continue;
    found = true;
    sum.selected += part.selected;
    sum.total += part.total;
  }
  return found ? sum : undefined;
}

/** The buffers of the whole plan as words: `9 read · 412 hit`. */
function buffersText(root: PlanNode): string | undefined {
  const total = root.metrics.buffersTotal;
  if (!total || (total.read === undefined && total.hit === undefined)) return undefined;
  return `${countText(total.read ?? 0)} read · ${countText(total.hit ?? 0)} hit`;
}

/** The readout of a PostgreSQL plan: each number one time. */
function postgresqlReadout(model: PlanModel): PlanReadoutItem[] {
  const { summary, root } = model;
  const out: PlanReadoutItem[] = [];
  const add = (
    label: string,
    value: string | undefined,
    tooltip: string,
    amount?: { amount: number | undefined; unit: 'ms' | 'count' }
  ) => {
    if (value === undefined) return;
    out.push({
      label,
      value,
      tooltip,
      ...(amount?.amount === undefined ? {} : { amount: amount.amount, unit: amount.unit })
    });
  };
  if (summary.mode === 'analyze') {
    add(
      'Execution',
      summary.executionMs === undefined ? undefined : `${msText(summary.executionMs)} ms`,
      'The time PostgreSQL spent to run the query, without the planning time and the network.',
      { amount: summary.executionMs, unit: 'ms' }
    );
    add(
      'Rows',
      summary.rowsReturned === undefined ? undefined : countText(summary.rowsReturned),
      'The rows the root of the plan returned.'
    );
  } else if (summary.rowsToChange !== undefined) {
    add(
      'Rows to change',
      countText(summary.rowsToChange),
      'The rows the planner expects the data change to change. Nothing ran.'
    );
  } else {
    add(
      'Est. rows',
      summary.rowsEstimated === undefined ? undefined : countText(summary.rowsEstimated),
      'The rows the planner expects the query to return. Nothing ran.'
    );
  }
  add(
    'Planning',
    summary.planningMs === undefined ? undefined : `${msText(summary.planningMs)} ms`,
    'The time PostgreSQL spent to choose the plan.',
    { amount: summary.planningMs, unit: 'ms' }
  );
  add(
    'Buffers',
    buffersText(root),
    'The blocks the plan read from disk or the OS cache, and the blocks it found in the shared buffers.'
  );
  add(
    'JIT',
    summary.jitMs === undefined ? undefined : `${msText(summary.jitMs)} ms`,
    'The time PostgreSQL spent to compile the expressions of the plan.',
    { amount: summary.jitMs, unit: 'ms' }
  );
  if (summary.mode !== 'analyze') {
    add(
      'Cost',
      summary.cost === undefined ? undefined : countText(summary.cost),
      "The planner's total cost, in its own units. It is no time.",
      { amount: summary.cost, unit: 'count' }
    );
  }
  return out;
}

/** An explain of a write changes nothing, so the words say "would". */
const MONGODB_COUNTERS: ReadonlyArray<[label: string, tooltip: string]> = [
  ['Counted', 'The documents the count counted.'],
  ['Matched', 'The documents the update matched. The explain changed none.'],
  ['Would modify', 'The documents the update would change. The explain changed none.'],
  ['Would upsert', 'The documents the update would insert. The explain inserted none.'],
  ['Would delete', 'The documents the delete would remove. The explain removed none.']
];

/** A number of the plan's own Run facts (`planModel.clickhouse.ts`), or undefined. */
const runFact = (summary: PlanSummary, label: string): number | undefined => {
  const fact = summary.extras.find((extra) => extra.group === 'Run' && extra.label === label);
  return typeof fact?.value === 'number' ? fact.value : undefined;
};

/** What a ClickHouse EXPLAIN ANALYZE measured: its time, the rows it read, its peak memory. */
function clickhouseRunReadout(summary: PlanSummary): PlanReadoutItem[] {
  if (summary.mode !== 'analyze') return [];
  const out: PlanReadoutItem[] = [];
  const read = runFact(summary, 'Rows read');
  const memory = runFact(summary, 'Peak memory');
  if (summary.executionMs !== undefined) {
    out.push({
      label: 'Execution',
      value: `${msText(summary.executionMs)} ms`,
      tooltip: 'The time ClickHouse spent to run the query, without the planning time.',
      amount: summary.executionMs,
      unit: 'ms'
    });
  }
  if (read !== undefined) {
    out.push({
      key: 'rowsRead',
      label: 'Rows read',
      value: countText(read),
      tooltip: 'The rows the run read.',
      amount: read,
      unit: 'count'
    });
  }
  if (memory !== undefined) {
    out.push({
      label: 'Peak memory',
      value: formatBytes(memory),
      tooltip: 'The most memory the run held at one time.'
    });
  }
  return out;
}

/** Time, returned and examined; with queryPlanner, steps and candidates. */
function mongodbReadout(model: PlanModel): PlanReadoutItem[] {
  const { summary } = model;
  const out: PlanReadoutItem[] = [];
  // A count the server read is better lower, so a compare colours its change.
  const add = (
    label: string,
    value: number | undefined,
    text: string,
    tooltip: string,
    unit?: 'ms' | 'count',
    key?: ReadoutKey
  ) => {
    if (value === undefined) return;
    out.push({
      ...(key ? { key } : {}),
      label,
      value: text,
      tooltip,
      ...(unit ? { amount: value, unit } : {})
    });
  };
  const ms = summary.executionMs;
  const only = onlyShardOf(model);
  // The first stage's elapsed whole ms covers the pipeline; 0 means under 1 ms.
  add(
    'Execution',
    ms,
    ms === 0 ? '<1 ms' : `${countText(ms ?? 0)} ms`,
    `${
      only
        ? `Elapsed time of the whole pipeline on shard ${only}, which ran it alone; the router's time is not in it.`
        : model.root.kind === MONGODB_PIPELINE
          ? "Elapsed time the server measured from the first stage's executor; it holds the stages that pull from it."
          : 'The time the server measured for the whole query (executionTimeMillis).'
    } The server measures whole milliseconds.`,
    'ms'
  );
  // A count and a write return no documents: their counters say what they did.
  const counters = MONGODB_COUNTERS.flatMap(([label, tooltip]) => {
    const value = runFact(summary, label);
    return value === undefined ? [] : [{ label, value: countText(value), tooltip }];
  });
  if (counters.length === 0) {
    add(
      'Returned',
      summary.rowsReturned,
      countText(summary.rowsReturned ?? 0),
      only
        ? `The documents the query returned, all from shard ${only}.`
        : 'The documents the query returned.'
    );
  }
  out.push(...counters);
  add(
    'Docs examined',
    summary.rowsRead,
    countText(summary.rowsRead ?? 0),
    'The documents the server read: in the collection, and in each collection a $lookup, $graphLookup or $unionWith reads. Ideally this equals the documents returned.',
    'count',
    'docsExamined'
  );
  add(
    'Keys examined',
    summary.keysRead,
    countText(summary.keysRead ?? 0),
    'The index keys the server read, in the same collections.',
    'count'
  );
  if (summary.mode === 'analyze') return out;
  const steps = tableNodesOf(model).length;
  out.push({ label: 'Steps', value: countText(steps), tooltip: 'The stages of the plan.' });
  const rejected = model.rejected?.length ?? 0;
  if (rejected > 0) {
    out.push({
      label: 'Rejected plans',
      value: countText(rejected),
      tooltip: 'The candidate plans the planner tried and did not pick.'
    });
  }
  return out;
}

/** The readout of a plan: each number one time, in the engine's words. */
export function planReadout(model: PlanModel): PlanReadoutItem[] {
  const { summary } = model;
  if (summary.engine === 'postgresql') return postgresqlReadout(model);
  if (summary.engine === 'mongodb') return mongodbReadout(model);
  const nodes = tableNodesOf(model);
  if (summary.engine === 'clickhouse') {
    const out: PlanReadoutItem[] = clickhouseRunReadout(summary);
    if (summary.rowsToRead !== undefined) {
      out.push({
        label: 'Rows to read',
        value: countText(summary.rowsToRead),
        tooltip: 'The rows ClickHouse expects to read, from EXPLAIN ESTIMATE. Nothing ran.'
      });
    }
    const parts = sumOf(nodes, (node) => node.metrics.parts);
    if (parts) {
      out.push({
        label: 'Parts',
        value: ofText(parts),
        tooltip: 'The parts the indexes selected, of the parts of the tables.'
      });
    }
    const granules = sumOf(nodes, (node) => node.metrics.granules);
    if (granules) {
      out.push({
        label: 'Granules',
        value: ofText(granules),
        tooltip: 'The granules the indexes selected, of the granules of the tables.'
      });
    }
    return out;
  }
  const tables = new Set(nodes.flatMap((node) => (node.relation ? [node.relation] : [])));
  return [
    { label: 'Steps', value: countText(nodes.length), tooltip: 'The steps of the plan.' },
    { label: 'Tables', value: countText(tables.size), tooltip: 'The tables the plan reads.' }
  ];
}
