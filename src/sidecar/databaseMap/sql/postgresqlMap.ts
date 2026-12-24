/**
 * A PostgreSQL Database Map from its catalog. Pure.
 *
 * A node is a readable relation, keyed by its schema-qualified name (`sales.orders`); a part
 * that is not a plain lower-case name is quoted (`"Reporting"."Monthly Sales"`), so a dot in a
 * key always splits the schema from the name. A declared foreign key is a `verified` line with
 * the origin `catalog` and its columns in key order. A foreign key into a relation the login
 * cannot read is no line, and a gap says so. The findings come from the catalog alone.
 */
import type {
  DatabaseMapCollection,
  DatabaseMapFinding,
  DatabaseMapRelationship,
  ScanGap
} from '@shared/databaseMap/databaseMap';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { nodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import type { SqlMapParts } from './sqlMapProvider';

/** The most rows each query reads; one more says the cap was hit. */
export const MAP_CAPS = { relations: 2000, foreignKeys: 5000, indexes: 20_000 } as const;

/** What the three catalog reads answer (`postgresqlMapCatalog.ts`). */
export interface CatalogRelation {
  schema: string;
  name: string;
  kind: 'table' | 'partitioned-table' | 'view' | 'materialized-view';
  /** The planner's row estimate; `null` when the table was never analyzed. */
  estimate: number | null;
  partitions: number;
  columns: { name: string; type: string; notNull: boolean }[];
}

interface CatalogForeignKey {
  name: string;
  schema: string;
  table: string;
  targetSchema: string;
  targetTable: string;
  /** In key order, each with its type. */
  columns: { name: string; type: string }[];
  targetColumns: { name: string; type: string }[];
}

export interface CatalogIndex {
  schema: string;
  table: string;
  name: string;
  primary: boolean;
  unique: boolean;
  /** A partial or expression index, which does not serve a plain lookup of its columns. */
  partial: boolean;
  /** The key columns in order; INCLUDE columns are not keys. */
  columns: string[];
}

export interface MapCatalog {
  relations: CatalogRelation[];
  foreignKeys: CatalogForeignKey[];
  indexes: CatalogIndex[];
  /** The lists a cap cut. */
  capped: ('relations' | 'foreignKeys' | 'indexes')[];
}

/** The relation as SQL names it: both parts quoted. */
const qualified = (schema: string, name: string) =>
  `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;

const CAP_TEXT: Record<MapCatalog['capped'][number], string> = {
  relations: `The map shows the first ${MAP_CAPS.relations.toLocaleString('en-US')} relations.`,
  foreignKeys: `The map shows the first ${MAP_CAPS.foreignKeys.toLocaleString('en-US')} foreign keys.`,
  indexes: `The map read the first ${MAP_CAPS.indexes.toLocaleString('en-US')} indexes, so an index finding can be wrong.`
};

/** The map of one database's catalog read at `readAt` (ISO). */
export function buildPostgresqlMap(catalog: MapCatalog, readAt: string): SqlMapParts {
  const collections: DatabaseMapCollection[] = catalog.relations.map((relation) => ({
    name: nodeKey(relation.schema, relation.name),
    group: relation.schema,
    relation: { schema: relation.schema, name: relation.name },
    kind:
      relation.kind === 'view'
        ? 'view'
        : relation.kind === 'materialized-view'
          ? 'materialized-view'
          : 'table',
    ...(relation.partitions > 0 ? { partitions: relation.partitions } : {}),
    status: 'done',
    fields: relation.columns.map((column) => ({
      path: column.name,
      depth: 0,
      type: column.type,
      optional: !column.notNull
    }))
  }));
  const nodes = new Map(catalog.relations.map((r) => [nodeKey(r.schema, r.name), r]));
  const gaps: ScanGap[] = catalog.capped.map((list) => ({
    kind: 'fields',
    message: CAP_TEXT[list]
  }));
  const relationships: DatabaseMapRelationship[] = [];
  const findings: DatabaseMapFinding[] = [];

  for (const key of catalog.foreignKeys) {
    const source = nodeKey(key.schema, key.table);
    const target = nodeKey(key.targetSchema, key.targetTable);
    if (!nodes.has(source) || !nodes.has(target) || key.columns.length === 0) {
      // A cut relation list leaves out tables the login can read.
      const capped = catalog.capped.includes('relations');
      const missing = !nodes.has(source) ? source : target;
      gaps.push({
        collection: source,
        kind: capped ? 'fields' : 'unauthorized',
        message: capped
          ? `The foreign key ${key.name} of ${source} points at ${target}, and ${missing} is past the map's relation cap.`
          : `The foreign key ${key.name} of ${source} points at ${target}, and this login cannot read ${missing}.`
      });
      continue;
    }
    const id = `catalog:${source}:${key.name}`;
    const columns = key.columns.map((c) => c.name);
    const targetColumns = key.targetColumns.map((c) => c.name);
    relationships.push({
      id,
      source: { collection: source, path: columns[0] as string, columns },
      target: { collection: target, path: targetColumns[0] as string, columns: targetColumns },
      tier: 'verified',
      score: 100,
      evidence: null,
      verdict: null,
      origin: 'catalog',
      updatedAt: readAt
    });
    // A foreign key that no plain index leads with (in any order of its columns).
    const indexed = catalog.indexes.some(
      (index) =>
        index.schema === key.schema &&
        index.table === key.table &&
        !index.partial &&
        index.columns.length >= columns.length &&
        columns.every((column) => index.columns.slice(0, columns.length).includes(column))
    );
    // Only a table declares a foreign key, so the source is always a table.
    if (!indexed) {
      findings.push({
        id: `foreign-key-no-index:${source}:${key.name}`,
        kind: 'foreign-key-no-index',
        collection: source,
        path: columns[0] as string,
        hidden: false,
        relationshipId: id,
        target,
        columns,
        sql: `CREATE INDEX ON ${qualified(key.schema, key.table)} (${columns
          .map(quoteIdentifier)
          .join(', ')});`
      });
    }
    const pairs = key.columns
      .map((column, i) => ({
        column: column.name,
        type: column.type,
        targetColumn: key.targetColumns[i]?.name ?? '',
        targetType: key.targetColumns[i]?.type ?? ''
      }))
      .filter((pair) => pair.targetColumn !== '' && pair.type !== pair.targetType);
    if (pairs.length > 0) {
      findings.push({
        id: `type-mismatch:${source}:${key.name}`,
        kind: 'type-mismatch',
        collection: source,
        path: pairs[0]?.column as string,
        hidden: false,
        relationshipId: id,
        target,
        pairs,
        sql: pairs
          .map(
            (pair) =>
              `ALTER TABLE ${qualified(key.schema, key.table)} ALTER COLUMN ${quoteIdentifier(
                pair.column
              )} TYPE ${pair.targetType};`
          )
          .join('\n')
      });
    }
  }

  for (const relation of catalog.relations) {
    if (relation.kind !== 'table' && relation.kind !== 'partitioned-table') continue;
    const keyed = catalog.indexes.some(
      (index) => index.schema === relation.schema && index.table === relation.name && index.primary
    );
    if (keyed) continue;
    const name = nodeKey(relation.schema, relation.name);
    findings.push({
      id: `no-primary-key:${name}`,
      kind: 'no-primary-key',
      collection: name,
      hidden: false,
      sql: [
        '-- Name the columns that identify one row.',
        `ALTER TABLE ${qualified(relation.schema, relation.name)} ADD PRIMARY KEY (column_name);`
      ].join('\n')
    });
  }
  return { collections, relationships, findings, gaps };
}
