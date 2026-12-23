/**
 * The columns of the relations a SQL draft names. The editor and the completion ask `load` for the
 * names they need; `columnsOf` and `relationsIn` only read memory.
 *
 * The server is read only after a pause: `load` queues the names, and the loader
 * reads them `LOAD_DELAY_MS` after the last ask, `LOAD_LIMIT` relations at most a round. So a run of
 * keystrokes reads nothing, and a name typed to its end is described once.
 *
 * - A name with no schema reads the draft's schema, or `public` when the database lists it
 *   (PostgreSQL), or the draft's database (ClickHouse). With neither, it loads nothing.
 * - A name is resolved through its schema's listing: the sidecar's cached pages, or one listing on
 *   the server when the cache does not hold a complete one, as the sidebar's. A complete listing
 *   without the name answers no columns, with no describe.
 * - Only when the listing has more pages than the loader reads is a name described as each
 *   relation kind in turn; the first answer wins.
 * - A name no object has gets no columns, and is not asked again until the catalog changes. A
 *   read that fails stores nothing, so the next ask reads again.
 * - A write on the connection drops every answer; a catalog change drops the listings and the
 *   names no object had (`clear`).
 */

import {
  fetchCachedSqlListing,
  refreshSqlPage,
  type SqlCatalogPage
} from '@renderer/data/queries/catalog/sqlCatalog';
import type {
  SqlColumnFacts,
  SqlCompletionSource,
  SqlLink,
  SqlRelationRef
} from '@renderer/editor/sql/sqlCompletion';
import type { TrpcClient } from '@renderer/platform/deps';
import { endColumns, type RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import { clickhouseEnumLabels } from '@shared/providers/clickhouse/clickhouseEnum';
import {
  CLICKHOUSE_OBJECT_KINDS,
  type ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseDatabaseLocator,
  clickhouseLocatorKey
} from '@shared/providers/clickhouse/clickhouseNavigation';
import type { PostgresqlResourceDescription } from '@shared/providers/postgresql/postgresqlDescription';
import { parseNodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';

/** The most relations one round describes. */
export const LOAD_LIMIT = 8;

/** The pause after the last `load` before the loader reads the server. */
export const LOAD_DELAY_MS = 300;

/** The most listing pages the loader reads for one schema: cached (500 rows) or listed (200). */
const LISTING_PAGES = 10;

/** The relation kinds a statement reads from, as the listing route takes them. */
const RELATION_KINDS = ['foreign-table', 'materialized-view', 'table', 'view'] as const;

/** The order a name the listing does not hold is described in: the most usual kind first. */
const POSTGRESQL_GUESSES = ['table', 'view', 'materialized-view', 'foreign-table'] as const;
const CLICKHOUSE_GUESSES: readonly ClickhouseObjectKind[] = [
  'table',
  'view',
  'materialized-view',
  'dictionary'
];

/** The draft's context, read when the loader runs. */
export interface ColumnLoaderContext {
  catalog: 'postgresql' | 'clickhouse';
  connectionId: string;
  revision: number;
  database: string;
  /** The schema a name with no schema reads; null when there is none (PostgreSQL). */
  defaultSchema: string | null;
}

export type ColumnLoader = Required<
  Pick<
    SqlCompletionSource,
    'columnsOf' | 'writeColumnsOf' | 'relationsIn' | 'load' | 'linksOf' | 'resolve' | 'commentOf'
  >
> & {
  /**
   * Drop answers: `all` after a write on the connection, `listings` after a catalog change (the
   * listings and the names no object had).
   */
  clear(scope: 'all' | 'listings'): void;
  /** Stop the pending round; the tab closed. */
  dispose(): void;
  /** The lines of the draft database's saved Database Map. */
  setMapLinks(hints: readonly RelationshipHint[]): void;
};

/** A listing's row: a relation's name and its kind. */
interface ListedRelation {
  name: string;
  kind: string;
}

/** A schema's rows, and whether they are all of its relations. */
interface Listing {
  items: readonly ListedRelation[];
  complete: boolean;
}

/** A relation's facts: its columns, its own links and its comment. */
interface RelationFacts {
  columns: SqlColumnFacts[];
  /** The columns with the ones the role may write but not read, when there are such. */
  writeColumns?: SqlColumnFacts[];
  links: SqlLink[];
  comment?: string;
}

/**
 * The facts of a PostgreSQL relation. Its columns as Browse reads them, readable ones only, with
 * their defaults, identity, generation and rights; its foreign keys as links. A column the role
 * may insert or update but not read goes in `writeColumns` only.
 */
function postgresqlFacts(description: PostgresqlResourceDescription): RelationFacts | null {
  if (!('columns' in description) || !('primaryKey' in description)) return null;
  const primary = new Set(description.primaryKey?.columns ?? []);
  const foreign = new Set(description.foreignKeys.flatMap((key) => key.columns));
  const all = description.columns
    .filter(
      (column) =>
        column.privileges.select ||
        column.privileges.insert === true ||
        column.privileges.update === true
    )
    .map((column) => ({
      name: column.name,
      type: column.type,
      ...(primary.has(column.name) ? { primaryKey: true } : {}),
      ...(foreign.has(column.name) ? { foreignKey: true } : {}),
      ...(column.nullable ? {} : { notNull: true }),
      ...(column.enumLabels ? { values: column.enumLabels } : {}),
      // A description stored before a field existed lacks it: no default, no denial.
      ...(column.default != null ? { default: column.default } : {}),
      ...(column.default != null || column.identity === 'by-default'
        ? { hasDefault: true as const }
        : {}),
      ...(column.identity ? { identity: column.identity } : {}),
      ...(column.generated ? { generated: true as const } : {}),
      ...(column.privileges.insert === false ? { canInsert: false as const } : {}),
      ...(column.privileges.update === false ? { canUpdate: false as const } : {}),
      // A description stored before the comment field existed has no comment.
      ...(column.comment ? { comment: column.comment } : {}),
      ...(column.privileges.select ? {} : { canSelect: false as const })
    }));
  const columns = all.filter((column) => column.canSelect !== false);
  const links: SqlLink[] = description.foreignKeys.map((key) => ({
    columns: key.columns,
    other: { schema: key.references.schema, name: key.references.name },
    otherColumns: key.references.columns,
    kind: 'foreign-key',
    name: key.name
  }));
  return {
    columns,
    ...(all.length > columns.length ? { writeColumns: all } : {}),
    links,
    ...(description.comment ? { comment: description.comment } : {})
  };
}

/** The facts of a ClickHouse object: no foreign keys, so no links of its own. */
const clickhouseFacts = (description: ClickhouseObjectDescription): RelationFacts => ({
  columns: description.columns.map((column) => {
    const labels = clickhouseEnumLabels(column.type);
    const computed = column.defaultKind === 'MATERIALIZED' || column.defaultKind === 'ALIAS';
    return {
      name: column.name,
      type: column.type,
      ...(column.keys.includes('primary') ? { primaryKey: true } : {}),
      ...(column.keys.includes('sorting') || column.keys.includes('partition')
        ? { tableKey: true as const }
        : {}),
      ...(labels ? { values: labels } : {}),
      ...(column.defaultKind === 'DEFAULT' ? { default: column.defaultExpression } : {}),
      ...(column.defaultKind === 'DEFAULT' ? { hasDefault: true as const } : {}),
      ...(computed ? { generated: true as const, canInsert: false as const } : {}),
      ...(column.comment ? { comment: column.comment } : {})
    };
  }),
  links: [],
  ...(description.comment ? { comment: description.comment } : {})
});

/**
 * The loader's reads on the server. `stale` answers true once the context changed after the read
 * began: a read of several pages then ends before its next page.
 */
function createRelationReads(trpc: TrpcClient) {
  // Nothing aborts a read: the answers are small and stay useful for the context.
  const signal = new AbortController().signal;

  /** A schema's listing: the cached pages, else one listing on the server. Null when both fail. */
  async function list(
    ctx: ColumnLoaderContext,
    schema: string,
    stale: () => boolean
  ): Promise<Listing | null> {
    const parent =
      ctx.catalog === 'clickhouse'
        ? clickhouseDatabaseLocator(schema)
        : ({
            version: 1,
            providerId: 'postgresql',
            kind: 'schema',
            database: ctx.database,
            schema
          } as const);
    const request = {
      connectionId: ctx.connectionId,
      revision: ctx.revision,
      showSystem: false,
      parent,
      parentKey:
        parent.providerId === 'clickhouse'
          ? clickhouseLocatorKey(parent)
          : postgresqlLocatorKey(parent),
      kinds: ctx.catalog === 'clickhouse' ? [...CLICKHOUSE_OBJECT_KINDS] : [...RELATION_KINDS]
    };
    const cached = await fetchCachedSqlListing<ListedRelation, typeof parent, string>(
      trpc,
      ctx.catalog,
      request,
      LISTING_PAGES,
      signal
    ).catch(() => null);
    if (cached && cached.coverage === 'complete' && !cached.listingError) {
      return { items: cached.items, complete: !cached.hasMore };
    }
    // No complete listing in the cache: list the schema on the server once, as the sidebar does.
    const items: ListedRelation[] = [];
    let token: string | undefined;
    try {
      for (let page = 0; page < LISTING_PAGES; page++) {
        // A context change ends the listing: the next page would read the old connection.
        if (stale()) return null;
        const answer: SqlCatalogPage<ListedRelation> = await refreshSqlPage<
          ListedRelation,
          typeof parent,
          string
        >(trpc, ctx.catalog, request, token, signal);
        items.push(...answer.items);
        token = answer.nextToken ?? undefined;
        if (!token) return { items, complete: true };
      }
      return { items, complete: false };
    } catch {
      return cached ? { items: cached.items, complete: false } : null;
    }
  }

  /** One description, or null when the server has no such object or refuses it. */
  const describe = (ctx: ColumnLoaderContext, locator: object) =>
    trpc.providerCatalog.describe
      .query({ connectionId: ctx.connectionId, providerId: ctx.catalog, locator } as never, {
        signal
      })
      .catch(() => null) as Promise<unknown>;

  /** The facts of a description of `kind`, or null when none answers. */
  async function factsOf(
    ctx: ColumnLoaderContext,
    schema: string,
    name: string,
    kind: string
  ): Promise<RelationFacts | null> {
    if (ctx.catalog === 'clickhouse') {
      const locator = { version: 1, providerId: 'clickhouse', kind, database: schema, name };
      const description = (await describe(ctx, locator)) as ClickhouseObjectDescription | null;
      return description?.columns ? clickhouseFacts(description) : null;
    }
    const locator = {
      version: 1,
      providerId: 'postgresql',
      kind,
      database: ctx.database,
      schema,
      name
    };
    const description = (await describe(ctx, locator)) as PostgresqlResourceDescription | null;
    return description ? postgresqlFacts(description) : null;
  }

  return { list, factsOf };
}

/** The foreign keys of the other loaded relations to one relation, as links from it. */
function reverseLinks(
  links: ReadonlyMap<string, readonly SqlLink[]>,
  schema: string,
  name: string
): SqlLink[] {
  const reverse: SqlLink[] = [];
  for (const [key, list] of links) {
    const [otherSchema, otherName] = JSON.parse(key) as [string, string];
    for (const link of list) {
      if (link.other.schema !== schema || link.other.name !== name) continue;
      // A self-reference is its own link already.
      if (otherSchema === schema && otherName === name) continue;
      reverse.push({
        columns: link.otherColumns,
        other: { schema: otherSchema, name: otherName },
        otherColumns: link.columns,
        kind: link.kind,
        ...(link.name ? { name: link.name } : {})
      });
    }
  }
  return reverse;
}

/**
 * The saved map's lines at one relation, as links both ways. A PostgreSQL node key names the
 * schema; a ClickHouse node is a table of the draft's database. A line that repeats a key the
 * descriptions give is left out; a `likely` line keeps its mark, any other shown line is
 * `confirmed`.
 */
function mapLinks(
  mapHints: readonly RelationshipHint[],
  ctx: ColumnLoaderContext,
  schema: string,
  name: string,
  known: readonly SqlLink[]
): SqlLink[] {
  const endOf = (collection: string) =>
    ctx.catalog === 'clickhouse'
      ? { schema: ctx.database, name: collection }
      : parseNodeKey(collection);
  const out: SqlLink[] = [];
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((value, i) => value === b[i]);
  for (const hint of mapHints) {
    const source = endOf(hint.source.collection);
    const target = endOf(hint.target.collection);
    if (!source || !target) continue;
    const kind = hint.shown === 'likely' ? 'likely' : 'confirmed';
    const sides: Array<[typeof source, readonly string[], typeof target, readonly string[]]> = [
      [source, endColumns(hint.source), target, endColumns(hint.target)],
      [target, endColumns(hint.target), source, endColumns(hint.source)]
    ];
    for (const [here, columns, there, otherColumns] of sides) {
      if (here.schema !== schema || here.name !== name) continue;
      const repeated = [...known, ...out].some(
        (link) =>
          link.other.schema === there.schema &&
          link.other.name === there.name &&
          same(link.columns, columns) &&
          same(link.otherColumns, otherColumns)
      );
      if (repeated) continue;
      out.push({
        columns,
        other: { schema: there.schema, name: there.name },
        otherColumns,
        kind
      });
    }
  }
  return out;
}

/**
 * A loader for one tab. `context` answers null while the draft has no target; the loader then
 * holds nothing. A new context (another profile, revision or database) drops what it holds.
 */
export function createColumnLoader(
  trpc: TrpcClient,
  context: () => ColumnLoaderContext | null
): ColumnLoader {
  /** The described columns by relation key; an empty list for a name no object has. */
  const columns = new Map<string, readonly SqlColumnFacts[]>();
  /** The columns with the write-only ones, for a relation that has such, by relation key. */
  const writeColumns = new Map<string, readonly SqlColumnFacts[]>();
  /** The described relations' own links, by relation key. */
  const links = new Map<string, readonly SqlLink[]>();
  /** The described relations' comments, by relation key; none for a relation with no comment. */
  const comments = new Map<string, string>();
  /** The lines of the saved Database Map of the draft's database. */
  let mapHints: readonly RelationshipHint[] = [];
  /** The keys whose empty list says that no object has the name. */
  const missing = new Set<string>();
  /** The listings by schema (ClickHouse: by database). */
  const listings = new Map<string, Listing>();
  /** The reads on their way, by key. */
  const pending = new Map<string, Promise<unknown>>();
  /** The names and schemas asked since the last round, the newest last. */
  const queued = new Map<string, SqlRelationRef>();
  const queuedSchemas = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let held = '';
  /** One more at each context change and clear: an answer read before it is dropped. */
  let generation = 0;
  /**
   * One more at each catalog change: a listing, or a name read as missing, from before
   * the change is not stored, so a table the change made is found.
   */
  let listingGeneration = 0;
  const { list, factsOf } = createRelationReads(trpc);

  const dropAll = () => {
    columns.clear();
    writeColumns.clear();
    links.clear();
    comments.clear();
    missing.clear();
    listings.clear();
    pending.clear();
    generation++;
  };

  /** The context, after a drop of what an older context loaded. */
  const current = (): ColumnLoaderContext | null => {
    const ctx = context();
    const key = ctx
      ? JSON.stringify([ctx.catalog, ctx.connectionId, ctx.revision, ctx.database])
      : '';
    if (key !== held) {
      dropAll();
      queued.clear();
      queuedSchemas.clear();
      held = key;
    }
    return ctx;
  };

  const schemaOf = (ctx: ColumnLoaderContext, ref: SqlRelationRef): string | null =>
    ref.schema ?? (ctx.catalog === 'clickhouse' ? ctx.database : ctx.defaultSchema);

  const relationKey = (schema: string, name: string) => JSON.stringify([schema, name]);

  /** The listing of one schema, read once until the catalog changes. */
  function listed(ctx: ColumnLoaderContext, schema: string): Promise<Listing | null> {
    const known = listings.get(schema);
    if (known) return Promise.resolve(known);
    const key = `schema:${schema}`;
    const running = pending.get(key) as Promise<Listing | null> | undefined;
    if (running) return running;
    const asked = generation;
    const askedListing = listingGeneration;
    const read = list(ctx, schema, () => asked !== generation).then((listing) => {
      if (asked === generation && askedListing === listingGeneration) {
        pending.delete(key);
        if (listing) listings.set(schema, listing);
      }
      return listing;
    });
    pending.set(key, read);
    return read;
  }

  /** The columns of one relation; `missing` when no object has the name; null on a failed read. */
  async function described(
    ctx: ColumnLoaderContext,
    schema: string,
    name: string,
    asked: number
  ): Promise<RelationFacts | 'missing' | null> {
    const listing = await listed(ctx, schema);
    // A context change while the listing came: no describe on the old connection.
    if (!listing || asked !== generation) return null;
    const row = listing.items.find((item) => item.name === name);
    if (row) return factsOf(ctx, schema, name, row.kind);
    if (listing.complete) return 'missing';
    const kinds = ctx.catalog === 'clickhouse' ? CLICKHOUSE_GUESSES : POSTGRESQL_GUESSES;
    for (const kind of kinds) {
      // A context change ends the guesses: the next kind would read the old connection.
      if (asked !== generation) return null;
      const facts = await factsOf(ctx, schema, name, kind);
      if (facts) return facts;
    }
    return 'missing';
  }

  /** One round: the queued schemas, then the newest queued names, `LOAD_LIMIT` at most. */
  function flush(): void {
    timer = null;
    const ctx = current();
    if (!ctx) return;
    for (const schema of queuedSchemas) void listed(ctx, schema);
    queuedSchemas.clear();
    const refs = [...queued.values()].reverse();
    queued.clear();
    let started = 0;
    for (const ref of refs) {
      if (started >= LOAD_LIMIT) break;
      const schema = schemaOf(ctx, ref);
      if (schema === null) continue;
      const key = relationKey(schema, ref.name);
      if (columns.has(key) || pending.has(key)) continue;
      started++;
      const asked = generation;
      const askedListing = listingGeneration;
      const read = described(ctx, schema, ref.name, asked).then((facts) => {
        if (asked !== generation) return;
        pending.delete(key);
        // A failed read stores nothing: the next ask reads again.
        if (facts === null) return;
        // A name read as missing before a catalog change may exist now: read it again later.
        if (facts === 'missing' && askedListing !== listingGeneration) return;
        if (facts === 'missing') missing.add(key);
        columns.set(key, facts === 'missing' ? [] : facts.columns);
        if (facts !== 'missing' && facts.writeColumns) writeColumns.set(key, facts.writeColumns);
        else writeColumns.delete(key);
        links.set(key, facts === 'missing' ? [] : facts.links);
        if (facts !== 'missing' && facts.comment) comments.set(key, facts.comment);
        else comments.delete(key);
      });
      pending.set(key, read);
    }
  }

  /** The links of a loaded relation: its own, and the keys of other loaded relations to it. */
  function linksOf(ref: SqlRelationRef): readonly SqlLink[] | undefined {
    const ctx = current();
    const schema = ctx ? schemaOf(ctx, ref) : null;
    if (schema === null) return undefined;
    const own = links.get(relationKey(schema, ref.name));
    if (own === undefined) return undefined;
    const known = [...own, ...reverseLinks(links, schema, ref.name)];
    return [...known, ...mapLinks(mapHints, ctx as ColumnLoaderContext, schema, ref.name, known)];
  }

  return {
    columnsOf(ref) {
      const ctx = current();
      const schema = ctx ? schemaOf(ctx, ref) : null;
      return schema === null ? undefined : columns.get(relationKey(schema, ref.name));
    },
    writeColumnsOf(ref) {
      const ctx = current();
      const schema = ctx ? schemaOf(ctx, ref) : null;
      if (schema === null) return undefined;
      const key = relationKey(schema, ref.name);
      return writeColumns.get(key) ?? columns.get(key);
    },
    linksOf,
    resolve(ref) {
      const ctx = current();
      const schema = ctx ? schemaOf(ctx, ref) : null;
      return schema === null ? undefined : { schema, name: ref.name };
    },
    commentOf(ref) {
      const ctx = current();
      const schema = ctx ? schemaOf(ctx, ref) : null;
      return schema === null ? undefined : comments.get(relationKey(schema, ref.name));
    },
    relationsIn(schema) {
      if (!current()) return undefined;
      return listings.get(schema)?.items.map((item) => ({ name: item.name, detail: item.kind }));
    },
    load(refs, schemas = []) {
      const ctx = current();
      if (!ctx) return;
      let fresh = false;
      for (const schema of schemas) {
        if (listings.has(schema) || queuedSchemas.has(schema)) continue;
        queuedSchemas.add(schema);
        fresh = true;
      }
      for (const ref of refs) {
        const schema = schemaOf(ctx, ref);
        if (schema === null) continue;
        const key = relationKey(schema, ref.name);
        if (columns.has(key) || pending.has(key)) continue;
        // The newest ask goes last, so a round takes it first.
        queued.delete(key);
        queued.set(key, ref);
        fresh = true;
      }
      if (!fresh && timer === null) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, LOAD_DELAY_MS);
    },
    clear(scope) {
      if (scope === 'all') {
        dropAll();
        return;
      }
      listings.clear();
      for (const key of missing) columns.delete(key);
      missing.clear();
      // A listing on its way read the catalog before the change: it is not shared any more.
      for (const key of [...pending.keys()]) if (key.startsWith('schema:')) pending.delete(key);
      listingGeneration++;
    },
    setMapLinks(hints) {
      mapHints = hints;
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      queued.clear();
      queuedSchemas.clear();
    }
  };
}
