/**
 * The Time view's folds, pure: a group of repeated steps too narrow
 * to draw is one bar, and a chain of steps with no own time is one bar, "3 steps". Split out of
 * `planTime.ts`, which holds the layout they fold.
 */
import type { PlanNode } from '@shared/providers/plan/planModel';
import { rowsOf, type TimeBar, type TimeLayout } from './planTime';

/** The group rows of the table, as the Time view reads them. */
interface TimeGroup {
  node: PlanNode;
  members: readonly PlanNode[];
}

/**
 * The Time view with each group of repeated steps as one bar when every member is narrower than
 * `minSpan` of the band (4 px), else with its members. The members must sit side by side under
 * their parent; the group bar spans them, and their subtrees go with them. A group in `open`
 * stays unfolded: one with a filter's match or the selection, or one the keyboard opened.
 */
export function foldTimeGroups(
  layout: TimeLayout,
  groups: ReadonlyMap<string, TimeGroup>,
  minSpan: number,
  open: ReadonlySet<string> = new Set()
): TimeLayout {
  if (groups.size === 0) return layout;
  const bands = layout.bands.map((band) => {
    let bars = band.bars;
    for (const [id, group] of groups) {
      if (open.has(id)) continue;
      const byId = new Map(bars.map((bar) => [bar.id, bar]));
      const members = group.members.flatMap((member) => byId.get(member.id) ?? []);
      if (members.length !== group.members.length || members.length === 0) continue;
      if (members.some((bar) => bar.x1 - bar.x0 >= minSpan)) continue;
      const parent = members[0]?.parentId ? byId.get(members[0].parentId) : undefined;
      if (!parent) continue;
      const ids = new Set(members.map((bar) => bar.id));
      const at = parent.childIds.findIndex((child) => ids.has(child));
      const run = parent.childIds.slice(at, at + members.length);
      // Only a run of members side by side folds: a kept sibling between them stays drawn.
      if (at < 0 || !run.every((child) => ids.has(child))) continue;
      const gone = new Set<string>();
      const drop = (barId: string) => {
        gone.add(barId);
        for (const child of byId.get(barId)?.childIds ?? []) drop(child);
      };
      for (const bar of members) drop(bar.id);
      const first = members[0] as TimeBar;
      const folded: TimeBar = {
        id,
        node: group.node,
        depth: first.depth,
        x0: Math.min(...members.map((bar) => bar.x0)),
        x1: Math.max(...members.map((bar) => bar.x1)),
        value: members.reduce((sum, bar) => sum + bar.value, 0),
        approximate: members.some((bar) => bar.approximate),
        parentId: parent.id,
        childIds: [],
        // "28 partitions", from the group row's words.
        label:
          group.node.relation?.replace(/ of .*$/, '') ?? `${group.node.kind} ×${members.length}`
      };
      const childIds = [
        ...parent.childIds.slice(0, at),
        id,
        ...parent.childIds.slice(at + members.length)
      ];
      bars = bars.flatMap((bar) => {
        if (bar.id === parent.id) return [{ ...bar, childIds }];
        if (gone.has(bar.id)) return bar.id === first.id ? [folded] : [];
        return [bar];
      });
    }
    return { ...band, bars, rows: rowsOf(bars) };
  });
  return { ...layout, bands };
}

/** A chain's steps keep their own time under this share of the bar: none, as the plan rounds it. */
const CHAIN_OWN = 0.005;

/**
 * The Time view with each chain of steps that are one step wide each and have no own time folded
 * into one bar, "3 steps": ClickHouse's Expression chains would take a row each and
 * say nothing. A chain is two steps or more, each with one child as wide as itself. The folded
 * bar keeps the first step's id, so a click selects that step, and takes the last step's children;
 * the rows under it move up. A chain in `open` stays unfolded.
 */
export function foldTimeChains(
  layout: TimeLayout,
  open: ReadonlySet<string> = new Set()
): TimeLayout {
  const bands = layout.bands.map((band) => {
    const byId = new Map(band.bars.map((bar) => [bar.id, bar]));
    const passes = (bar: TimeBar) => {
      if (bar.childIds.length !== 1 || bar.marker) return false;
      const child = byId.get(bar.childIds[0] as string);
      const span = bar.x1 - bar.x0;
      return (
        child !== undefined &&
        !child.marker &&
        span > 0 &&
        child.x1 - child.x0 >= span * (1 - CHAIN_OWN)
      );
    };
    const fold = new Map<string, string[]>();
    const inChain = new Set<string>();
    for (const bar of band.bars) {
      if (inChain.has(bar.id) || !passes(bar)) continue;
      const parent = bar.parentId ? byId.get(bar.parentId) : undefined;
      if (parent && passes(parent)) continue;
      const chain = [bar.id];
      let at = byId.get(bar.childIds[0] as string);
      while (at && passes(at)) {
        chain.push(at.id);
        at = byId.get(at.childIds[0] as string);
      }
      if (chain.length < 2 || open.has(bar.id)) continue;
      fold.set(bar.id, chain);
      for (const id of chain) inChain.add(id);
    }
    if (fold.size === 0) return band;
    // The rows each bar moves up: the chains above it, less one row for each.
    const lift = new Map<string, number>();
    const liftOf = (bar: TimeBar): number => {
      const known = lift.get(bar.id);
      if (known !== undefined) return known;
      const parent = bar.parentId ? byId.get(bar.parentId) : undefined;
      let up = parent ? liftOf(parent) : 0;
      const chainAbove = parent
        ? [...fold.values()].find((c) => c[c.length - 1] === parent.id)
        : undefined;
      if (chainAbove) up += chainAbove.length - 1;
      lift.set(bar.id, up);
      return up;
    };
    const bars = band.bars.flatMap((bar): TimeBar[] => {
      const chain = fold.get(bar.id);
      if (chain) {
        const last = byId.get(chain[chain.length - 1] as string) as TimeBar;
        return [
          {
            ...bar,
            depth: bar.depth - liftOf(bar),
            childIds: last.childIds,
            label: `${chain.length} steps`,
            chain
          }
        ];
      }
      if (inChain.has(bar.id)) return [];
      const parent = bar.parentId ? byId.get(bar.parentId) : undefined;
      const head = parent
        ? [...fold.entries()].find(([, c]) => c[c.length - 1] === parent.id)
        : undefined;
      return [
        {
          ...bar,
          depth: bar.depth - liftOf(bar),
          ...(head ? { parentId: head[0] } : {})
        }
      ];
    });
    return { ...band, bars, rows: rowsOf(bars) };
  });
  return { ...layout, bands };
}
