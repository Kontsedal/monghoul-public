/** The lines of a SQL map: the catalog's declared ones with the stored ones, and what a check needs. */
import { type DatabaseMapRelationship, endColumns } from '@shared/databaseMap/databaseMap';
import { TRPCError } from '@trpc/server';
import type { ScanLine } from './postgresqlScan';
import type { SqlMapEngine, SqlMapParts } from './sqlMapEngine';

/** What the map row keeps of a catalog read. */
export interface Snapshot extends SqlMapParts {
  kind: 'catalog';
  readAt: string;
  /** The column of each relation's one-column primary key; absent in an older row. */
  primaryKeys?: Record<string, string>;
}

export const refused = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });

/** A line by its two ends, as the relationships table keys it. */
export const lineKey = (line: Pick<DatabaseMapRelationship, 'source' | 'target'>) =>
  [line.source.collection, line.source.path, line.target.collection, line.target.path].join(
    '\u0000'
  );

/**
 * The lines of a snapshot with the stored ones: a stored line between two columns the map
 * has, whose source column no foreign key holds, its ends with their one column.
 */
export function linesOf(
  engine: Pick<SqlMapEngine, 'uniqueKeys'>,
  snapshot: Snapshot,
  stored: readonly DatabaseMapRelationship[]
): DatabaseMapRelationship[] {
  // Each node with its columns: a stored line shows only while both its columns exist.
  const nodes = new Map(
    snapshot.collections.map((node) => [node.name, new Set(node.fields.map((f) => f.path))])
  );
  const declared = new Set(
    snapshot.relationships.flatMap((line) =>
      endColumns(line.source).map((column) => `${line.source.collection}\u0000${column}`)
    )
  );
  const extra = stored
    .filter(
      (line) =>
        nodes.get(line.source.collection)?.has(line.source.path) === true &&
        nodes.get(line.target.collection)?.has(line.target.path) === true &&
        !declared.has(`${line.source.collection}\u0000${line.source.path}`)
    )
    .map((line) => ({
      ...line,
      source: { ...line.source, columns: [line.source.path] },
      target: { ...line.target, columns: [line.target.path] },
      // A line stored before the engine's rule held is shown by it: an engine with no unique
      // key has no Verified line, and only a person's Confirm makes a link.
      ...(engine.uniqueKeys
        ? {}
        : {
            tier: line.tier === 'verified' ? ('likely' as const) : line.tier,
            evidence: line.evidence ? { ...line.evidence, noUniqueKey: true as const } : null
          })
    }));
  return [...snapshot.relationships, ...extra];
}

/** What a check needs of a line's ends, from the snapshot; `null` when a node is gone. */
export function scanLineOf(
  engine: Pick<SqlMapEngine, 'uniqueKeys' | 'comparesNatively'>,
  snapshot: Snapshot,
  line: DatabaseMapRelationship
): ScanLine | null {
  const source = snapshot.collections.find((node) => node.name === line.source.collection);
  const target = snapshot.collections.find((node) => node.name === line.target.collection);
  const sourceType = source?.fields.find((field) => field.path === line.source.path)?.type;
  const targetType = target?.fields.find((field) => field.path === line.target.path)?.type;
  if (!source?.relation || !target?.relation || !sourceType || !targetType) return null;
  return {
    line,
    check: {
      source: source.relation,
      column: line.source.path,
      target: target.relation,
      targetColumn: line.target.path,
      sameFamily: engine.comparesNatively(sourceType, targetType)
    },
    sourceType,
    primary: snapshot.primaryKeys?.[line.target.collection] === line.target.path,
    ...(engine.uniqueKeys ? {} : { noUniqueKey: true })
  };
}
