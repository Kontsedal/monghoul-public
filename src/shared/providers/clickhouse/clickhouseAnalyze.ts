/**
 * The reader of ClickHouse's `EXPLAIN ANALYZE` (26.8 has it; 26.3 answers code 62). The statement
 * runs the query, drops its rows and answers the plan as text with measurements; there is no `json
 * = 1`, so the reader parses the default `pretty = 1` text (a summary, the output columns, then a
 * box-drawn step tree) into `ClickhousePlanNode`s with `runtime`, keeping a MergeTree read's
 * indexes as the JSON plan gives them. Numbers are rounded to three digits (`1.99 thousand`), so
 * counts are approximate; a step's time is the sum of its stages, and a step with no time line has
 * none. Unknown lines are left out.
 */
import type { SqlResult } from '../sql/sqlResult';
import {
  type ClickhouseAnalyzeSummary,
  type ClickhouseIndexUse,
  type ClickhousePlanNode,
  type ClickhouseSortColumn,
  type ClickhouseStepRuntime,
  readClickhousePlan
} from './clickhousePlan';

// The prefix lives with the kinds, so the client loads this reader only with the first plan
// (`clickhouseExplain.ts`). The server and the tests read it here too.
export { CLICKHOUSE_EXPLAIN_ANALYZE_PREFIX } from './clickhouseExplain';

export interface ClickhouseAnalyze {
  summary: ClickhouseAnalyzeSummary;
  /** The output columns, as the server lists them. */
  output?: string;
  plan: ClickhousePlanNode;
}

const COUNT_WORDS: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
  quadrillion: 1e15
};
const BYTE_UNITS: Record<string, number> = {
  B: 1,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  PB: 1e15,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
  PiB: 1024 ** 5
};
const TIME_UNITS: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ms: 1,
  s: 1e3,
  sec: 1e3
};

/** `1.99 thousand`, `8 B` or `90.25 KiB` as a number; undefined for another text. */
export function readableAmountOf(text: string): number | undefined {
  const match = /^(-?\d+(?:\.\d+)?)(?: (\S+))?$/.exec(text.trim());
  if (!match) return undefined;
  const value = Number(match[1]);
  const unit = match[2];
  if (unit === undefined) return value;
  const scale = COUNT_WORDS[unit] ?? BYTE_UNITS[unit];
  // A product of two decimals: round to the unit's own precision, so 1.99 thousand is 1990.
  return scale === undefined ? undefined : Math.round(value * scale * 1e6) / 1e6;
}

/** `960.00 ns`, `9.50 ms` or `1.50 s` in milliseconds; undefined for another text. */
export function readableDurationMsOf(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?) (\S+)$/.exec(text.trim());
  const scale = match ? TIME_UNITS[match[2]!] : undefined;
  return match && scale !== undefined
    ? Math.round(Number(match[1]) * scale * 1e9) / 1e9
    : undefined;
}

const SUMMARY_TIME = /^Time:\s+(.+?) \(planning (.+?) · execution (.+?)\)$/;
const SUMMARY_READ = /^Read:\s+(.+?) rows, (.+?) \(/;
const SUMMARY_MEMORY = /^Peak memory:\s+(.+)$/;
const IO = /^I\/O: rows (.+?) → (.+?)(?: \([\d.]+%\))?(?: · (.+?) → (.+))?$/;
const STAGE = /^(?:Stage \((.+)\): )?time (.+?) \(([\d.]+)%\) · parallelism ([\d.]+)\/(\d+)$/;
const HEADER = /^(\S+)(?: \((.*)\))?$/;
const TREE_CHARS = /^[│├└─ ]*/;

/** One line of the tree: its node's depth for a header, the text after the drawing. */
interface TreeLine {
  header: boolean;
  depth: number;
  /** The column the text starts at. */
  column: number;
  text: string;
}

function treeLineOf(line: string): TreeLine | null {
  const drawing = TREE_CHARS.exec(line)![0];
  const text = line.slice(drawing.length);
  if (text === '') return null;
  const header = drawing === '' || drawing.endsWith('──');
  return { header, depth: Math.floor(drawing.length / 3), column: drawing.length, text };
}

/** `Parts: 8/12` as the selected and initial counts. */
const fractionOf = (text: string): [number, number] | null => {
  const match = /^(\d+)\/(\d+)$/.exec(text);
  return match ? [Number(match[1]), Number(match[2])] : null;
};

/** A sort description of the text form: `number DESC, k ASC`. */
function sortColumnsOfText(text: string): ClickhouseSortColumn[] {
  return [...text.matchAll(/(.+?) (ASC|DESC)(?:, |$)/g)].map((match) => ({
    column: match[1]!,
    ascending: match[2] === 'ASC'
  }));
}

/** The index list of a read, from the lines under `Indexes:` relative to its column. */
function indexesOf(lines: readonly { indent: number; text: string }[]): ClickhouseIndexUse[] {
  const indexes: ClickhouseIndexUse[] = [];
  let current: ClickhouseIndexUse | null = null;
  let inKeys = false;
  for (const { indent, text } of lines) {
    if (indent === 0) {
      inKeys = false;
      current = text.startsWith('Ranges:') ? null : { type: text === 'Min-Max' ? 'MinMax' : text };
      if (current) indexes.push(current);
      continue;
    }
    if (!current) continue;
    if (indent > 2 && inKeys) {
      current.keys = [...(current.keys ?? []), text];
      continue;
    }
    inKeys = text === 'Keys:';
    const [name, ...rest] = text.split(': ');
    const value = rest.join(': ');
    const fraction = fractionOf(value);
    if (name === 'Name') current.name = value;
    else if (name === 'Description') current.description = value;
    else if (name === 'Condition') current.condition = value;
    else if (name === 'Search Algorithm') current.searchAlgorithm = value;
    else if (name === 'Parts' && fraction) {
      [current.selectedParts, current.initialParts] = fraction;
    } else if (name === 'Granules' && fraction) {
      [current.selectedGranules, current.initialGranules] = fraction;
    }
  }
  return indexes.map((index) => orderedIndex(index));
}

/** The index with its fields in the JSON plan's order, so both readers give equal objects. */
function orderedIndex(index: ClickhouseIndexUse): ClickhouseIndexUse {
  const order: (keyof ClickhouseIndexUse)[] = [
    'type',
    'name',
    'description',
    'keys',
    'condition',
    'searchAlgorithm',
    'initialParts',
    'selectedParts',
    'initialGranules',
    'selectedGranules'
  ];
  return Object.fromEntries(
    order.filter((key) => index[key] !== undefined).map((key) => [key, index[key]])
  ) as unknown as ClickhouseIndexUse;
}

/** The fields of one step from its own lines, the indent relative to the step's text column. */
function putStepLines(
  node: ClickhousePlanNode,
  lines: readonly { indent: number; text: string }[]
): void {
  const runtime: ClickhouseStepRuntime = { stages: [] };
  let measured = false;
  for (let i = 0; i < lines.length; i++) {
    const { indent, text } = lines[i]!;
    const io = IO.exec(text);
    const stage = STAGE.exec(text);
    if (text === 'Indexes:') {
      const block: { indent: number; text: string }[] = [];
      while (i + 1 < lines.length && lines[i + 1]!.indent > indent) {
        const next = lines[++i]!;
        block.push({ indent: next.indent - indent - 2, text: next.text });
      }
      node.indexes = indexesOf(block);
    } else if (io) {
      measured = true;
      putAmount(runtime, 'rowsIn', io[1]);
      putAmount(runtime, 'rowsOut', io[2]);
      putAmount(runtime, 'bytesIn', io[3]);
      putAmount(runtime, 'bytesOut', io[4]);
    } else if (stage) {
      const timeMs = readableDurationMsOf(stage[2]!);
      if (timeMs === undefined) continue;
      runtime.stages.push({
        ...(stage[1] === undefined ? {} : { name: stage[1] }),
        timeMs,
        share: Number(stage[3]),
        parallelism: Number(stage[4]),
        threads: Number(stage[5])
      });
    } else if (indent === 0) {
      putStepField(node, text);
    }
  }
  if (runtime.stages.length > 0) {
    runtime.timeMs = runtime.stages.reduce((sum, stage) => sum + stage.timeMs, 0);
    runtime.timeShare = runtime.stages.reduce((sum, stage) => sum + stage.share, 0);
  }
  if (measured || runtime.stages.length > 0) node.runtime = runtime;
}

function putAmount(
  runtime: ClickhouseStepRuntime,
  key: 'rowsIn' | 'rowsOut' | 'bytesIn' | 'bytesOut',
  text: string | undefined
): void {
  const value = text === undefined ? undefined : readableAmountOf(text);
  if (value !== undefined) runtime[key] = value;
}

/** A line of a step's own fields: the read's type, parts, prewhere, or the sort. */
function putStepField(node: ClickhousePlanNode, text: string): void {
  const parts = /^Parts: (\d+) \| Granules: (\d+)$/.exec(text);
  if (parts) {
    node.parts = Number(parts[1]);
    node.granules = Number(parts[2]);
  } else if (text.startsWith('Read type: ')) {
    node.readType = text.slice('Read type: '.length);
  } else if (text.startsWith('Prewhere filter column:')) {
    node.prewhere = text.slice('Prewhere filter column:'.length).trim();
  } else if (text.startsWith('Sort description: ')) {
    node.sort = { description: sortColumnsOfText(text.slice('Sort description: '.length)) };
  }
}

function putSummary(summary: ClickhouseAnalyzeSummary, text: string): void {
  const time = SUMMARY_TIME.exec(text);
  const read = SUMMARY_READ.exec(text);
  const memory = SUMMARY_MEMORY.exec(text);
  const put = (key: keyof ClickhouseAnalyzeSummary, value: number | undefined) => {
    if (value !== undefined) summary[key] = value;
  };
  if (time) {
    put('timeMs', readableDurationMsOf(time[1]!));
    put('planningMs', readableDurationMsOf(time[2]!));
    put('executionMs', readableDurationMsOf(time[3]!));
  } else if (read) {
    put('readRows', readableAmountOf(read[1]!));
    put('readBytes', readableAmountOf(read[2]!));
  } else if (memory) {
    put('peakMemoryBytes', readableAmountOf(memory[1]!));
  }
}

/**
 * The answer of `EXPLAIN ANALYZE` in the default text form, as text or as its lines; null for a
 * text that has no query summary or no tree.
 */
export function parseClickhouseAnalyze(
  answer: string | readonly string[]
): ClickhouseAnalyze | null {
  const lines = (typeof answer === 'string' ? answer.split('\n') : answer).map((line) =>
    line.replace(/\r$/, '')
  );
  if (lines[0]?.trim() !== 'Query summary:') return null;
  const summary: ClickhouseAnalyzeSummary = {};
  let i = 1;
  for (; i < lines.length && lines[i]!.trim() !== ''; i++) putSummary(summary, lines[i]!.trim());
  let output: string | undefined;
  const steps: {
    node: ClickhousePlanNode;
    depth: number;
    lines: { indent: number; text: string }[];
  }[] = [];
  const stack: ClickhousePlanNode[] = [];
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    if (steps.length === 0 && line.startsWith('Output: ')) {
      output = line.slice('Output: '.length);
      continue;
    }
    const tree = treeLineOf(line);
    if (!tree) continue;
    if (tree.header && (steps.length === 0 ? tree.column === 0 : tree.column > 0)) {
      const header = HEADER.exec(tree.text);
      const node: ClickhousePlanNode = {
        nodeType: header?.[1] ?? tree.text,
        indexes: [],
        children: []
      };
      if (header?.[2] !== undefined) node.description = header[2];
      // The depth of a header: the root is 0, `└──` at column 3 (d - 1) is d.
      const depth = tree.column === 0 ? 0 : tree.depth;
      if (depth > stack.length) return null;
      stack.length = depth;
      stack.at(-1)?.children.push(node);
      stack.push(node);
      steps.push({ node, depth, lines: [] });
      continue;
    }
    const step = steps.at(-1);
    if (!step) continue;
    // A step's own lines start three columns past its header's text.
    step.lines.push({ indent: tree.column - (3 * step.depth + 3), text: tree.text });
  }
  const root = steps[0]?.node;
  if (!root || summary.timeMs === undefined) return null;
  for (const step of steps) putStepLines(step.node, step.lines);
  return { summary, ...(output === undefined ? {} : { output }), plan: root };
}

/**
 * The analysis in an `EXPLAIN ANALYZE` result: its one `explain` column, one line a row. A result
 * the cap cut, or any other result, has none.
 */
export function readClickhouseAnalyze(result: SqlResult | null): ClickhouseAnalyze | null {
  if (result?.providerId !== 'clickhouse' || result.payload?.kind !== 'tabular') return null;
  const { columns, rows, completeness } = result.payload;
  if (columns.length !== 1 || columns[0]!.name !== 'explain' || !completeness.rowsComplete) {
    return null;
  }
  const lines = rows.map((row) => row[0]);
  if (!lines.every((line): line is string => typeof line === 'string')) return null;
  return parseClickhouseAnalyze(lines);
}

/**
 * The plan of a ClickHouse Explain result: the JSON plan of `EXPLAIN PLAN`, else the tree
 * of `EXPLAIN ANALYZE` with its query summary on the root. The root names the result's request.
 * Pipeline and Syntax answer text that is neither, so their result has no plan.
 */
export function readClickhouseExplain(result: SqlResult | null): ClickhousePlanNode | null {
  const plan = readClickhousePlan(result);
  const analyzed = plan === null ? readClickhouseAnalyze(result) : null;
  const root = plan ?? (analyzed ? { ...analyzed.plan, analyze: analyzed.summary } : null);
  if (root === null) return null;
  return result?.explain === undefined ? root : { ...root, request: result.explain };
}
