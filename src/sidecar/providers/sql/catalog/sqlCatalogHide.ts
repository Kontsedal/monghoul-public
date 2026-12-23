/**
 * What the palette's read of a SQL catalog cache leaves out: the
 * system places of a profile whose tree hides them, the databases its database filter hides, and
 * the children its child rules hide (`@shared/tree/treeChildFilters`). The palette so lists what the
 * profile's tree shows, and the coverage of a hidden parent stays out too.
 */
import type { TreeChildFilter } from '@shared/tree/treeChildFilters';
import { type SQL, sql } from 'drizzle-orm';

/**
 * A tree's database filter (`PostgresqlTreeOptions`): `ignore` hides the names, `allow` shows
 * them. `own` is the profile's own database, which always shows.
 */
export interface DatabaseFilter {
  mode: 'ignore' | 'allow';
  names: readonly string[];
  own?: string;
}

/** What the palette's read leaves out. */
export interface HideOptions {
  /** The profiles whose system schemas or databases stay out. */
  hideSystemFor?: ReadonlySet<string>;
  /**
   * Each profile's database filter, as its tree applies it: the rows and the
   * parents of a database the filter hides stay out. The profile's own database always shows.
   */
  databaseFilters?: ReadonlyMap<string, DatabaseFilter>;
  /** Each profile's child rules: a hidden child stays out, with every row under it. */
  childFilters?: ReadonlyMap<string, readonly TreeChildFilter[]>;
}

/**
 * The locator field that names a container's child at each depth, from the database down. A
 * field with `kinds` names only rows of those kinds: a PostgreSQL schema's rule filters its
 * tables and views, and not its functions or types, whose names a table's can share.
 */
export type ChildPlaces = readonly { field: string; kinds?: readonly string[] }[];

/** The engine's part: its system places and its child places. */
export interface HideEngine {
  systemPlace?: (locator: SQL) => SQL;
  childPlaces?: ChildPlaces;
}

const list = (names: readonly string[]): SQL =>
  sql.join(
    names.map((name) => sql`${name}`),
    sql`, `
  );

/** True for a row that a child rule hides: its container is the rule's, and its name is hidden. */
function childHidden(locator: SQL, rule: TreeChildFilter, places: ChildPlaces): SQL | null {
  const place = places[rule.path.length];
  if (!place || rule.names.length === 0) return null;
  const parts: SQL[] = rule.path.map((segment, depth) => {
    const field = places[depth]?.field ?? '';
    return sql`json_extract(${locator}, ${`$.${field}`}) = ${segment}`;
  });
  const child = sql`json_extract(${locator}, ${`$.${place.field}`})`;
  parts.push(
    rule.mode === 'ignore'
      ? sql`${child} IN (${list(rule.names)})`
      : sql`${child} NOT IN (${list(rule.names)})`
  );
  if (place.kinds) parts.push(sql`json_extract(${locator}, '$.kind') IN (${list(place.kinds)})`);
  return sql`(${sql.join(parts, sql` AND `)})`;
}

/**
 * True for a row the palette leaves out, by its connection and its stored locator JSON: a system
 * place of a profile that hides them, a database the profile's filter hides that is not the
 * profile's own, or a child a child rule hides.
 */
export function hiddenRow(
  engine: HideEngine,
  connectionId: SQL,
  locator: SQL,
  options: HideOptions
): SQL {
  const parts: SQL[] = [];
  const place = engine.systemPlace;
  const hideSystemFor = options.hideSystemFor ?? new Set<string>();
  if (place && hideSystemFor.size > 0) {
    const ids = list([...hideSystemFor]);
    parts.push(sql`(${connectionId} IN (${ids}) AND coalesce(${place(locator)}, 0))`);
  }
  const database = sql`json_extract(${locator}, '$.database')`;
  for (const [id, filter] of options.databaseFilters ?? []) {
    if (filter.names.length === 0) continue;
    const names = list(filter.names);
    const outside =
      filter.mode === 'ignore'
        ? sql`${database} IN (${names})`
        : sql`${database} NOT IN (${names})`;
    const own = filter.own === undefined ? sql`1` : sql`coalesce(${database} <> ${filter.own}, 1)`;
    parts.push(sql`(${connectionId} = ${id} AND ${own} AND coalesce(${outside}, 0))`);
  }
  const places = engine.childPlaces;
  for (const [id, rules] of places ? (options.childFilters ?? []) : []) {
    const hidden = rules.flatMap((rule) => {
      const one = places && childHidden(locator, rule, places);
      return one ? [one] : [];
    });
    if (hidden.length === 0) continue;
    parts.push(sql`(${connectionId} = ${id} AND coalesce((${sql.join(hidden, sql` OR `)}), 0))`);
  }
  return parts.length === 0 ? sql`0` : sql`(${sql.join(parts, sql` OR `)})`;
}
