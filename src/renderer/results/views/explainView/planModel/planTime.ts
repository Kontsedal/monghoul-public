/**
 * The Time view's geometry, pure: an icicle where each bar is as wide as its time (or cost), with
 * its children under it and its own time at the left. Overflowing children are scaled and marked
 * approximate; sharded plans get one band per shard; zoom widens one bar under its ancestors.
 */
import {
  MONGODB_PIPELINE,
  type PlanModel,
  type PlanNode,
  type PlanSummary
} from '@shared/providers/plan/planModel';
import { countText, msText } from './planFormat';

/** What a bar's width is: the measured time, or the planner's cost. */
export type TimeMeasure = 'time' | 'cost';

/** One bar of the icicle. */
export interface TimeBar {
  /** The step's id; the made root's is the model root's. */
  id: string;
  node: PlanNode;
  /** The row of the bar in its band, 0 at the top. */
  depth: number;
  /** The bar's span in 0..1 of the band's width. */
  x0: number;
  x1: number;
  /** The bar's measure: its time in ms, or its cost. */
  value: number;
  /** The width does not hold the step's true measure: scaled to fit, or an estimate. */
  approximate: boolean;
  parentId: string | null;
  childIds: string[];
  /** The bar's name: the step's kind, or "Whole pipeline" for the made root. */
  label: string;
  /** A step with no measure: a sliver at the end of its parent's span. */
  marker?: boolean;
  /** The marker's place among its parent's markers, and how many there are. */
  markerIndex?: number;
  markerCount?: number;
  /** A folded chain of steps with no own time: the steps it stands for. */
  chain?: string[];
}

/** A band: a shard's icicle, or the whole plan's. */
export interface TimeBand {
  /** The shard's name, for a sharded plan. */
  label?: string;
  bars: TimeBar[];
  /** The rows the band takes. */
  rows: number;
}

export interface TimeLayout {
  measure: TimeMeasure;
  /** The measure of the full width: ms or cost. */
  full: number;
  /** A time of the full width that is about right only. */
  approximate: boolean;
  bands: TimeBand[];
  /** The rows of the plan with no numbers, named in one line: a sharded plan's merge part. */
  unmeasured: string[];
  /** With a zoom: the bars from the band's root down to the zoomed step. */
  path: TimeBar[];
  /** Each shard's `elapsed`, or the sum of `estimated` stage times. */
  shardTime?: 'elapsed' | 'estimated';
}

/** The made root's words. */
export const WHOLE_PIPELINE = 'Whole pipeline';

/** What the plan can be drawn by: its time, else the planner's cost, else nothing. */
export function timeMeasureOf(nodes: readonly PlanNode[]): TimeMeasure | undefined {
  if (nodes.some((node) => (node.metrics.totalMs ?? 0) > 0)) return 'time';
  if (nodes.some((node) => (node.metrics.costTotal ?? 0) > 0)) return 'cost';
  return undefined;
}

const SHARD = /^Shard /;

/** Every node under `root`, root first. */
function nodesOf(root: PlanNode): PlanNode[] {
  const out: PlanNode[] = [];
  const walk = (node: PlanNode) => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

/** A node's children for the icicle: less the ones another node holds, plus the ones it holds. */
function childrenIn(all: readonly PlanNode[]) {
  const held = new Map<string, PlanNode[]>();
  for (const node of all) {
    if (node.timeOwner === undefined) continue;
    held.set(node.timeOwner, [...(held.get(node.timeOwner) ?? []), node]);
  }
  return (node: PlanNode): PlanNode[] => [
    ...node.children.filter(
      (child) => child.timeOwner === undefined || child.timeOwner === node.id
    ),
    ...(held.get(node.id) ?? []).filter((owned) => !node.children.includes(owned))
  ];
}

interface Context {
  measure: TimeMeasure;
  summary: PlanSummary;
  children: (node: PlanNode) => PlanNode[];
  /** The measure of each node, made once. */
  values: Map<string, number>;
  /** The nodes whose measure is the sum of the nodes under them: about right only. */
  summed: Set<string>;
}

/** A shard's elapsed time, from the extra `planModel.mongodb.ts` gives it. */
const elapsedOf = (node: PlanNode): number | undefined => {
  const extra = node.extras.find((each) => each.label === 'Elapsed on the shard');
  return typeof extra?.value === 'number' ? extra.value : undefined;
};

/** A node's own measure: its time or its cost with the nodes under it, else theirs. */
function measureOf(node: PlanNode, ctx: Context): number {
  const known = ctx.values.get(node.id);
  if (known !== undefined) return known;
  const pipeline = node.kind === MONGODB_PIPELINE;
  const parts = ctx
    .children(node)
    .map((child) =>
      pipeline && child.kind !== '$cursor' ? ownOf(child, ctx) : measureOf(child, ctx)
    );
  const sum = parts.reduce((total, part) => total + part, 0);
  const own =
    ctx.measure === 'time'
      ? pipeline
        ? (ctx.summary.executionMs ?? sum)
        : SHARD.test(node.kind)
          ? (elapsedOf(node) ?? node.metrics.totalMs)
          : node.metrics.totalMs
      : node.metrics.costTotal;
  // A parent that rounds to 0 with measured work under it takes that work, about only.
  const summed = (own === undefined || own <= 0) && sum > 0;
  if (summed && own !== undefined) ctx.summed.add(node.id);
  const value = summed ? sum : (own ?? 0);
  ctx.values.set(node.id, value);
  return value;
}

/** A pipeline stage's own measure: its self time or self cost. */
const ownOf = (node: PlanNode, ctx: Context): number =>
  (ctx.measure === 'time' ? node.metrics.selfMs : node.metrics.costSelf) ?? 0;

/** The span of each marker, as a share of the band: a sliver the view draws 1 px wide. */
const MARKER_SPAN = 0.002;

/** Children by share of the parent's measure; unmeasured ones are slivers at the end. */
function layTree(
  root: PlanNode,
  ctx: Context,
  span: [number, number],
  depth0: number,
  label: (node: PlanNode) => string
): TimeBar[] {
  const bars: TimeBar[] = [];
  const place = (
    node: PlanNode,
    x0: number,
    x1: number,
    depth: number,
    parentId: string | null,
    approximate: boolean,
    marker?: Pick<TimeBar, 'marker' | 'markerIndex' | 'markerCount'>,
    /** An ancestor was scaled to fit, so this bar's width is on another scale too. */
    scaled = false
  ) => {
    const bar: TimeBar = {
      id: node.id,
      node,
      depth,
      x0,
      x1,
      value: measureOf(node, ctx),
      approximate: approximate || scaled || node.approximate || ctx.summed.has(node.id),
      parentId,
      childIds: [],
      label: label(node),
      ...(marker ? marker : {})
    };
    bars.push(bar);
    const pipeline = node.kind === MONGODB_PIPELINE;
    const children = ctx.children(node);
    const values = children.map((child) =>
      pipeline && child.kind !== '$cursor' ? ownOf(child, ctx) : measureOf(child, ctx)
    );
    const room = Math.max(0, x1 - x0);
    const markers = values.filter((value) => !(value > 0)).length;
    // The markers take a sliver each at the end, at most half the span.
    const sliver = markers > 0 ? Math.min(MARKER_SPAN, room / 2 / markers) : 0;
    const available = room - sliver * markers;
    const sum = values.reduce((total, value) => total + Math.max(value || 0, 0), 0);
    const base = bar.value > 0 ? bar.value : sum;
    const natural = base > 0 ? (sum / base) * room : 0;
    // Children wider than the room fit inside it, and say they are scaled.
    const fit = natural > available + 1e-12 && natural > 0 ? available / natural : 1;
    // The own part comes first, at the left; scaled children leave none.
    const own = Math.max(0, available - natural * fit);
    let at = x0 + own;
    let markerAt = x1 - sliver * markers;
    let markerIndex = 0;
    children.forEach((child, i) => {
      const value = values[i] ?? 0;
      bar.childIds.push(child.id);
      if (!(value > 0)) {
        place(
          child,
          markerAt,
          markerAt + sliver,
          depth + 1,
          node.id,
          false,
          { marker: true, markerIndex, markerCount: markers },
          scaled || fit < 1
        );
        markerAt += sliver;
        markerIndex += 1;
        return;
      }
      const width = base > 0 ? (value / base) * room * fit : 0;
      // Clamped, so a rounding error never puts a child past its parent's end.
      const start = Math.min(at, x1);
      place(
        child,
        start,
        Math.max(start, Math.min(at + width, x1)),
        depth + 1,
        node.id,
        fit < 1,
        undefined,
        scaled || fit < 1
      );
      at += width;
    });
  };
  place(root, span[0], span[1], depth0, null, false);
  return nameSiblings(bars);
}

/** The short name of a relation: `analytics.events_p01` to `events_p01`. */
const shortRelation = (relation: string) => relation.slice(relation.lastIndexOf('.') + 1);

/** Same-named siblings take their relation's short name. */
function nameSiblings(bars: TimeBar[]): TimeBar[] {
  const count = new Map<string, number>();
  const keyOf = (bar: TimeBar) => `${bar.parentId ?? ''}|${bar.label}`;
  for (const bar of bars) count.set(keyOf(bar), (count.get(keyOf(bar)) ?? 0) + 1);
  return bars.map((bar) =>
    (count.get(keyOf(bar)) ?? 0) > 1 && bar.node.relation
      ? { ...bar, label: `${bar.label} ${shortRelation(bar.node.relation)}` }
      : bar
  );
}

/** The rows a band's bars take. */
export const rowsOf = (bars: readonly TimeBar[]) =>
  bars.reduce((rows, bar) => Math.max(rows, bar.depth + 1), 0);

/** The bar's name: the made root's words, else the step's kind. */
const labelOf = (node: PlanNode) => (node.kind === MONGODB_PIPELINE ? WHOLE_PIPELINE : node.kind);

/** Undefined with neither time nor cost; `zoomId` draws one step under its ancestors. */
export function timeLayout(model: PlanModel, zoomId: string | null = null): TimeLayout | undefined {
  const all = nodesOf(model.root);
  const measure = timeMeasureOf(all);
  if (!measure) return undefined;
  const ctx: Context = {
    measure,
    summary: model.summary,
    children: childrenIn(all),
    values: new Map(),
    summed: new Set()
  };
  const shards = all.filter((node) => SHARD.test(node.kind));
  const roots = shards.length > 0 ? shards : [model.root];
  const inShard = new Set(shards.flatMap((shard) => nodesOf(shard).map((node) => node.id)));
  const unmeasured =
    shards.length > 0
      ? all
          .filter((node) => !inShard.has(node.id) && node.kind !== MONGODB_PIPELINE)
          .map((node) => node.kind)
      : [];
  const values = roots.map((root) => measureOf(root, ctx));
  const full = Math.max(0, ...values);
  if (!(full > 0)) return undefined;
  const shardTime: TimeLayout['shardTime'] =
    shards.length === 0
      ? undefined
      : measure === 'time' && shards.every((shard) => elapsedOf(shard) !== undefined)
        ? 'elapsed'
        : 'estimated';
  const bandOf = (root: PlanNode, value: number): TimeBand => {
    const bars = layTree(root, ctx, [0, value / full], 0, labelOf);
    return {
      ...(shards.length > 0 ? { label: root.kind.replace(SHARD, '') } : {}),
      bars,
      rows: rowsOf(bars)
    };
  };
  const bands = roots.map((root, i) => bandOf(root, values[i] ?? 0));
  const approximate = model.root.approximate || all.some((node) => node.approximate);
  const whole: TimeLayout = {
    measure,
    full,
    approximate,
    bands,
    unmeasured,
    path: [],
    ...(shardTime ? { shardTime } : {})
  };
  if (zoomId === null) return whole;

  // Zoom: the band that holds the step, its ancestors full width, the step full width.
  const band = bands.find((each) => each.bars.some((bar) => bar.id === zoomId));
  const target = band?.bars.find((bar) => bar.id === zoomId);
  if (!band || !target) return whole;
  const byId = new Map(band.bars.map((bar) => [bar.id, bar]));
  const path: TimeBar[] = [];
  for (
    let bar: TimeBar | undefined = target;
    bar;
    bar = bar.parentId ? byId.get(bar.parentId) : undefined
  ) {
    path.unshift(bar);
  }
  // Each ancestor keeps the next bar of the path as its one child.
  const above = path.slice(0, -1).map((bar, i) => ({
    ...bar,
    x0: 0,
    x1: 1,
    childIds: [path[i + 1]?.id ?? target.id]
  }));
  const zoomed = layTree(target.node, ctx, [0, 1], above.length, labelOf).map((bar, i) =>
    i === 0 ? { ...bar, parentId: target.parentId, approximate: target.approximate } : bar
  );
  const bars = [...above, ...zoomed];
  return {
    ...whole,
    full: target.value,
    bands: [{ ...(band.label ? { label: band.label } : {}), bars, rows: rowsOf(bars) }],
    path
  };
}

/** For a CTE Scan whose CTE another scan ran. */
export function cteReaderNote(bar: TimeBar, bars: readonly TimeBar[]): string | undefined {
  const cteOf = (node: PlanNode) => {
    const extra = node.extras.find((each) => each.label === 'CTE');
    return typeof extra?.value === 'string' ? extra.value : undefined;
  };
  const name = bar.node.kind === 'CTE Scan' ? cteOf(bar.node) : undefined;
  const producerId = bar.node.cteProducer;
  if (name === undefined || producerId === undefined) return undefined;
  // The reader's own scope's CTE and the scan that holds its time.
  const producer = bars.find((other) => other.id === producerId)?.node;
  const ownerId = producer?.timeOwner;
  const owner = bars.find((other) => other.id === ownerId);
  if (!owner || owner.id === bar.id) return undefined;
  const alias = owner.node.alias ? ` ${owner.node.alias}` : '';
  return `Reads the stored rows of CTE ${name}. The CTE Scan${alias} ran it and holds its time.`;
}

/** `~2.10 ms` on screen; `'words'` says `about 2.10 ms`. */
export function timeValueText(
  layout: Pick<TimeLayout, 'measure'>,
  value: number,
  approximate: boolean,
  style: 'sign' | 'words' = 'sign'
): string {
  if (layout.measure === 'cost') return `cost ${countText(value)}`;
  const about = approximate ? (style === 'words' ? 'about ' : '~') : '';
  return `${about}${msText(value)} ms`;
}

/** What the width is; "Nothing ran" only when nothing ran. */
export function timeWidthLine(
  layout: TimeLayout,
  zoomed: TimeBar | undefined,
  summary: PlanSummary
): string | undefined {
  if (layout.measure === 'cost') {
    const ran = summary.mode !== 'estimate' || summary.executionMs !== undefined;
    return ran
      ? "Width is the planner's cost. The steps were not timed."
      : "Width is the planner's cost. Nothing ran.";
  }
  const full = timeValueText(layout, layout.full, layout.approximate);
  if (zoomed) {
    // One short line; the "?" legend holds the long words.
    return `The full width is ${zoomed.label}'s time, ${full}.`;
  }
  if (layout.shardTime === 'elapsed') {
    return `Width is time. The shards ran at the same time; the full width is the longest, ${full}.`;
  }
  if (layout.shardTime === 'estimated') {
    return `Width is the estimated time of each shard's stages. The full width is ${full}.`;
  }
  // The default reading is in the "?" legend.
  return undefined;
}

/** The width of a character of a bar's 11 px label, and a bar's inner padding, in px. */
const CHAR_PX = 6.3;
const PAD_PX = 12;

/** Name with self time and share, else the name. */
export function barLabel(
  widthPx: number,
  name: string,
  self: string | undefined,
  share: string | undefined
): string | undefined {
  const fits = (text: string) => text.length * CHAR_PX + PAD_PX <= widthPx;
  const numbers = [self, share].filter(Boolean).join(' ');
  const tiers = [numbers ? `${name} ${numbers}` : undefined, name];
  return tiers.find((text): text is string => text !== undefined && fits(text));
}

/** A bar's own part, as a share of its span: at its left, before its steps and its markers. */
export interface OwnRegion {
  start: number;
  end: number;
}

/** From the bar's start to its first measured child, else to its markers. */
export function ownRegionOf(bar: TimeBar, byId: ReadonlyMap<string, TimeBar>): OwnRegion {
  const span = bar.x1 - bar.x0;
  if (span <= 0) return { start: 0, end: 0 };
  const children = bar.childIds.flatMap((id) => byId.get(id) ?? []);
  const firstAt = children.reduce((at, child) => Math.min(at, child.x0), bar.x1);
  return { start: 0, end: Math.min(1, Math.max(0, (firstAt - bar.x0) / span)) };
}

/**
 * Name, then time and share when they fit and the own part is big or a leaf; else name and share;
 * else name. A time without its share reads as a total.
 */
export function barTextOf(
  widthPx: number,
  own: OwnRegion,
  label: {
    name: string;
    self?: string | undefined;
    share?: string | undefined;
    /** The step's own share of the plan, 0..1. */
    shareValue?: number | undefined;
    leaf: boolean;
    /** The bar's own part is hot, so its text colour is not the quiet part's. */
    hot: boolean;
    mark?: boolean;
  }
): string | undefined {
  const numbers = [label.self, label.share].filter(Boolean).join(' ');
  const withNumbers = numbers !== '' && (label.leaf || (label.shareValue ?? 0) >= 0.1);
  const markPx = label.mark && widthPx >= 40 ? 18 : 0;
  const ownPx = label.hot && own.end > 0 && own.end < 1 ? widthPx * own.end : widthPx;
  const room = Math.min(widthPx, ownPx) - markPx;
  const fits = (text: string) => text.length * CHAR_PX + PAD_PX <= room;
  const tiers = withNumbers
    ? [
        `${label.name} ${numbers}`,
        ...(label.share && label.self ? [`${label.name} ${label.share}`] : []),
        label.name
      ]
    : [label.name];
  return tiers.find(fits);
}

/** One tick of the time axis: its value, its place in 0..1 and its words. */
export interface TimeTick {
  value: number;
  at: number;
  label: string;
}

/** The steps of a round axis: 1, 2, 2.5 and 5 of each power of ten. */
const TICK_STEPS = [1, 2, 2.5, 5];

/** A round tick's value as words: `250`, `0.5`, `1,500`. */
function tickText(value: number): string {
  if (value >= 1000) return Math.round(value).toLocaleString('en-US');
  return String(Number(value.toPrecision(3)));
}

/** A time or a cost as the axis's end words: `712 ms`, `4,612`. */
function endText(value: number, measure: TimeMeasure): string {
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  const text = Number(value.toFixed(digits)).toLocaleString('en-US', {
    maximumFractionDigits: digits
  });
  return measure === 'time' ? `${text} ms` : text;
}

/** 0, round steps and the full value, three to five ticks; a round tick near the end yields. */
export function timeTicks(full: number, measure: TimeMeasure): TimeTick[] {
  if (!(full > 0)) return [];
  const power = 10 ** Math.floor(Math.log10(full));
  const candidates = [power / 10, power, power * 10].flatMap((p) => TICK_STEPS.map((s) => s * p));
  const unit = measure === 'time' ? ' ms' : '';
  const ticksOf = (step: number): TimeTick[] => {
    const ticks: TimeTick[] = [{ value: 0, at: 0, label: '0' }];
    for (let value = step; value < full - 0.15 * full; value += step) {
      ticks.push({ value, at: value / full, label: `${tickText(value)}${unit}` });
    }
    ticks.push({ value: full, at: 1, label: endText(full, measure) });
    return ticks;
  };
  // The smallest round step that gives five ticks or fewer, the end's included.
  for (const step of candidates) {
    const ticks = ticksOf(step);
    if (ticks.length <= 5) return ticks;
  }
  return ticksOf(full);
}

/** The plan of this many bars or fewer draws its bars 28 px tall, so it does not look empty. */
export const SMALL_PLAN_BARS = 8;

/** A bar's height in px: 28 on a small plan, else 24. */
export const barHeightOf = (bars: number): number => (bars <= SMALL_PLAN_BARS ? 28 : 24);
