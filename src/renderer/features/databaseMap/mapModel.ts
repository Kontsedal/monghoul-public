/**
 * The Database Map tab's pure model: which relationships show, what each collection box lists,
 * the collection rail, and the marks on a field. Everything here is a function of the
 * `databaseMap.get` answer and the tab's own choices, so the controller stays about state and a
 * test can build any map without a DOM.
 */

import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapField,
  DatabaseMapFinding,
  DatabaseMapRelationship,
  FindingKind
} from '@shared/databaseMap/databaseMap';

/** What a relationship shows as. A verdict outranks what the scan measured. */
export type ShownTier = 'confirmed' | 'verified' | 'likely' | 'possible' | 'dismissed';

/** The Show menu. `default` is Verified and Likely, which is what the map opens with. */
export type ShowFilter = 'default' | 'possible' | 'dismissed';

/** Keys shows `_id` and the reference fields only. All fields is the whole stored schema. */
export type FieldsMode = 'all' | 'keys';

export function shownTier(relationship: DatabaseMapRelationship): ShownTier {
  if (relationship.verdict === 'dismissed') return 'dismissed';
  if (relationship.verdict === 'confirmed') return 'confirmed';
  // An assistant's relationship is Likely until a person confirms it.
  if (relationship.origin === 'mcp' && relationship.tier === 'verified') return 'likely';
  return relationship.tier;
}

/** The relationships the map draws for a Show choice. */
export function visibleRelationships(
  relationships: readonly DatabaseMapRelationship[],
  show: ShowFilter
): DatabaseMapRelationship[] {
  return relationships.filter((relationship) => {
    const tier = shownTier(relationship);
    if (show === 'dismissed') return tier === 'dismissed';
    if (tier === 'dismissed') return false;
    return show === 'possible' || tier !== 'possible';
  });
}

/** Drawn solid: a check or a person stands behind it. Dashed otherwise. */
export const isSolid = (tier: ShownTier): boolean => tier === 'confirmed' || tier === 'verified';

export const TIER_LABEL: Record<ShownTier, string> = {
  confirmed: 'Confirmed',
  verified: 'Verified',
  likely: 'Likely',
  possible: 'Possible',
  dismissed: 'Dismissed'
};

/**
 * A finding a field row marks with the warning triangle: one about that field. The Findings view
 * lists these with an action each; the map only marks where they are.
 */
export type FieldFinding = FindingKind;

const fieldKey = (collection: string, path: string) => `${collection}\u0000${path}`;

/**
 * The findings of each `collection` + `path`, from the sidecar's list, so a box's triangle and the
 * Findings view agree. A hidden finding marks nothing.
 */
export function fieldFindings(
  findings: readonly DatabaseMapFinding[]
): Map<string, FieldFinding[]> {
  const out = new Map<string, FieldFinding[]>();
  for (const finding of findings) {
    if (finding.hidden || !finding.path) continue;
    const key = fieldKey(finding.collection, finding.path);
    const list = out.get(key) ?? [];
    if (!list.includes(finding.kind)) list.push(finding.kind);
    out.set(key, list);
  }
  return out;
}

/** One row of a collection box. */
export type MapRow = {
  path: string;
  /** What the row prints: the leaf, when the row sits under its array or object. */
  label: string;
  depth: number;
  type: string;
  optional: boolean;
  /** The relationship this field is the source of, when one shows. */
  relationshipId?: string;
  /** Another collection's relationship points at this field. */
  isTarget: boolean;
  findings: FieldFinding[];
};

export type MapBox = {
  name: string;
  documents?: number;
  rows: MapRow[];
  /** Rows not shown: "+N more fields". 0 when the box is expanded or short. */
  hidden: number;
  /** Expanded past its nine rows, so it offers "Fewer fields". */
  collapsible: boolean;
  /** No stored schema yet, so the box has only what the relationships name. */
  noSchema: boolean;
};

/** A box shows nine rows and a "+N more" row, unless ten or fewer would fit anyway. */
export const BOX_ROWS = 9;

/** `_id` first, then the reference fields, then the rest, each nested field under its parent. */
function orderFields(
  fields: readonly DatabaseMapField[],
  important: Set<string>
): DatabaseMapField[] {
  const topOf = (path: string) => path.split('.')[0] ?? path;
  const importantTops = new Set([...important].map(topOf));
  const rank = (field: DatabaseMapField) => {
    const top = topOf(field.path);
    if (top === '_id') return 0;
    return importantTops.has(top) ? 1 : 2;
  };
  // A stable sort by the top-level field's rank keeps each nested field under its parent.
  return fields
    .map((field, index) => ({ field, index }))
    .sort((a, b) => rank(a.field) - rank(b.field) || a.index - b.index)
    .map(({ field }) => field);
}

export function buildBoxes(
  map: DatabaseMap,
  shown: readonly DatabaseMapRelationship[],
  mode: FieldsMode,
  expanded: ReadonlySet<string>,
  only?: ReadonlySet<string>
): MapBox[] {
  const findings = fieldFindings(map.findings);
  const sources = new Map<string, string>();
  const targets = new Set<string>();
  for (const relationship of shown) {
    sources.set(
      fieldKey(relationship.source.collection, relationship.source.path),
      relationship.id
    );
    targets.add(fieldKey(relationship.target.collection, relationship.target.path));
  }
  const onMap = new Set<string>();
  for (const relationship of shown) {
    onMap.add(relationship.source.collection);
    onMap.add(relationship.target.collection);
  }

  const boxes: MapBox[] = [];
  for (const collection of map.collections) {
    if (!onMap.has(collection.name)) continue;
    if (only && !only.has(collection.name)) continue;
    const name = collection.name;
    const named = new Set<string>();
    for (const relationship of shown) {
      if (relationship.source.collection === name) named.add(relationship.source.path);
      if (relationship.target.collection === name) named.add(relationship.target.path);
    }
    let fields: DatabaseMapField[] = collection.fields;
    // A box with no stored schema still shows the fields its relationships name.
    const known = new Set(fields.map((f) => f.path));
    const missing = [...named].filter((path) => !known.has(path));
    if (missing.length > 0 || fields.length === 0) {
      fields = [
        ...fields,
        ...['_id', ...missing]
          .filter((path) => !known.has(path))
          .filter((path, index, all) => all.indexOf(path) === index)
          .map((path) => ({ path, depth: 0, type: '', optional: false }))
      ];
    }
    const ordered = orderFields(fields, named);
    const keysOnly = ordered.filter((field) => field.path === '_id' || named.has(field.path));
    const pool = mode === 'keys' ? keysOnly : ordered;
    const whole = expanded.has(name) || pool.length <= BOX_ROWS + 1;
    const visible = whole ? pool : pool.slice(0, BOX_ROWS);
    boxes.push({
      name,
      ...(collection.documents !== undefined ? { documents: collection.documents } : {}),
      noSchema: collection.fields.length === 0,
      hidden: whole ? 0 : pool.length - BOX_ROWS,
      collapsible: expanded.has(name) && pool.length > BOX_ROWS + 1,
      rows: visible.map((field) => {
        const key = fieldKey(name, field.path);
        const nested = mode === 'all' && field.depth > 0;
        const relationshipId = sources.get(key);
        return {
          path: field.path,
          label: nested ? field.path.split('.').slice(field.depth).join('.') : field.path,
          depth: mode === 'all' ? field.depth : 0,
          type: field.type,
          optional: field.optional,
          ...(relationshipId ? { relationshipId } : {}),
          isTarget: targets.has(key),
          findings: findings.get(key) ?? []
        };
      })
    });
  }
  return boxes;
}

export type RailEntry = {
  name: string;
  references: number;
  documents?: number;
  /** Where the collection stands in the last scan, so a running one shows its progress here. */
  status: DatabaseMapCollection['status'];
};

/** Connected collections with their reference count, and the rest. Both filtered by name. */
export function buildRail(
  collections: readonly DatabaseMapCollection[],
  shown: readonly DatabaseMapRelationship[],
  filter: string
): { connected: RailEntry[]; notConnected: RailEntry[] } {
  const counts = new Map<string, number>();
  for (const relationship of shown) {
    counts.set(
      relationship.source.collection,
      (counts.get(relationship.source.collection) ?? 0) + 1
    );
    if (relationship.target.collection !== relationship.source.collection) {
      counts.set(
        relationship.target.collection,
        (counts.get(relationship.target.collection) ?? 0) + 1
      );
    }
  }
  const needle = filter.trim().toLowerCase();
  const connected: RailEntry[] = [];
  const notConnected: RailEntry[] = [];
  for (const collection of collections) {
    if (needle && !collection.name.toLowerCase().includes(needle)) continue;
    const entry: RailEntry = {
      name: collection.name,
      references: counts.get(collection.name) ?? 0,
      status: collection.status,
      ...(collection.documents !== undefined ? { documents: collection.documents } : {})
    };
    (entry.references > 0 ? connected : notConnected).push(entry);
  }
  return { connected, notConnected };
}

/** A collection and every collection within `hops` of it, both directions. */
export function neighbourhood(
  shown: readonly DatabaseMapRelationship[],
  collection: string,
  hops: number
): Set<string> {
  const names = new Set([collection]);
  let frontier = new Set([collection]);
  for (let hop = 0; hop < hops; hop++) {
    const next = new Set<string>();
    for (const r of shown) {
      if (frontier.has(r.source.collection) && !names.has(r.target.collection))
        next.add(r.target.collection);
      if (frontier.has(r.target.collection) && !names.has(r.source.collection))
        next.add(r.source.collection);
    }
    for (const name of next) names.add(name);
    frontier = next;
  }
  return names;
}
