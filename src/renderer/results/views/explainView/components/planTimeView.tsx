import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import type { Heat } from '@renderer/results/views/explainView/planModel/planColor';
import {
  approxMsText,
  countText,
  nodeTitle,
  shareText
} from '@renderer/results/views/explainView/planModel/planFormat';
import { shareOf } from '@renderer/results/views/explainView/planModel/planTable';
import {
  barHeightOf,
  barTextOf,
  cteReaderNote,
  ownRegionOf,
  type TimeBar,
  type TimeLayout,
  timeTicks,
  timeWidthLine,
  timeValueText as valueText
} from '@renderer/results/views/explainView/planModel/planTime';
import {
  foldTimeChains,
  foldTimeGroups
} from '@renderer/results/views/explainView/planModel/planTimeFold';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { MONGODB_PIPELINE } from '@shared/providers/plan/planModel';
import type React from 'react';
import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import { createPortal } from 'react-dom';
import { FINDING_WORD, FindingMark } from './planFindingsStrip';
import { markOf, PLAN_GROUND } from './planGridCells';
import { heatBarBackground, heatLabelColor } from './planTones';

/** The gap between two rows of bars, in px. A bar is 24 px, or 28 px on a small plan. */
const GAP_PX = 1;
/** The shard label's column, and the inner padding of the view. */
const BAND_LABEL_PX = 64;
const SIDE_PX = 12;

const SECONDARY = { color: 'var(--color-foreground-secondary)' };

/** The filter's three levels, by step: the match, its path, the rest (as the table's rows). */
function levelsOf(plan: PlanViewController): Map<string, 'match' | 'path' | 'rest'> | null {
  if (plan.filter.trim() === '') return null;
  const out = new Map<string, 'match' | 'path' | 'rest'>();
  for (const row of plan.rows) {
    out.set(row.node.id, row.match ? 'match' : row.dimmed ? 'rest' : 'path');
  }
  return out;
}

/**
 * The time axis above the bars: 0, round steps and the full width's value, on the bars'
 * own scale. The width line says what the scale is, so the axis is for the eye only.
 */
function TimeAxis({ layout, banded }: { layout: TimeLayout; banded: boolean }) {
  const ticks = timeTicks(layout.full, layout.measure);
  if (ticks.length === 0) return null;
  return (
    <div aria-hidden className="flex gap-2 min-w-0" data-testid="plan-time-axis">
      {banded && <div className="shrink-0" style={{ width: BAND_LABEL_PX }} />}
      <div
        className="@container relative flex-1 min-w-0 h-5 border-b"
        style={{ borderColor: 'var(--color-border)' }}
      >
        {ticks.map((tick, i) => {
          const last = i === ticks.length - 1;
          const shift = i === 0 ? '0' : last ? '-100%' : '-50%';
          // Under 360 px of axis the labels meet: keep 0, the end and the middle tick of five.
          const narrowHidden = i > 0 && !last && !(ticks.length === 5 && i === 2);
          return (
            <span
              key={tick.label}
              className={`absolute bottom-0 flex-col whitespace-nowrap font-mono text-10 tabular-nums ${narrowHidden ? 'hidden @[360px]:flex' : 'flex'}`}
              style={{
                left: `${tick.at * 100}%`,
                transform: `translateX(${shift})`,
                alignItems: i === 0 ? 'flex-start' : last ? 'flex-end' : 'center',
                ...SECONDARY
              }}
            >
              {tick.label}
              <span
                className="w-px h-1 mt-0.5"
                style={{ backgroundColor: 'var(--color-border)' }}
              />
            </span>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The key of the Time view's fills: a bar's filled part is its own time, at its
 * left, and its quiet part the steps under it. The bars alone do not show the nesting.
 */
function TimeKey({ hot }: { hot: boolean }) {
  // 16 by 10 px, with a hairline in the border colour, as the share bar's track: the quiet fill
  // sits 1.1:1 from the ground and alone it would draw no swatch. The own swatch takes the top
  // level's fill when a bar has it, so the key matches the bar the eye lands on.
  const swatch = (level: 'hot' | 'warm' | 'cool') => (
    <span
      aria-hidden
      className="inline-block w-4 h-2.5 rounded-sm shrink-0"
      style={{
        backgroundColor: `var(--plan-${level})`,
        boxShadow: 'inset 0 0 0 1px var(--color-border)'
      }}
      data-swatch={level}
    />
  );
  return (
    // The two entries wrap under each other in a narrow plan: on one line they overrun a 240 px
    // plan by 10 px.
    <div
      className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 ml-auto min-w-0 text-11"
      style={SECONDARY}
      data-testid="plan-time-key"
    >
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        {swatch(hot ? 'hot' : 'warm')}
        Own time
      </span>
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        {swatch('cool')}
        Steps under it
      </span>
    </div>
  );
}

/** The tooltip of a bar: the step, its identifiers, its phrase and its numbers. */
/** The bar under the pointer and its box. */
type Hovered = { id: string; rect: DOMRect } | null;

/**
 * The hover, kept apart from the bars: a bar writes it, and only the tooltip reads
 * it, so a move between bars renders the tooltip and no bar.
 */
interface HoverStore {
  get: () => Hovered;
  set: (next: Hovered) => void;
  subscribe: (listener: () => void) => () => void;
}

function createHoverStore(): HoverStore {
  let value: Hovered = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

/** The tooltip of the bar under the pointer. */
function HoverTip({
  byId,
  bars,
  layout,
  hover
}: {
  byId: ReadonlyMap<string, TimeBar>;
  bars: readonly TimeBar[];
  layout: TimeLayout;
  hover: HoverStore;
}) {
  const hovered = useSyncExternalStore(hover.subscribe, hover.get);
  const bar = hovered ? byId.get(hovered.id) : undefined;
  return bar && hovered ? (
    <BarTip bar={bar} layout={layout} rect={hovered.rect} note={cteReaderNote(bar, bars)} />
  ) : null;
}

function BarTip({
  bar,
  layout,
  rect,
  note
}: {
  bar: TimeBar;
  layout: TimeLayout;
  rect: DOMRect;
  /** A CTE Scan that reads a CTE another scan ran says so. */
  note?: string | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8));
    const below = rect.bottom + 6;
    const top =
      below + box.height + 8 <= window.innerHeight ? below : Math.max(8, rect.top - 6 - box.height);
    setPos({ top, left });
  }, [rect]);
  const { node } = bar;
  const m = node.metrics;
  const share = shareOf(node);
  const own =
    layout.measure === 'time'
      ? m.selfMs === undefined
        ? undefined
        : valueText(layout, m.selfMs, node.approximate, 'words')
      : m.costSelf === undefined
        ? undefined
        : `cost ${countText(m.costSelf)}`;
  // The first line says the step and its three numbers, so a bar with a name only still tells its
  // time: "Hash Join · 0.02 ms own · 2.31 ms with the steps under it · 1%".
  const head = [
    bar.label === node.kind ? nodeTitle(node) : bar.label,
    own ? `${own} own` : undefined,
    `${valueText(layout, bar.value, bar.approximate, 'words')} with the steps under it`,
    share === undefined ? undefined : shareText(share)
  ]
    .filter(Boolean)
    .join(' · ');
  const lines = [
    m.rowsActual === undefined ? undefined : `Rows: ${countText(m.rowsActual)}`
  ].filter(Boolean);
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="fixed pointer-events-none z-tooltip px-3 py-2 text-11 leading-relaxed rounded w-[280px] bg-background-tertiary border border-border text-foreground-secondary"
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, opacity: pos ? 1 : 0 }}
      data-testid="plan-time-tip"
    >
      <div
        className="text-12 font-medium"
        style={{ color: 'var(--color-foreground)' }}
        data-testid="plan-time-tip-head"
      >
        {head}
      </div>
      {node.description && node.description !== node.kind && <div>{node.description}</div>}
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
      {note && <div data-testid="plan-time-tip-note">{note}</div>}
    </div>,
    document.body
  );
}

/**
 * The Time view: the plan as an icicle. Each step is a bar as wide as its time, or the
 * planner's cost when nothing ran, and the steps it reads from sit under it. One tab stop, as the
 * table: the arrows move between parent, child and sibling, Home goes to the root, Enter opens the
 * step's panel, `z` zooms to the step, Escape zooms out and then closes the panel, `/` opens the
 * filter. Selection, the panel, the filter and the findings are the table's.
 */
export const PlanTimeView = memo(function PlanTimeView({
  plan,
  onFocusFilter,
  after
}: {
  plan: PlanViewController;
  onFocusFilter: () => void;
  /** The step panel under the view, in the middle tier. */
  after?: React.ReactNode;
}) {
  const planLayout = plan.time;
  const { width, containerRef } = useContainerWidth(0);
  const plainBanded = planLayout?.bands.some((band) => band.label) ?? false;
  const plainBandPx = Math.max(0, width - 2 * SIDE_PX - (plainBanded ? BAND_LABEL_PX + 8 : 0));
  // A group of repeated steps is one bar where each member would be under 4 px. A
  // group holding a filter's match or the selection, or one the keyboard opened, stays open.
  const { groups, filter, rows, selectedId } = plan;
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  // biome-ignore lint/correctness/useExhaustiveDependencies: `filter` and `rows` are the two inputs `levelsOf` reads of `plan`; the whole `plan` changes on every hover of the bridge.
  const levels = useMemo(() => levelsOf(plan), [filter, rows]);
  const open = useMemo(() => {
    const out = new Set(unfolded);
    const inside = (n: PlanNode): PlanNode[] => [n, ...n.children.flatMap(inside)];
    for (const [id, group] of groups) {
      const steps = group.members.flatMap(inside);
      const shown = (n: PlanNode) => {
        const level = levels?.get(n.id);
        return level === 'match' || level === 'path';
      };
      if (steps.some((n) => n.id === selectedId || shown(n))) out.add(id);
    }
    return out;
  }, [groups, levels, unfolded, selectedId]);
  // A chain of steps with no own time is one bar, "3 steps", unless it holds
  // the selection, a filter's match, or a click or the keyboard opened it.
  const chainOpen = useMemo(() => {
    const out = new Set(unfolded);
    if (selectedId) out.add(selectedId);
    for (const [id, level] of levels ?? []) if (level === 'match' || level === 'path') out.add(id);
    return out;
  }, [unfolded, selectedId, levels]);
  const layout = useMemo(() => {
    if (!planLayout) return planLayout;
    const grouped =
      plainBandPx > 0 ? foldTimeGroups(planLayout, groups, 4 / plainBandPx, open) : planLayout;
    return foldTimeChains(grouped, chainOpen);
  }, [planLayout, groups, plainBandPx, open, chainOpen]);
  const prefix = useId();
  // The keyboard's step shows only while the tree has the focus. The active step is the plan's
  // selection, one source for the keyboard, a click and a finding's Show step.
  const [focused, setFocused] = useState(false);
  const [hover] = useState(createHoverStore);
  const findingsOf = useMemo(() => {
    const map = new Map<string, PlanFinding[]>();
    for (const finding of plan.findings) {
      if (!finding.nodeId) continue;
      map.set(finding.nodeId, [...(map.get(finding.nodeId) ?? []), finding]);
    }
    return map;
  }, [plan.findings]);
  // The layout's maps, made once for a layout, not on each hover.
  const maps = useMemo(() => {
    if (!layout) return undefined;
    const bars = layout.bands.flatMap((band) => band.bars);
    const byId = new Map(bars.map((bar) => [bar.id, bar]));
    const own = new Map(bars.map((bar) => [bar.id, ownRegionOf(bar, byId)]));
    const roots = layout.bands.map((band) => band.bars[0]).filter((bar): bar is TimeBar => !!bar);
    return { bars, byId, own, roots };
  }, [layout]);
  const { select, zoomTo } = plan;
  const onSelect = useCallback(
    (id: string) => {
      // A click opens a folded chain, as it selects its first step.
      setUnfolded((prev) => (prev.has(id) ? prev : new Set([...prev, id])));
      select(id, true);
    },
    [select]
  );
  const onZoom = useCallback(
    (id: string) => {
      if (groups.has(id)) setUnfolded((prev) => new Set([...prev, id]));
      zoomTo(id);
    },
    [zoomTo, groups]
  );
  if (!layout || !maps) return null;

  const { bars, byId, own, roots } = maps;
  const current =
    (plan.selectedId && byId.has(plan.selectedId) ? plan.selectedId : null) ?? roots[0]?.id ?? null;
  const zoomed = plan.zoomId ? byId.get(plan.zoomId) : undefined;
  const banded = layout.bands.some((band) => band.label);
  // A plan of a few bars draws them taller, so the view does not look empty.
  const barPx = barHeightOf(bars.length);
  const rowPx = barPx + GAP_PX;
  const bandPx = Math.max(0, width - 2 * SIDE_PX - (banded ? BAND_LABEL_PX + 8 : 0));
  const domId = (id: string) => `${prefix}-bar-${id}`;

  // The keyboard's step shows its tooltip, as a pointer does, so a bar too narrow for a label
  // still tells what it is.
  const tipFor = (id: string) => {
    const el = document.getElementById(domId(id));
    if (el) hover.set({ id, rect: el.getBoundingClientRect() });
  };
  const go = (id: string | null | undefined) => {
    if (!id) return;
    plan.select(id);
    requestAnimationFrame(() => {
      document.getElementById(domId(id))?.scrollIntoView?.({ block: 'nearest' });
      tipFor(id);
    });
  };
  const siblingsOf = (bar: TimeBar): string[] =>
    bar.parentId ? (byId.get(bar.parentId)?.childIds ?? [bar.id]) : roots.map((root) => root.id);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const bar = current ? byId.get(current) : undefined;
    const key = event.key;
    let handled = true;
    // Escape is the plan section's: zoom, then the panel, then the filter.
    if (key === '/') onFocusFilter();
    else if (!bar) handled = false;
    else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const list = siblingsOf(bar);
      const at = list.indexOf(bar.id) + (key === 'ArrowLeft' ? -1 : 1);
      go(list[Math.max(0, Math.min(list.length - 1, at))]);
    } else if (key === 'ArrowUp') go(bar.parentId);
    else if (key === 'ArrowDown' && groups.has(bar.id)) {
      // A folded group opens, and the keyboard goes to its first member.
      setUnfolded(new Set([...unfolded, bar.id]));
      go(groups.get(bar.id)?.members[0]?.id);
    } else if (key === 'ArrowDown' && bar.chain) {
      // A folded chain opens, and the keyboard goes to its second step.
      setUnfolded(new Set([...unfolded, bar.id]));
      go(bar.chain[1]);
    } else if (key === 'ArrowDown') go(bar.childIds[0]);
    else if (key === 'Home') go(roots[0]?.id);
    else if (key === 'Enter') plan.select(bar.id, true);
    else if (key === 'z') {
      if (groups.has(bar.id)) setUnfolded(new Set([...unfolded, bar.id]));
      plan.zoomTo(bar.id === roots[0]?.id && !zoomed ? null : bar.id);
    } else handled = false;
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const widthLine = timeWidthLine(layout, zoomed, plan.summary);
  return (
    <div className="flex flex-col min-w-0" data-testid="plan-time">
      <div className="flex flex-col gap-1 px-3 pt-1 pb-2">
        {/* In place of the caption, a key of two fills at the right; a width
            that is not the default keeps one short line at the left. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
          {widthLine && (
            <p className="text-12 min-w-0" style={SECONDARY} data-testid="plan-time-width">
              {widthLine}
            </p>
          )}
          {layout.measure === 'time' && (
            <TimeKey hot={[...plan.colors.values()].some((each) => each.heat === 'hot')} />
          )}
        </div>
        {layout.path.length > 0 && (
          <nav aria-label="Zoom path" className="flex flex-wrap items-center gap-1 text-12">
            <button
              type="button"
              className="rounded-sm hover:underline outline-none focus-visible:ring-1 focus-visible:ring-border-focus"
              style={{ color: 'var(--color-foreground)' }}
              onClick={() => plan.zoomTo(null)}
              data-testid="plan-time-whole"
            >
              Whole plan
            </button>
            {layout.path.map((bar, i) => (
              <span key={bar.id} className="flex items-center gap-1">
                <span aria-hidden style={SECONDARY}>
                  &gt;
                </span>
                <button
                  type="button"
                  className="rounded-sm hover:underline outline-none focus-visible:ring-1 focus-visible:ring-border-focus"
                  style={{ color: 'var(--color-foreground)' }}
                  aria-current={i === layout.path.length - 1 ? 'step' : undefined}
                  onClick={() => plan.zoomTo(i === 0 && layout.path.length > 1 ? null : bar.id)}
                >
                  {bar.label}
                </button>
              </span>
            ))}
          </nav>
        )}
        {layout.unmeasured.length > 0 && (
          <p className="text-12" style={SECONDARY} data-testid="plan-time-unmeasured">
            The merge part has no numbers: {layout.unmeasured.join(', ')}.
          </p>
        )}
      </div>
      <div
        ref={containerRef}
        role="tree"
        tabIndex={0}
        aria-label="Plan by time"
        aria-activedescendant={current ? domId(current) : undefined}
        onKeyDown={onKeyDown}
        onFocus={() => {
          setFocused(true);
          if (current) tipFor(current);
        }}
        onBlur={() => {
          setFocused(false);
          hover.set(null);
        }}
        className="flex flex-col gap-3 px-3 pb-3 min-w-0 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus"
        data-testid="plan-time-tree"
      >
        <TimeAxis layout={layout} banded={banded} />
        {layout.bands.map((band, b) => (
          <div key={band.label ?? b} className="flex gap-2 min-w-0">
            {band.label && (
              <div
                className="shrink-0 text-12 pt-1 truncate"
                style={{ ...SECONDARY, width: BAND_LABEL_PX }}
                title={`Shard ${band.label}`}
              >
                {band.label}
              </div>
            )}
            <div className="relative flex-1 min-w-0" style={{ height: band.rows * rowPx }}>
              {band.bars.map((bar) => (
                <Bar
                  key={bar.id}
                  bar={bar}
                  band={band.label}
                  domId={domId(bar.id)}
                  measure={layout.measure}
                  wholeMs={plan.summary.engine === 'mongodb'}
                  bandPx={bandPx}
                  selected={bar.id === plan.selectedId}
                  active={focused && bar.id === current}
                  findings={findingsOf.get(bar.id)}
                  heat={plan.colors.get(bar.id)?.heat ?? 'cool'}
                  ownStart={own.get(bar.id)?.start ?? 0}
                  ownEnd={own.get(bar.id)?.end ?? 1}
                  barPx={barPx}
                  level={levels ? (levels.get(bar.id) ?? 'rest') : null}
                  onSelect={onSelect}
                  onZoom={onZoom}
                  hover={hover}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      {after}
      <HoverTip byId={byId} bars={bars} layout={layout} hover={hover} />
    </div>
  );
});

/** The inner padding of a bar, only where the bar is wide enough to hold it. */
const PAD_PX = 6;

/**
 * One bar: its ground, its mark, and its label as it fits. Memoized with stable callbacks, so a
 * hover or a selection renders only the bars it changes.
 */
const Bar = memo(function Bar({
  bar,
  band,
  domId,
  measure,
  wholeMs,
  bandPx,
  selected,
  active,
  findings,
  heat,
  ownStart,
  ownEnd,
  barPx,
  level,
  onSelect,
  onZoom,
  hover
}: {
  bar: TimeBar;
  /** The shard of the bar's band, said by the band's root bar. */
  band: string | undefined;
  domId: string;
  /** The layout's measure: a scalar, so a new layout of the same plan keeps the memo. */
  measure: TimeLayout['measure'];
  /** The engine gives whole ms (MongoDB): an estimate of 0 reads `<1`. */
  wholeMs: boolean;
  bandPx: number;
  selected: boolean;
  active: boolean;
  findings: PlanFinding[] | undefined;
  /** The step's heat by its own share. */
  heat: Heat;
  /** The bar's own part, 0..1 of its width: after the bars under it, before its markers. */
  ownStart: number;
  ownEnd: number;
  barPx: number;
  level: 'match' | 'path' | 'rest' | null;
  onSelect: (id: string) => void;
  onZoom: (id: string) => void;
  hover: HoverStore;
}) {
  const { node } = bar;
  const m = node.metrics;
  const span = bar.x1 - bar.x0;
  const px = span * bandPx;
  const layout = { measure };
  // The name and the numbers: the numbers are the own
  // part's and show there only; the name may sit at the start over the steps under the bar. The
  // made root names the whole plan, so it says its total across its width. A label that fits
  // nowhere drops; the tooltip has it.
  const made = node.kind === MONGODB_PIPELINE;
  const mark = markOf(findings);
  const own = made
    ? valueText(layout, bar.value, bar.approximate)
    : measure === 'time'
      ? m.selfMs === undefined
        ? undefined
        : `${approxMsText(m.selfMs, node.approximate, wholeMs)} ms`
      : m.costSelf === undefined
        ? undefined
        : countText(m.costSelf);
  const share = made ? undefined : shareOf(node);
  const region = made || bar.marker ? { start: 0, end: 1 } : { start: ownStart, end: ownEnd };
  // The name always starts at the bar's start, its numbers after it when the own part is 10% of
  // the plan or more, or the bar is a leaf.
  const leaf = bar.childIds.length === 0;
  const label = barTextOf(px, region, {
    name: bar.label,
    self: own,
    share: share === undefined ? undefined : shareText(share),
    shareValue: share,
    // The made root says the whole plan's total, as a leaf says its own.
    leaf: leaf || made,
    hot: heat === 'hot',
    mark: mark !== undefined
  });
  const labelFrom = 0;
  // The label sits on the own part's fill when the bar is a leaf or its own part starts at 0.
  const onOwn = region.start === 0 && region.start < region.end;
  const markRoom = mark && px >= 40 ? 18 : 0;
  const share100 = share === undefined ? '' : `, ${shareText(share)} of the plan`;
  const shard = band && bar.parentId === null ? `Shard ${band}: ` : '';
  // The step's name with its table, alias and index, as the table says it.
  const title = bar.label === node.kind ? nodeTitle(node) : bar.label;
  const name = `${shard}${title}, ${valueText(layout, bar.value, bar.approximate, 'words')}${share100}${
    findings?.length
      ? `, ${findings.map((f) => `${FINDING_WORD[f.type]}: ${f.title}`).join('; ')}`
      : ''
  }`;
  // The filter's levels: the match at full contrast, its path quieter, the rest quietest.
  const text =
    level === 'rest'
      ? 'var(--color-foreground-tertiary)'
      : level === 'path'
        ? 'var(--color-foreground-secondary)'
        : heatLabelColor(heat, onOwn);
  // The fill carries the heat on the own part, from where the steps under the bar end; the part
  // over them stays quiet. A selected bar takes the selection ground
  // there and keeps its heat; the outline says it is selected. The filter's path and rest drop the
  // heat with their text.
  const ownFrom = Math.round(ownStart * 1000) / 10;
  const ownTo = Math.round(ownEnd * 1000) / 10;
  const ground =
    level === 'rest' || level === 'path'
      ? // A quieter ground under quieter text keeps 4.5:1: secondary text on the 14% tone gives
        // 3.93:1.
        `color-mix(in srgb, var(--color-foreground) 5%, ${PLAN_GROUND})`
      : heatBarBackground(
          heat,
          ownFrom,
          bar.depth,
          ownTo,
          selected ? 'var(--color-selection)' : undefined
        );
  // No accent line on one edge of a bar, because `guides/ui-guide.md` names it as a smell. A
  // finding is its mark before the name and the tooltip; a filter's match is its full contrast; a
  // selected bar takes a full ring.
  const edges = [selected ? 'inset 0 0 0 1px var(--color-foreground)' : ''].filter(Boolean);
  // The mark is amber in every place. On a warm or top fill it sits on a small
  // chip of the ground, where amber has 4.81:1 or more in every built-in theme; directly on the
  // top fill it has 1.13:1 to 1.88:1.
  const onFill = onOwn && heat !== 'cool' && level !== 'rest' && level !== 'path';
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: one tab stop owns the tree (aria-activedescendant), as the plan grid does.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the tree's own keydown moves between the bars and Enter opens one.
    <div
      id={domId}
      role="treeitem"
      aria-level={bar.depth + 1}
      aria-selected={selected}
      aria-label={name}
      className="absolute flex items-center gap-1 overflow-hidden rounded-sm text-11 cursor-pointer whitespace-nowrap"
      style={{
        top: bar.depth * (barPx + GAP_PX),
        left: `${bar.x0 * 100}%`,
        // A marker, a step with no measure, is 1 px at the end of its parent's span; a bar keeps
        // its padding only where its width holds it, so nothing runs past its span.
        width: bar.marker
          ? `min(1px, ${span * 100}%)`
          : `max(0px, calc(${span * 100}% - ${GAP_PX}px))`,
        paddingInline: !bar.marker && px >= 4 * PAD_PX ? PAD_PX : 0,
        height: barPx,
        background: ground,
        color: text,
        boxShadow: edges.join(', ') || undefined,
        outline: active && !selected ? '1px dashed var(--color-border-focus)' : undefined
      }}
      onClick={() => onSelect(bar.id)}
      onDoubleClick={() => onZoom(bar.id)}
      onMouseEnter={(event) =>
        hover.set({ id: bar.id, rect: event.currentTarget.getBoundingClientRect() })
      }
      onMouseLeave={() => hover.set(null)}
      data-testid={`plan-time-bar-${bar.id}`}
      data-marker={bar.marker ? 'true' : undefined}
      data-heat={heat === 'cool' || level === 'rest' || level === 'path' ? undefined : heat}
    >
      {(label || markRoom > 0) && (
        <span
          aria-hidden
          className="flex items-center gap-1 min-w-0 overflow-hidden"
          // A label on the top level is the ground colour, so it never leaves its own fill, where
          // it would sit on the quiet track at 1.1:1; the tiers choose a text that fits, and this
          // holds when a font measures wider than the estimate.
          style={{
            marginLeft: `${labelFrom * 100}%`,
            ...(heat === 'hot' && onOwn && region.end < 1
              ? { maxWidth: `${region.end * 100}%` }
              : {})
          }}
          data-own-fill={heat === 'hot' && onOwn && region.end < 1 ? 'true' : undefined}
          data-testid="plan-time-label"
          data-label-from={labelFrom.toFixed(3)}
        >
          {mark && markRoom > 0 && (
            <span
              className="flex shrink-0 rounded-sm"
              style={onFill ? { backgroundColor: PLAN_GROUND, padding: 1 } : undefined}
              data-on-fill={onFill ? 'true' : undefined}
            >
              <FindingMark type={mark.type} size={12} decorative />
            </span>
          )}
          {label && <span>{label}</span>}
        </span>
      )}
    </div>
  );
});
