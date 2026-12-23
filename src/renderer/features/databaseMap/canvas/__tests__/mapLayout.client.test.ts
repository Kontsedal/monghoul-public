import { MAP_GEOMETRY } from '@renderer/features/databaseMap/canvas/mapGeometry';
import { COLUMN_CAP, layoutMap } from '@renderer/features/databaseMap/canvas/mapLayout';
import { describe, expect, it } from 'vitest';

const box = (name: string, height = 120) => ({ name, height });

function overlaps(layout: ReturnType<typeof layoutMap>): string[] {
  const entries = Object.entries(layout.positions);
  const out: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [an, a] = entries[i] ?? ['', { x: 0, y: 0, width: 0, height: 0 }];
      const [bn, b] = entries[j] ?? ['', { x: 0, y: 0, width: 0, height: 0 }];
      const apart =
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y;
      if (!apart) out.push(`${an} × ${bn}`);
    }
  }
  return out;
}

describe('layoutMap', () => {
  it('draws a collection left of the collections it references', () => {
    const layout = layoutMap({
      boxes: [box('orders'), box('customers'), box('products'), box('categories')],
      edges: [
        { source: 'orders', target: 'customers' },
        { source: 'orders', target: 'products' },
        { source: 'products', target: 'categories' }
      ]
    });
    const x = (name: string) => layout.positions[name]?.x ?? Number.NaN;
    expect(x('orders')).toBeLessThan(x('customers'));
    expect(x('orders')).toBeLessThan(x('products'));
    expect(x('products')).toBeLessThan(x('categories'));
    expect(overlaps(layout)).toEqual([]);
  });

  it('packs separate groups into rows rather than one tall column', () => {
    const boxes = Array.from({ length: 24 }, (_, i) => box(`c${String(i).padStart(2, '0')}`));
    const edges = Array.from({ length: 12 }, (_, i) => ({
      source: `c${String(2 * i).padStart(2, '0')}`,
      target: `c${String(2 * i + 1).padStart(2, '0')}`
    }));
    const layout = layoutMap({ boxes, edges });
    expect(layout.height).toBeLessThan(layout.width);
    expect(overlaps(layout)).toEqual([]);
    // Each pair still reads left to right.
    for (const e of edges) {
      expect(layout.positions[e.source]?.x).toBeLessThan(layout.positions[e.target]?.x ?? 0);
    }
  });

  it('wraps the forty collections that reference one hub into several columns', () => {
    const sources = Array.from({ length: 40 }, (_, i) =>
      box(`s${String(i).padStart(2, '0')}`, 200)
    );
    const layout = layoutMap({
      boxes: [...sources, box('users', 200)],
      edges: sources.map((s) => ({ source: s.name, target: 'users' }))
    });
    expect(layout.height).toBeLessThanOrEqual(COLUMN_CAP + 2 * MAP_GEOMETRY.margin);
    expect(overlaps(layout)).toEqual([]);
    const hub = layout.positions['users']?.x ?? 0;
    for (const s of sources) expect(layout.positions[s.name]?.x).toBeLessThan(hub);
  });

  it('gives the same layout whatever order the boxes arrive in', () => {
    const boxes = [box('a'), box('b'), box('c'), box('d'), box('e')];
    const edges = [
      { source: 'a', target: 'b' },
      { source: 'c', target: 'b' },
      { source: 'd', target: 'e' }
    ];
    expect(layoutMap({ boxes: [...boxes].reverse(), edges })).toEqual(layoutMap({ boxes, edges }));
  });

  it('leaves room for a self-reference loop and survives a cycle', () => {
    const layout = layoutMap({
      boxes: [box('employees'), box('a'), box('b')],
      edges: [
        { source: 'employees', target: 'employees' },
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' }
      ]
    });
    expect(overlaps(layout)).toEqual([]);
    const e = layout.positions['employees'];
    expect(e && e.x + e.width + 40).toBeLessThanOrEqual(layout.width);
  });
});
