/**
 * `layoutMap()`: where each collection box goes. Loaded with a dynamic `import()`, because a layout
 * is needed only once a map shows (`.wiki/decisions/boot-critical-path.md`). A layered layout, left
 * to right in the direction references point, so an arrow always reads from the referencing
 * collection to the referenced one. The canvas and the exported image share it.
 *
 * 1. Groups: collections connected by references form a group, laid out on its own; one layering
 *    for the whole database made a few columns thousands of pixels tall.
 * 2. Layers: cycles are broken by dropping depth-first back edges; each collection takes the
 *    longest path from one nothing references, and a pure referencer moves right next to its
 *    nearest target.
 * 3. Order: four barycentre sweeps keep crossings low.
 * 4. Columns: a layer taller than `COLUMN_CAP` wraps into side-by-side columns.
 * 5. Coordinates: each column stacks its boxes, then shifts to sit level with what it connects to.
 * 6. Packing: groups go into rows, largest first, as wide as a landscape page.
 */

import { type BoxPosition, MAP_GEOMETRY } from './mapGeometry';

export type LayoutInput = {
  boxes: readonly { name: string; height: number }[];
  /** Source → target, one per pair. A self-reference is kept only for the room its loop needs. */
  edges: readonly { source: string; target: string }[];
};

export type MapLayout = {
  positions: Record<string, BoxPosition>;
  width: number;
  height: number;
};

/** A layer wraps into another column past this height, unless one box is taller on its own. */
export const COLUMN_CAP = 1320;
/** The gap between two columns of one wrapped layer. Less than between layers, so they read as one. */
const WRAP_GAP = 32;
/** Room on the right of a box for its self-reference loop. */
const LOOP_ROOM = 40;
/** The shape the packing aims for: this much wider than tall. */
const ASPECT = 1.6;

type Edge = { source: string; target: string };
type Group = {
  names: string[];
  positions: Record<string, BoxPosition>;
  width: number;
  height: number;
};

/** The groups of collections joined by references, each sorted, in the order of their first name. */
function groupsOf(names: readonly string[], pairs: readonly Edge[]): string[][] {
  const parent = new Map(names.map((n) => [n, n]));
  const find = (n: string): string => {
    let root = n;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    parent.set(n, root);
    return root;
  };
  for (const e of pairs) {
    const a = find(e.source);
    const b = find(e.target);
    // biome-ignore lint/complexity/useMathMinMax: `a` and `b` are collection NAMES, compared as strings. The rule's fix, `Math.max(a, b)`, turns them into NaN.
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
  }
  const byRoot = new Map<string, string[]>();
  for (const name of names) {
    const root = find(name);
    byRoot.set(root, [...(byRoot.get(root) ?? []), name]);
  }
  return [...byRoot.values()]
    .map((g) => g.sort())
    .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
}

/** Layers 2-5 for one group, at the origin. */
function layoutGroup(
  names: readonly string[],
  pairs: readonly Edge[],
  heightOf: ReadonlyMap<string, number>,
  loops: ReadonlySet<string>
): Group {
  const g = MAP_GEOMETRY;

  // 2. Break cycles, then layer.
  const out = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const e of pairs) out.get(e.source)?.push(e.target);
  const state = new Map<string, 'open' | 'done'>();
  const dag: Edge[] = [];
  const visit = (node: string) => {
    state.set(node, 'open');
    for (const next of out.get(node) ?? []) {
      const s = state.get(next);
      if (s === 'open') continue; // a back edge closes a cycle; the layering ignores it
      dag.push({ source: node, target: next });
      if (!s) visit(next);
    }
    state.set(node, 'done');
  };
  for (const name of names) if (!state.has(name)) visit(name);

  const preds = new Map<string, string[]>(names.map((n) => [n, []]));
  const succs = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const e of dag) {
    preds.get(e.target)?.push(e.source);
    succs.get(e.source)?.push(e.target);
  }
  const order: string[] = [];
  const seen = new Set<string>();
  const topo = (node: string) => {
    if (seen.has(node)) return;
    seen.add(node);
    for (const p of preds.get(node) ?? []) topo(p);
    order.push(node);
  };
  for (const name of names) topo(name);
  const layer = new Map<string, number>();
  for (const node of order) {
    const ps = preds.get(node) ?? [];
    layer.set(node, ps.length === 0 ? 0 : Math.max(...ps.map((p) => (layer.get(p) ?? 0) + 1)));
  }
  // Pull a collection right, to just left of its nearest target.
  for (const node of [...order].reverse()) {
    const ss = succs.get(node) ?? [];
    if (ss.length === 0) continue;
    const nearest = Math.min(...ss.map((s) => layer.get(s) ?? 0)) - 1;
    if (nearest > (layer.get(node) ?? 0)) layer.set(node, nearest);
  }

  // 3. Order within each layer.
  const layerCount = Math.max(0, ...layer.values()) + 1;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const name of names) layers[layer.get(name) ?? 0]?.push(name);
  const neighbours = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const e of pairs) {
    neighbours.get(e.source)?.push(e.target);
    neighbours.get(e.target)?.push(e.source);
  }
  const indexIn = () => {
    const index = new Map<string, number>();
    for (const l of layers) {
      l.forEach((name, i) => {
        index.set(name, i);
      });
    }
    return index;
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    const index = indexIn();
    const range = sweep % 2 === 0 ? layers.keys() : [...layers.keys()].reverse().values();
    for (const i of range) {
      const current = layers[i];
      if (!current) continue;
      const adjacent = sweep % 2 === 0 ? i - 1 : i + 1;
      const barycentre = (name: string) => {
        const ns = (neighbours.get(name) ?? []).filter((n) => layer.get(n) === adjacent);
        if (ns.length === 0) return index.get(name) ?? 0;
        return ns.reduce((sum, n) => sum + (index.get(n) ?? 0), 0) / ns.length;
      };
      const weights = new Map(current.map((name) => [name, barycentre(name)]));
      current.sort((a, b) => (weights.get(a) ?? 0) - (weights.get(b) ?? 0) || a.localeCompare(b));
    }
  }

  // 4. Wrap a tall layer into columns, filling each one top to bottom in the layer's order.
  const tallest = Math.max(0, ...names.map((n) => heightOf.get(n) ?? 0));
  const cap = Math.max(COLUMN_CAP, tallest);
  const columns: { layer: number; names: string[] }[] = [];
  layers.forEach((l, i) => {
    let column: string[] = [];
    let height = 0;
    for (const name of l) {
      const h = heightOf.get(name) ?? 0;
      if (column.length > 0 && height + g.rowGap + h > cap) {
        columns.push({ layer: i, names: column });
        column = [];
        height = 0;
      }
      height += (column.length > 0 ? g.rowGap : 0) + h;
      column.push(name);
    }
    if (column.length > 0) columns.push({ layer: i, names: column });
  });

  // 5. Coordinates.
  const positions: Record<string, BoxPosition> = {};
  const columnOf = new Map<string, number>();
  let x = 0;
  columns.forEach((column, i) => {
    const previous = columns[i - 1];
    if (previous) x += g.boxWidth + (previous.layer === column.layer ? WRAP_GAP : g.columnGap);
    let y = 0;
    for (const name of column.names) {
      const height = heightOf.get(name) ?? 0;
      positions[name] = { x, y, width: g.boxWidth, height };
      columnOf.set(name, i);
      y += height + g.rowGap;
    }
  });
  const columnHeight = columns.map(
    (c) =>
      c.names.reduce((sum, name) => sum + (heightOf.get(name) ?? 0), 0) +
      Math.max(0, c.names.length - 1) * g.rowGap
  );
  // Level each column with the boxes it connects to, the tallest column first.
  const placed = new Set<number>();
  const byHeight = [...columns.keys()].sort(
    (a, b) => (columnHeight[b] ?? 0) - (columnHeight[a] ?? 0) || a - b
  );
  for (const i of byHeight) {
    const column = columns[i]?.names ?? [];
    if (placed.size > 0 && column.length > 0) {
      const anchors = column.flatMap((name) =>
        (neighbours.get(name) ?? [])
          .filter((n) => placed.has(columnOf.get(n) ?? -1))
          .map((n) => {
            const p = positions[n];
            return p ? p.y + p.height / 2 : 0;
          })
      );
      if (anchors.length > 0) {
        const want = anchors.reduce((sum, v) => sum + v, 0) / anchors.length;
        const top = positions[column[0] ?? '']?.y ?? 0;
        const have = top + (columnHeight[i] ?? 0) / 2;
        const shift = Math.max(-top, want - have);
        for (const name of column) {
          const p = positions[name];
          if (p) p.y += shift;
        }
      }
    }
    placed.add(i);
  }

  let width = 0;
  let height = 0;
  for (const [name, p] of Object.entries(positions)) {
    width = Math.max(width, p.x + p.width + (loops.has(name) ? LOOP_ROOM : 0));
    height = Math.max(height, p.y + p.height);
  }
  return { names: [...names], positions, width, height };
}

/**
 * 6. Rows of groups, the largest first. Each candidate row width is the width of the k widest
 * groups side by side; the one whose result is closest to `ASPECT` wins, and the smaller area
 * breaks a tie. A single width from the total area misses, because groups do not divide evenly
 * into rows: twelve pairs came out taller than wide.
 */
function pack(groups: Group[]): MapLayout {
  const gap = MAP_GEOMETRY.columnGap;
  const sorted = [...groups].sort(
    (a, b) =>
      b.height - a.height || b.width - a.width || (a.names[0] ?? '').localeCompare(b.names[0] ?? '')
  );
  const widest = sorted.map((group) => group.width).sort((a, b) => b - a);
  let best: MapLayout | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let rowWidth = 0;
  for (const [k, width] of widest.entries()) {
    rowWidth += width + (k > 0 ? gap : 0);
    const candidate = shelves(sorted, rowWidth);
    const score = Math.abs(Math.log(candidate.width / candidate.height / ASPECT));
    const area = candidate.width * candidate.height;
    if (
      !best ||
      score < bestScore - 1e-9 ||
      (Math.abs(score - bestScore) <= 1e-9 && area < best.width * best.height)
    ) {
      best = candidate;
      bestScore = score;
    }
  }
  return best ?? { positions: {}, width: 0, height: 0 };
}

/** The groups in rows no wider than `rowWidth`, in their order. */
function shelves(sorted: readonly Group[], rowWidth: number): MapLayout {
  const g = MAP_GEOMETRY;
  const gap = g.columnGap;
  const positions: Record<string, BoxPosition> = {};
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const group of sorted) {
    if (x > 0 && x + group.width > rowWidth) {
      x = 0;
      y += rowHeight + gap;
      rowHeight = 0;
    }
    for (const [name, p] of Object.entries(group.positions)) {
      positions[name] = { ...p, x: g.margin + x + p.x, y: g.margin + y + p.y };
    }
    x += group.width + gap;
    rowHeight = Math.max(rowHeight, group.height);
  }

  let width = 0;
  let height = 0;
  for (const group of sorted) {
    for (const name of group.names) {
      const p = positions[name];
      if (!p) continue;
      width = Math.max(width, p.x + p.width);
      height = Math.max(height, p.y + p.height);
    }
  }
  // Room on the right for a self-reference loop at the far edge.
  return { positions, width: width + g.margin + LOOP_ROOM, height: height + g.margin };
}

export function layoutMap({ boxes, edges }: LayoutInput): MapLayout {
  const names = [...new Set(boxes.map((b) => b.name))].sort();
  const heightOf = new Map(boxes.map((b) => [b.name, b.height]));
  const known = new Set(names);
  const pairs = edges.filter(
    (e) => e.source !== e.target && known.has(e.source) && known.has(e.target)
  );
  const loops = new Set(edges.filter((e) => e.source === e.target).map((e) => e.source));
  const groups = groupsOf(names, pairs).map((group) => {
    const members = new Set(group);
    return layoutGroup(
      group,
      pairs.filter((e) => members.has(e.source)),
      heightOf,
      loops
    );
  });
  return pack(groups);
}
