/**
 * The Findings view's list, built when the map is read: from the last scan's observations of each
 * collection and from the relationships as they stand now, so a verdict changes it at once.
 *
 * A finding's `id` is its kind, collection and field. It stays the same across scans, so a
 * finding a person hid stays hidden until it goes away and comes back.
 */

import type {
  DatabaseMapCollection,
  DatabaseMapFinding,
  DatabaseMapRelationship
} from '@shared/databaseMap/databaseMap';
import { FINDING_GROUP, FINDING_KINDS } from '@shared/databaseMap/databaseMapFindings';
import { nameCandidates } from './nameMatching';
import type { CollectionFacts } from './scan/scanRunner';

/** A finding before it knows whether it is hidden. Distributes over the union of kinds. */
type NewFinding = DatabaseMapFinding extends infer F
  ? F extends DatabaseMapFinding
    ? Omit<F, 'hidden'>
    : never
  : never;

/** A relationship the map draws by default: not dismissed, and not only Possible. */
function drawn(r: DatabaseMapRelationship): boolean {
  return r.verdict !== 'dismissed' && (r.verdict === 'confirmed' || r.tier !== 'possible');
}

export function buildFindings(params: {
  collections: readonly DatabaseMapCollection[];
  facts: Readonly<Record<string, CollectionFacts>>;
  relationships: readonly DatabaseMapRelationship[];
  hidden: ReadonlySet<string>;
}): DatabaseMapFinding[] {
  const { collections, facts, relationships, hidden } = params;
  const out: DatabaseMapFinding[] = [];
  const add = (finding: NewFinding) => {
    if (out.some((f) => f.id === finding.id)) return;
    out.push({ ...finding, hidden: hidden.has(finding.id) } as DatabaseMapFinding);
  };
  const idType = new Map(
    collections.map((c) => [c.name, c.fields.find((f) => f.path === '_id')?.type])
  );
  const names = collections.map((c) => c.name);

  for (const r of relationships) {
    if (!drawn(r) || !r.evidence) continue;
    const { collection, path } = r.source;
    if (r.evidence.sourceIndexed === false && path !== '_id') {
      add({
        id: `no-index:${collection}:${path}`,
        kind: 'no-index',
        collection,
        path,
        relationshipId: r.id,
        target: r.target.collection
      });
    }
    const values = r.evidence.values;
    if (values && values.tested > values.matched) {
      add({
        id: `unmatched:${collection}:${path}:${r.target.collection}`,
        kind: 'unmatched',
        collection,
        path,
        relationshipId: r.id,
        target: r.target.collection,
        tested: values.tested,
        matched: values.matched
      });
    }
  }

  for (const [collection, fact] of Object.entries(facts)) {
    const sampled = fact.sampled ?? 0;
    const seen = fact.observations;
    for (const entry of seen?.mixed ?? []) {
      add({
        id: `mixed-types:${collection}:${entry.path}`,
        kind: 'mixed-types',
        collection,
        path: entry.path,
        types: entry.types,
        sampled
      });
    }
    for (const entry of seen?.hexStrings ?? []) {
      const target = objectIdTarget(collection, entry.path, relationships, names, idType);
      // A field of hex strings is a design choice until something expects an ObjectId there.
      if (entry.objectIds === 0 && (target === undefined || entry.path === '_id')) continue;
      add({
        id: `string-object-id:${collection}:${entry.path}`,
        kind: 'string-object-id',
        collection,
        path: entry.path,
        strings: entry.strings,
        sampled,
        ...(target ? { target } : {})
      });
    }
    for (const variants of seen?.caseVariants ?? []) {
      const [first] = variants;
      if (!first) continue;
      add({
        id: `case-variants:${collection}:${first.path.toLowerCase()}`,
        kind: 'case-variants',
        collection,
        path: first.path,
        variants,
        sampled
      });
    }
    if (seen?.largestDocument) {
      add({
        id: `large-documents:${collection}`,
        kind: 'large-documents',
        collection,
        largest: seen.largestDocument,
        sampled
      });
    }
    for (const entry of seen?.arrays ?? []) {
      add({
        id: `large-arrays:${collection}:${entry.path}`,
        kind: 'large-arrays',
        collection,
        path: entry.path,
        max: entry.max,
        median: entry.median,
        sampled
      });
    }
    for (const index of fact.unusedIndexes ?? []) {
      add({
        id: `unused-index:${collection}:${index.name}`,
        kind: 'unused-index',
        collection,
        index: index.name,
        since: index.since
      });
    }
  }

  const order = (f: DatabaseMapFinding) =>
    (FINDING_GROUP[f.kind] === 'attention' ? 0 : 100) + FINDING_KINDS.indexOf(f.kind);
  return out.sort(
    (a, b) =>
      order(a) - order(b) ||
      a.collection.localeCompare(b.collection) ||
      (a.path ?? '').localeCompare(b.path ?? '')
  );
}

/** The collection a field points at whose `_id` is an ObjectId: by a relationship, or by its name. */
function objectIdTarget(
  collection: string,
  path: string,
  relationships: readonly DatabaseMapRelationship[],
  names: readonly string[],
  idType: ReadonlyMap<string, string | undefined>
): string | undefined {
  const related = relationships.find(
    (r) =>
      r.source.collection === collection &&
      r.source.path === path &&
      r.target.path === '_id' &&
      idType.get(r.target.collection) === 'ObjectId'
  );
  if (related) return related.target.collection;
  return nameCandidates(collection, path, names).find(
    (c) => idType.get(c.collection) === 'ObjectId'
  )?.collection;
}
