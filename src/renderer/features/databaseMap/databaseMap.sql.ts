/**
 * A SQL map's actions: the same
 * buttons as a MongoDB map's, with SQL behind them, in the map's engine. A node opens its
 * relation's Browse draft, a line opens a join of its two relations, and a finding opens its SQL;
 * every draft runs nothing. A ClickHouse node's relation names its database as its schema,
 * and its SQL quotes with backticks.
 */

import type { AppDeps } from '@renderer/platform/deps';
import { openProviderDraft } from '@renderer/workspace/providers/openProviderDraft';
import {
  type DatabaseMap,
  type DatabaseMapRelationship,
  endColumns
} from '@shared/databaseMap/databaseMap';
import {
  qualifiedClickhouseName,
  quoteClickhouseIdentifier
} from '@shared/providers/clickhouse/clickhouseQuote';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import type { BrowseLocator } from '@shared/providers/providerTab';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import { OPENED_QUERY_LIMIT } from './findings/findingActions';

type Deps = Pick<AppDeps, 'trpc' | 'toast' | 'editorBuffer' | 'platform'>;

/** A map read from a catalog, with no MongoDB scan: PostgreSQL's and ClickHouse's. */
export const isCatalogMap = (map: DatabaseMap | undefined): boolean =>
  map?.providerId !== undefined && map.providerId !== 'mongodb';

/** The SQL engine of a catalog map. */
export type MapSqlEngine = 'postgresql' | 'clickhouse' | 'sqlite';

export const mapEngine = (map: DatabaseMap | undefined): MapSqlEngine =>
  map?.providerId === 'clickhouse'
    ? 'clickhouse'
    : map?.providerId === 'sqlite'
      ? 'sqlite'
      : 'postgresql';

/** One name quoted by the engine's rule. */
const quoteOf = (engine: MapSqlEngine, name: string) =>
  engine === 'clickhouse'
    ? quoteClickhouseIdentifier(name)
    : engine === 'sqlite'
      ? quoteSqliteName(name)
      : quoteIdentifier(name);

/** The relation of a node, for a draft. `null` for a node with none (MongoDB's). */
export function nodeRelation(map: DatabaseMap | undefined, name: string): BrowseLocator | null {
  const node = map?.collections.find((c) => c.name === name);
  if (!map || !node?.relation) return null;
  const kind =
    node.kind === 'view'
      ? 'view'
      : node.kind === 'materialized-view'
        ? 'materialized-view'
        : 'table';
  // A SQLite node is a table or a view of the main file, with no database level.
  if (mapEngine(map) === 'sqlite') {
    return {
      version: 1,
      providerId: 'sqlite',
      kind: node.kind === 'view' ? 'view' : 'table',
      name: node.relation.name
    };
  }
  if (mapEngine(map) === 'clickhouse') {
    return {
      version: 1,
      providerId: 'clickhouse',
      kind,
      database: map.dbName,
      name: node.relation.name
    };
  }
  return {
    version: 1,
    providerId: 'postgresql',
    kind,
    database: map.dbName,
    schema: node.relation.schema,
    name: node.relation.name
  };
}

const qualified = (relation: BrowseLocator) =>
  relation.providerId === 'clickhouse'
    ? qualifiedClickhouseName(relation)
    : relation.providerId === 'sqlite'
      ? quoteSqliteName(relation.name)
      : `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`;

/** A line's join of its two relations on every column pair, limited as the map's queries are. */
export function joinSql(
  map: DatabaseMap | undefined,
  relationship: DatabaseMapRelationship
): string | null {
  const source = nodeRelation(map, relationship.source.collection);
  const target = nodeRelation(map, relationship.target.collection);
  if (!source || !target) return null;
  const columns = endColumns(relationship.source);
  const targetColumns = endColumns(relationship.target);
  const engine = mapEngine(map);
  const on = columns
    .map(
      (column, i) =>
        `s.${quoteOf(engine, column)} = t.${quoteOf(engine, targetColumns[i] ?? column)}`
    )
    .join('\n  AND ');
  return [
    'SELECT *',
    `FROM ${qualified(source)} AS s`,
    `JOIN ${qualified(target)} AS t`,
    `  ON ${on}`,
    `LIMIT ${OPENED_QUERY_LIMIT}`
  ].join('\n');
}

/**
 * A new SQL draft of `text` on the map's database, in its engine (PostgreSQL when none is named),
 * which runs nothing; its editor takes focus. ClickHouse has no schema level. The text opens
 * formatted.
 */
export async function openSqlDraft(
  deps: Deps,
  target: { connectionId: string; dbName: string; providerId?: MapSqlEngine },
  schema: string | null,
  title: string,
  text: string
): Promise<void> {
  const providerId = target.providerId ?? 'postgresql';
  try {
    const tab = await deps.trpc.providerTabs.create.mutate({
      connectionId: target.connectionId,
      title,
      // A new draft formats its text first.
      format: true,
      request: {
        version: 1,
        providerId,
        kind: 'sql',
        database: target.dbName,
        schema: providerId === 'postgresql' ? schema : null,
        text,
        parameters: []
      }
    });
    deps.editorBuffer.requestFocus(tab.id);
  } catch (error) {
    deps.toast.error('Could not open the query', {
      detail: error instanceof Error ? error.message : String(error)
    });
  }
}

/** A node's Browse draft: the relation's SELECT, opened or focused, with no run. */
export function openNodeDraft(
  deps: Deps,
  connectionId: string,
  map: DatabaseMap | undefined,
  name: string
): boolean {
  const relation = nodeRelation(map, name);
  if (!relation) return false;
  void openProviderDraft(deps, connectionId, relation);
  return true;
}
