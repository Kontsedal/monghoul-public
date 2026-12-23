/**
 * The Likely lines of a PostgreSQL map. Pure.
 *
 * A column that no declared foreign key holds becomes a line when its name names a relation by
 * MongoDB's rules (`nameMatching.ts`: `customer_id` names `customers`, `parent_id` its own table)
 * and that relation has a key the line can end at: its primary key of one column for an id
 * suffix, or a unique key of one column with the key word for `_code`, `_email` and the rest. A
 * relation of the source's schema wins over one of the same name in another schema. With none in
 * the source's schema, each same-name relation of another schema gets a line, and the others are
 * its rivals (`rivalsByName`), as MongoDB marks two targets that hold the same values.
 *
 * Nothing here reads a value. The evidence is the name, the declared types and the indexes, and
 * MongoDB's scoring judges it (`scoreRelationship`): with no value checked, an exact or own-table
 * name between columns of one type family is Likely (`declaredTypesMatch`), and a partial name
 * is Possible. A Scan (`postgresqlScan.ts`) adds the values.
 */
import type {
  DatabaseMapRelationship,
  NameMatch,
  RelationshipEvidence
} from '@shared/databaseMap/databaseMap';
import { scoreRelationship } from '@shared/databaseMap/databaseMapScoring';
import { nodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import { nameCandidates } from '../nameMatching';
import type { CatalogRelation, MapCatalog } from './postgresqlMap';

/** The types whose values compare equal across a join, by `format_type`'s name. */
const FAMILIES: Record<string, string> = {
  // PostgreSQL compares every number type with every other one.
  smallint: 'number',
  integer: 'number',
  bigint: 'number',
  numeric: 'number',
  real: 'number',
  'double precision': 'number',
  text: 'text',
  'character varying': 'text',
  character: 'text',
  uuid: 'uuid'
};

/**
 * A type's family: `character varying(40)` is `text`; a type with no family is its own, so two
 * columns of `public.ltree` have one family and score as one type.
 */
export function typeFamily(type: string): string {
  const base = type.replace(/\(.*\)$/, '');
  return FAMILIES[base] ?? base;
}

/**
 * A check compares two columns with `=` only when their types are one family of `pg_catalog`. A
 * type of another schema (`public.citext`, `public.ltree`) has its `=` off the read's search
 * path, so the check compares it as text, against itself too.
 */
export function comparesNatively(source: string, target: string): boolean {
  const family = typeFamily(source);
  return family === typeFamily(target) && !family.includes('.');
}

/** The end a line can take in a relation: the primary key's column, or a unique column. */
interface KeyEnd {
  column: string;
  type: string;
  primary: boolean;
}

/** The single-column keys of each relation, by node key. */
function keysOf(catalog: MapCatalog): Map<string, KeyEnd[]> {
  const types = new Map(
    catalog.relations.map((r) => [
      nodeKey(r.schema, r.name),
      new Map(r.columns.map((c) => [c.name, c.type]))
    ])
  );
  const out = new Map<string, KeyEnd[]>();
  for (const index of catalog.indexes) {
    if (index.partial || !index.unique || index.columns.length !== 1) continue;
    const key = nodeKey(index.schema, index.table);
    const column = index.columns[0] as string;
    const type = types.get(key)?.get(column);
    if (type === undefined) continue;
    const ends = out.get(key) ?? [];
    if (!ends.some((end) => end.column === column)) {
      ends.push({ column, type, primary: index.primary });
    }
    out.set(key, ends);
  }
  return out;
}

/** Whether a plain index of the relation leads with the column. */
function leadsAnIndex(catalog: MapCatalog, relation: CatalogRelation, column: string): boolean {
  return catalog.indexes.some(
    (index) =>
      index.schema === relation.schema &&
      index.table === relation.name &&
      !index.partial &&
      index.columns[0] === column
  );
}

const SOURCE_KINDS = new Set<CatalogRelation['kind']>([
  'table',
  'partitioned-table',
  'materialized-view'
]);

/** The id of an inferred line: one for each source column and target column. */
export const likelyId = (source: string, column: string, target: string, targetColumn: string) =>
  `likely:${source}:${column}:${target}:${targetColumn}`;

/**
 * The inferred lines of a catalog, each with its evidence, score and tier, `verdict: null` and
 * the origin `scan`. A line with no tier is left out.
 */
export function likelyLines(catalog: MapCatalog, readAt: string): DatabaseMapRelationship[] {
  const keys = keysOf(catalog);
  const declared = new Set(
    catalog.foreignKeys.flatMap((key) =>
      key.columns.map((column) => `${nodeKey(key.schema, key.table)}\u0000${column.name}`)
    )
  );
  const byName = new Map<string, CatalogRelation[]>();
  for (const relation of catalog.relations) {
    byName.set(relation.name, [...(byName.get(relation.name) ?? []), relation]);
  }
  const names = [...byName.keys()];
  const out: DatabaseMapRelationship[] = [];

  for (const relation of catalog.relations) {
    if (!SOURCE_KINDS.has(relation.kind)) continue;
    const source = nodeKey(relation.schema, relation.name);
    for (const column of relation.columns) {
      if (declared.has(`${source}\u0000${column.name}`)) continue;
      for (const candidate of nameCandidates(relation.name, column.name, names)) {
        // An own-table match is the source itself: its schema's table of its name.
        const same = byName.get(candidate.collection) ?? [];
        const inSchema = same.filter((target) => target.schema === relation.schema);
        const lineOf = (target: CatalogRelation, rivals: string[] = []) =>
          lineTo(catalog, keys, { relation, column, target, candidate, readAt, rivals });
        const ends = (inSchema.length > 0 ? inSchema : same).filter((target) => lineOf(target));
        for (const target of ends) {
          const rivals = ends
            .filter((other) => other !== target)
            .map((other) => nodeKey(other.schema, other.name));
          const line = lineOf(target, rivals);
          if (line) out.push(line);
        }
      }
    }
  }
  return out;
}

function lineTo(
  catalog: MapCatalog,
  keys: Map<string, KeyEnd[]>,
  at: {
    relation: CatalogRelation;
    column: CatalogRelation['columns'][number];
    target: CatalogRelation;
    candidate: { match: NameMatch; targetPath: string };
    readAt: string;
    /** The other same-name relations a line of this column ends at, by node key. */
    rivals: string[];
  }
): DatabaseMapRelationship | null {
  const { relation, column, target, candidate, readAt, rivals } = at;
  const source = nodeKey(relation.schema, relation.name);
  const targetKey = nodeKey(target.schema, target.name);
  const ends = keys.get(targetKey) ?? [];
  // An id suffix ends at the primary key; a key word at the unique column of that name.
  const end =
    candidate.targetPath === '_id'
      ? ends.find((e) => e.primary)
      : ends.find((e) => e.column === candidate.targetPath);
  if (!end || (targetKey === source && end.column === column.name)) return null;
  const evidence: RelationshipEvidence = {
    valuesUnknown: 'not-checked',
    rivals,
    rivalsChecked: rivals.length,
    ...(rivals.length > 0 ? { rivalsByName: true as const } : {}),
    nameMatch: candidate.match,
    sourceTypes: { [column.type]: 1 },
    targetType: end.type,
    ...(target.estimate !== null ? { targetDocuments: target.estimate } : {}),
    queryUses: 0,
    querySources: [],
    dbRef: false,
    sourceIndexed: leadsAnIndex(catalog, relation, column.name),
    targetUnique: true,
    presence: { documents: 0, sampled: 0 }
  };
  const { score, tier } = scoreRelationship({
    evidence,
    // A primary key is what MongoDB's `_id` is to a reference.
    targetPath: end.primary ? '_id' : end.column,
    valueType: column.type,
    declaredTypesMatch: typeFamily(column.type) === typeFamily(end.type)
  });
  if (!tier) return null;
  return {
    id: likelyId(source, column.name, targetKey, end.column),
    source: { collection: source, path: column.name, columns: [column.name] },
    target: { collection: targetKey, path: end.column, columns: [end.column] },
    tier,
    score,
    evidence,
    verdict: null,
    origin: 'scan',
    updatedAt: readAt
  };
}
