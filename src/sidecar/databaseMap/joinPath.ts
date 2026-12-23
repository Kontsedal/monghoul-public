/**
 * The shortest chain of references between two collections, and the `$lookup` pipeline that
 * follows it, for the MCP tool `mongodb_map_join_path`. Text only: nothing here runs a query.
 *
 * A reference can be walked either way. Walked forward, `orders.customerId → customers._id` joins
 * customers onto an order; walked back, it joins the orders onto a customer. Each hop after the
 * first reads its local field from the document the hop before it joined, so its `localField`
 * is prefixed with that hop's `as`.
 */

import { stringLiteral as quote } from '@shared/codeLiterals';
import { type DatabaseMapRelationship, endColumns } from '@shared/databaseMap/databaseMap';
import { lookupStage } from '@shared/databaseMap/databaseMapText';
import { quoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import { parseNodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';

export type JoinStep = {
  relationship: DatabaseMapRelationship;
  /** The collection this hop starts from, and the one it joins. */
  from: string;
  to: string;
  /** Forward follows the reference; reverse joins the documents that hold it. */
  direction: 'forward' | 'reverse';
};

/** Breadth first, so the first path found is a shortest one. `null` when none is within reach. */
export function findJoinPath(
  relationships: readonly DatabaseMapRelationship[],
  from: string,
  to: string,
  maxHops: number
): JoinStep[] | null {
  if (from === to) return [];
  const previous = new Map<string, JoinStep>();
  let frontier = [from];
  const seen = new Set([from]);
  for (let hop = 0; hop < maxHops && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const r of relationships) {
        const steps: JoinStep[] = [];
        if (r.source.collection === current && r.target.collection !== current) {
          steps.push({
            relationship: r,
            from: current,
            to: r.target.collection,
            direction: 'forward'
          });
        }
        if (r.target.collection === current && r.source.collection !== current) {
          steps.push({
            relationship: r,
            from: current,
            to: r.source.collection,
            direction: 'reverse'
          });
        }
        for (const step of steps) {
          if (seen.has(step.to)) continue;
          seen.add(step.to);
          previous.set(step.to, step);
          if (step.to === to) {
            const path: JoinStep[] = [];
            let at: string | undefined = to;
            while (at && at !== from) {
              const back: JoinStep | undefined = previous.get(at);
              if (!back) break;
              path.unshift(back);
              at = back.from;
            }
            return path;
          }
          next.push(step.to);
        }
      }
    }
    frontier = next;
  }
  return null;
}

/** The `$lookup` stages that walk a path, each hop reading from the one before. */
export function joinPipeline(
  steps: readonly JoinStep[]
): { from: string; localField: string; foreignField: string; as: string }[] {
  const used = new Set<string>();
  let prefix = '';
  return steps.map((step) => {
    const r = step.relationship;
    const base =
      step.direction === 'forward'
        ? {
            from: r.target.collection,
            localField: r.source.path,
            foreignField: r.target.path,
            as: lookupStage(r).as
          }
        : {
            from: r.source.collection,
            localField: r.target.path,
            foreignField: r.source.path,
            as: r.source.collection
          };
    let as = base.as;
    for (let n = 2; used.has(as); n++) as = `${base.as}${n}`;
    used.add(as);
    const stage = { ...base, localField: `${prefix}${base.localField}`, as };
    prefix = `${as}.`;
    return stage;
  });
}

export function joinPipelineText(start: string, steps: readonly JoinStep[]): string {
  const stages = joinPipeline(steps).map(
    (s) =>
      `  { $lookup: { from: ${quote(s.from)}, localField: ${quote(s.localField)}, foreignField: ${quote(s.foreignField)}, as: ${quote(s.as)} } }`
  );
  return `db.getCollection(${quote(start)}).aggregate([\n${stages.join(',\n')}\n])`;
}

/** How a SQL engine names a map node's relation and quotes a column in a join. */
export interface SqlJoinDialect {
  /** The quoted relation of a node key, or null when the key names none. */
  relation(key: string): string | null;
  quote(name: string): string;
}

/** PostgreSQL's: a node key is `schema.name`, each part in double quotes. */
const POSTGRESQL_JOIN: SqlJoinDialect = {
  relation(key) {
    const relation = parseNodeKey(key);
    return relation
      ? `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`
      : null;
  },
  quote: quoteIdentifier
};

/**
 * ClickHouse's: a node key is a table's name in the map's one database,
 * each name in backticks.
 */
export function clickhouseJoin(database: string): SqlJoinDialect {
  return {
    relation: (key) => `${quoteClickhouseIdentifier(database)}.${quoteClickhouseIdentifier(key)}`,
    quote: quoteClickhouseIdentifier
  };
}

/**
 * SQLite's: a node key is a table's name in the main file, each name in
 * double quotes, with no database prefix, as a Browse writes it.
 */
export function sqliteJoin(): SqlJoinDialect {
  return { relation: (key) => quoteSqliteName(key), quote: quoteSqliteName };
}

/**
 * The SQL join that walks a path of a SQL map: one `JOIN` for each hop on every column pair of its
 * key, each relation quoted from its node key by the engine's dialect, and a limit. Text only.
 * `null` when a node key does not read back to a relation.
 */
export function joinPathSql(
  start: string,
  steps: readonly JoinStep[],
  limit = 100,
  dialect: SqlJoinDialect = POSTGRESQL_JOIN
): string | null {
  const relationOf = (key: string) => dialect.relation(key);
  const quoteIdentifier = dialect.quote;
  const first = relationOf(start);
  if (!first) return null;
  const lines = ['SELECT *', `FROM ${first} AS t0`];
  for (const [i, step] of steps.entries()) {
    const joined = relationOf(step.to);
    if (!joined) return null;
    const r = step.relationship;
    const [near, far] =
      step.direction === 'forward'
        ? [endColumns(r.source), endColumns(r.target)]
        : [endColumns(r.target), endColumns(r.source)];
    const on = near
      .map(
        (column, k) =>
          `t${i}.${quoteIdentifier(column)} = t${i + 1}.${quoteIdentifier(far[k] ?? column)}`
      )
      .join(' AND ');
    lines.push(`JOIN ${joined} AS t${i + 1} ON ${on}`);
  }
  lines.push(`LIMIT ${limit}`);
  return lines.join('\n');
}
