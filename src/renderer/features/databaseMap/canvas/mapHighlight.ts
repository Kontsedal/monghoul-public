/**
 * What a selection or a pointer lights up on the map, as one pure function the canvas draws from.
 *
 * The rule is focus and context. A selected collection keeps itself and its neighbours at full
 * strength and dims the rest; a selected reference keeps its two ends. Nothing moves: the layout
 * and the camera stay where they are, so a click does not redraw the whole map around the
 * collection clicked. A pointer over a box or a line only
 * emphasises lines, so moving the mouse never dims anything.
 */
import type { DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import type { MapSelection } from '../databaseMap.types';

/** What the pointer is over: a collection box or a reference line. */
export type MapHover = { kind: 'box'; name: string } | { kind: 'edge'; id: string } | null;

export type BoxTone = 'selected' | 'related' | 'normal' | 'dim';
export type EdgeTone = 'selected' | 'strong' | 'normal' | 'dim';

export type MapHighlight = {
  box: (name: string) => BoxTone;
  edge: (id: string) => EdgeTone;
  /** The field rows to mark in a box: the two ends of the selected reference. */
  rows: (name: string) => readonly string[];
};

const NO_ROWS: readonly string[] = [];

export function mapHighlight(
  shown: readonly DatabaseMapRelationship[],
  selection: MapSelection,
  selectedRelationship: DatabaseMapRelationship | null,
  hover: MapHover
): MapHighlight {
  const touches = (r: DatabaseMapRelationship, name: string) =>
    r.source.collection === name || r.target.collection === name;

  let selectedBox: string | null = null;
  let selectedEdge: string | null = null;
  let lit: Set<string> | null = null;
  const strong = new Set<string>();
  const rows = new Map<string, string[]>();

  if (selectedRelationship) {
    selectedEdge = selectedRelationship.id;
    lit = new Set([selectedRelationship.source.collection, selectedRelationship.target.collection]);
    const mark = (name: string, path: string) => rows.set(name, [...(rows.get(name) ?? []), path]);
    mark(selectedRelationship.source.collection, selectedRelationship.source.path);
    mark(selectedRelationship.target.collection, selectedRelationship.target.path);
  } else if (selection?.kind === 'collection') {
    selectedBox = selection.name;
    lit = new Set([selection.name]);
    for (const r of shown) {
      if (!touches(r, selection.name)) continue;
      strong.add(r.id);
      lit.add(r.source.collection);
      lit.add(r.target.collection);
    }
    // A collection with no reference on the map dims nothing: there is no context to keep.
    if (lit.size === 1 && !shown.some((r) => touches(r, selection.name))) lit = null;
  }

  if (hover?.kind === 'box') {
    for (const r of shown) if (touches(r, hover.name)) strong.add(r.id);
  } else if (hover?.kind === 'edge') {
    strong.add(hover.id);
  }

  const edgeEnds = new Map(shown.map((r) => [r.id, r]));
  return {
    box: (name) => {
      if (name === selectedBox) return 'selected';
      if (!lit) return 'normal';
      return lit.has(name) ? 'related' : 'dim';
    },
    edge: (id) => {
      if (id === selectedEdge) return 'selected';
      if (strong.has(id)) return 'strong';
      if (!lit) return 'normal';
      const r = edgeEnds.get(id);
      // A line stays at full strength only when both its ends do.
      return r && lit.has(r.source.collection) && lit.has(r.target.collection) ? 'normal' : 'dim';
    },
    rows: (name) => rows.get(name) ?? NO_ROWS
  };
}
