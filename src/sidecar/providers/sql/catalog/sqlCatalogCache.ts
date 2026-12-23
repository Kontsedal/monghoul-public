/**
 * The one writer of every SQL engine's catalog cache. Each page writes in one transaction after
 * checking the revision and the listing generation. Observation time decides: no listing changes a
 * row that a later-started listing saw. Times are ms, and each start is later than any stored one.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { CachedCoverage } from '@shared/providers/catalogCoverage';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { DrizzleDB, DrizzleTransaction } from '../../../platform/storage/database';
import * as schema from '../../../platform/storage/schema';
import type { CatalogBoundary } from '../../catalog/catalogTokens';
import { StaleProfileRevisionError } from '../../providerUnavailable';
import { type CoverageParent, coverageOf, type ListedKinds } from './sqlCatalogCoverage';
import { type ChildPlaces, type HideOptions, hiddenRow } from './sqlCatalogHide';

export type { DatabaseFilter } from './sqlCatalogHide';

/** The coverage of a scope: no listing yet, a listing in progress, a complete one, or stale. */
type CatalogCoverage = 'never' | 'partial' | 'complete' | 'stale';

/** What every engine's catalog item has; the engine adds its locator and metadata. */
export interface SqlCatalogItem {
  id: string;
  locator: unknown;
  kind: string;
  name: string;
  parentKey: string;
  hasChildren: boolean;
  metadata: object;
}

/** An engine's provider id and row decoder; `itemOf` gets the metadata without the OID. */
export interface SqlCatalogEngine<Item extends SqlCatalogItem> {
  providerId: string;
  /** The kinds whose rows have children; the palette reads their coverage. */
  parentKinds?: readonly string[];
  /** Matches rows in system places, by locator JSON; absent for an engine with none. */
  systemPlace?: (locator: SQL) => SQL;
  /** The locator fields a child rule names, from the database down (`sqlCatalogHide.ts`). */
  childPlaces?: ChildPlaces;
  itemOf(row: {
    id: string;
    locator: unknown;
    kind: string;
    name: string;
    parentKey: string;
    metadata: Record<string, unknown>;
  }): Item;
}

/** One listing's scope: which rows it covers, and how its filter is stored. */
export interface CatalogScope {
  connectionId: string;
  parentKey: string;
  /** The kinds of the scope's rows: `database`, `schema`, or a schema's requested kinds. */
  kinds: readonly string[];
  showSystem: boolean;
}

/** A listing in progress, as its page token carries it. */
export interface CatalogListingRef {
  generation: number;
  startedAt: number;
}

/** A listed row; an engine with no OID keeps `0`. */
export interface CachedRow<Item extends SqlCatalogItem = SqlCatalogItem> {
  item: Item;
  locatorKey: string;
  oid: string;
}

/** The coverage of a scope at the current revision, or `never`. */
export interface ScopeState {
  coverage: CatalogCoverage;
  listedAt: number | null;
}

/** What the palette's read takes: the kinds, and what it leaves out. */
export interface CachedReadOptions extends HideOptions {
  /** The item kinds to read; every kind when absent. */
  kinds?: readonly string[];
}

/** The palette's coverage read: what it leaves out, and each profile's listed kinds. */
export type CoverageOptions = HideOptions & { listedKinds?: ReadonlyMap<string, ListedKinds> };

/** Per engine and per process, since another instance can write the same cache. */
const writeCounts = new Map<string, number>();

/** This process's mark: a snapshot from before a restart never matches one after it. */
const PROCESS_MARK = randomUUID().slice(0, 8);

/** A newer listing of the same scope started: this one's pages no longer write. */
export class ListingSuperseded extends Error {
  constructor() {
    super('A newer listing of this catalog list started');
    this.name = 'ListingSuperseded';
  }
}

/** Code-unit order, so the same keys always list the same way. */
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The stored filter JSON and its key. */
function filterOf(scope: CatalogScope): { filter: string; filterKey: string } {
  const filter = JSON.stringify([1, [...scope.kinds], scope.showSystem]);
  return { filter, filterKey: createHash('sha256').update(filter, 'utf8').digest('hex') };
}

const kindsOfFilter = (filter: string): string[] => {
  const parsed = JSON.parse(filter) as [number, string[], boolean];
  return parsed[1];
};

/** The rows a scope covers: its kinds, and with no `showSystem` no system schema or database. */
function coveredRows(scope: CatalogScope) {
  const kinds = sql.join(
    scope.kinds.map((kind) => sql`${kind}`),
    sql`, `
  );
  const visible = scope.showSystem
    ? sql`1`
    : sql`coalesce(json_extract(${schema.providerResources.metadata}, '$.system'), 0) = 0`;
  return and(
    eq(schema.providerResources.connectionId, scope.connectionId),
    eq(schema.providerResources.parentKey, scope.parentKey),
    sql`${schema.providerResources.kind} IN (${kinds})`,
    visible
  );
}

export class SqlCatalogCache<Item extends SqlCatalogItem> {
  readonly #db: DrizzleDB;
  readonly #clock: () => number;
  readonly #engine: SqlCatalogEngine<Item>;
  #lastStart = 0;

  constructor(engine: SqlCatalogEngine<Item>, db: DrizzleDB, now: () => number = Date.now) {
    this.#engine = engine;
    this.#db = db;
    this.#clock = now;
  }

  /** A write changed rows or coverage: the palette's snapshot moves. */
  #wrote(): void {
    const id = this.#engine.providerId;
    writeCounts.set(id, (writeCounts.get(id) ?? 0) + 1);
  }

  /** The palette's snapshot of this engine's cache: it changes when a listing writes. */
  snapshot(): string {
    return `${PROCESS_MARK}:${writeCounts.get(this.#engine.providerId) ?? 0}`;
  }

  /** A stored row as the listing's item, its locator key and its OID. */
  #cachedRowOf(row: typeof schema.providerResources.$inferSelect): CachedRow<Item> {
    const { oid, ...metadata } = JSON.parse(row.metadata) as Record<string, unknown> & {
      oid: string;
    };
    const item = this.#engine.itemOf({
      id: row.id,
      locator: JSON.parse(row.locator),
      kind: row.kind,
      name: row.name,
      parentKey: row.parentKey,
      metadata
    });
    return { item, locatorKey: row.locatorKey, oid };
  }

  /** A start time later than every start the store holds and every earlier one of this process. */
  #start(tx: DrizzleTransaction): number {
    if (this.#lastStart === 0) {
      const [stored] = tx.all<{ latest: number | null }>(
        sql`SELECT max(
          coalesce((SELECT max(observed_at) FROM provider_catalog_scopes), 0),
          coalesce((SELECT max(observed_at) FROM provider_resources), 0)
        ) AS latest`
      );
      this.#lastStart = Number(stored?.latest ?? 0);
    }
    this.#lastStart = Math.max(this.#clock(), this.#lastStart + 1);
    return this.#lastStart;
  }

  /** The profile's revision now, checked against the listing's. */
  #assertRevision(tx: DrizzleTransaction, connectionId: string, revision: number): void {
    const row = tx
      .select({ revision: schema.connections.configRevision })
      .from(schema.connections)
      .where(eq(schema.connections.id, connectionId))
      .get();
    if (!row || row.revision !== revision) throw new StaleProfileRevisionError(connectionId);
  }

  #scopeRow(tx: DrizzleTransaction | DrizzleDB, scope: CatalogScope) {
    const { filterKey } = filterOf(scope);
    return tx
      .select()
      .from(schema.providerCatalogScopes)
      .where(
        and(
          eq(schema.providerCatalogScopes.connectionId, scope.connectionId),
          eq(schema.providerCatalogScopes.parentKey, scope.parentKey),
          eq(schema.providerCatalogScopes.filterKey, filterKey)
        )
      )
      .get();
  }

  /** Starts a new generation of the scope's listing at `revision`, with `partial` coverage. */
  beginListing(scope: CatalogScope, revision: number): CatalogListingRef {
    const ref = this.#db.transaction((tx) => {
      this.#assertRevision(tx, scope.connectionId, revision);
      const { filter, filterKey } = filterOf(scope);
      const previous = this.#scopeRow(tx, scope);
      const listing = {
        generation: (previous?.listingGeneration ?? 0) + 1,
        startedAt: this.#start(tx)
      };
      tx.insert(schema.providerCatalogScopes)
        .values({
          connectionId: scope.connectionId,
          configRevision: revision,
          parentKey: scope.parentKey,
          filterKey,
          filter,
          listingGeneration: listing.generation,
          coverage: 'partial',
          observedAt: listing.startedAt
        })
        .onConflictDoUpdate({
          target: [
            schema.providerCatalogScopes.connectionId,
            schema.providerCatalogScopes.parentKey,
            schema.providerCatalogScopes.filterKey
          ],
          set: {
            configRevision: revision,
            listingGeneration: listing.generation,
            coverage: 'partial',
            observedAt: listing.startedAt
          }
        })
        .run();
      return listing;
    });
    this.#wrote();
    return ref;
  }

  /** One page; `complete` on the last. True when a row changed, so the caller invalidates. */
  writePage(
    scope: CatalogScope,
    revision: number,
    listing: CatalogListingRef,
    rows: readonly CachedRow<Item>[],
    complete: boolean
  ): { changed: boolean } {
    const written = this.#db.transaction((tx) => {
      this.#assertRevision(tx, scope.connectionId, revision);
      const own = this.#scopeRow(tx, scope);
      if (!own || own.listingGeneration !== listing.generation || own.configRevision !== revision) {
        throw new ListingSuperseded();
      }
      let changed = false;
      for (const row of rows) {
        if (this.#upsert(tx, scope.connectionId, revision, listing.startedAt, row)) changed = true;
      }
      if (changed) this.#staleOlderOverlaps(tx, scope, revision, listing.startedAt);
      if (!complete) return { changed };

      const staled = tx
        .update(schema.providerResources)
        .set({ stale: 1, observedAt: listing.startedAt })
        .where(
          and(
            coveredRows(scope),
            eq(schema.providerResources.configRevision, revision),
            eq(schema.providerResources.stale, 0),
            sql`${schema.providerResources.observedAt} < ${listing.startedAt}`
          )
        )
        .returning({ id: schema.providerResources.id })
        .all();
      if (staled.length > 0) {
        changed = true;
        this.#staleOlderOverlaps(tx, scope, revision, listing.startedAt);
      }
      // Rows of an older revision are never read again.
      tx.delete(schema.providerResources)
        .where(
          and(coveredRows(scope), sql`${schema.providerResources.configRevision} <> ${revision}`)
        )
        .run();
      const { filterKey } = filterOf(scope);
      tx.update(schema.providerCatalogScopes)
        .set({ coverage: 'complete' })
        .where(
          and(
            eq(schema.providerCatalogScopes.connectionId, scope.connectionId),
            eq(schema.providerCatalogScopes.parentKey, scope.parentKey),
            eq(schema.providerCatalogScopes.filterKey, filterKey)
          )
        )
        .run();
      return { changed };
    });
    // The last page sets the coverage, so it moves the snapshot even when no row changed.
    if (written.changed || complete) this.#wrote();
    return written;
  }

  /** A failed or cancelled listing: no row changes, and the scope is stale. */
  failListing(scope: CatalogScope, listing: CatalogListingRef): void {
    this.#db.transaction((tx) => {
      const own = this.#scopeRow(tx, scope);
      if (!own || own.listingGeneration !== listing.generation) return;
      this.#wrote();
      const { filterKey } = filterOf(scope);
      tx.update(schema.providerCatalogScopes)
        .set({ coverage: 'stale' })
        .where(
          and(
            eq(schema.providerCatalogScopes.connectionId, scope.connectionId),
            eq(schema.providerCatalogScopes.parentKey, scope.parentKey),
            eq(schema.providerCatalogScopes.filterKey, filterKey)
          )
        )
        .run();
    });
  }

  /**
   * After DDL, every scope of the profile is stale: triggers and functions reach past the parsed
   * target.
   */
  markProfileStale(connectionId: string): void {
    this.#db
      .update(schema.providerCatalogScopes)
      .set({ coverage: 'stale' })
      .where(eq(schema.providerCatalogScopes.connectionId, connectionId))
      .run();
    this.#wrote();
  }

  /** The scope's coverage at `revision`; `never` when no listing of that revision wrote it. */
  stateOf(scope: CatalogScope, revision: number): ScopeState {
    const row = this.#scopeRow(this.#db, scope);
    if (!row || row.configRevision !== revision) return { coverage: 'never', listedAt: null };
    return { coverage: row.coverage, listedAt: row.observedAt };
  }

  /** One covered page of current, non-stale rows after `boundary`. */
  readPage(
    scope: CatalogScope,
    revision: number,
    boundary: CatalogBoundary | null,
    limit: number
  ): CachedRow<Item>[] {
    // Matches `idx_provider_resources_order`, so a page reads the index with no sort.
    const oid = sql`CAST(json_extract(${schema.providerResources.metadata}, '$.oid') AS INTEGER)`;
    const after = boundary
      ? sql`(${schema.providerResources.name}, ${schema.providerResources.kind}, ${oid})
          > (${boundary.name}, ${boundary.kind}, ${Number(boundary.oid)})`
      : sql`1`;
    const rows = this.#db
      .select()
      .from(schema.providerResources)
      .where(
        and(
          coveredRows(scope),
          eq(schema.providerResources.configRevision, revision),
          eq(schema.providerResources.stale, 0),
          after
        )
      )
      .orderBy(schema.providerResources.name, schema.providerResources.kind, oid)
      .limit(limit)
      .all();
    return rows.map((row) => this.#cachedRowOf(row));
  }

  /** The palette's local read: current-revision rows, paged, with hidden system places left out. */
  cachedResources(
    profileIds: readonly string[],
    offset: number,
    limit: number,
    options: CachedReadOptions = {}
  ): { connectionId: string; item: Item; cachedAt: number }[] {
    if (profileIds.length === 0) return [];
    if (options.kinds?.length === 0) return [];
    const ids = sql.join(
      profileIds.map((id) => sql`${id}`),
      sql`, `
    );
    const kinds = options.kinds
      ? sql`${schema.providerResources.kind} IN (${sql.join(
          options.kinds.map((kind) => sql`${kind}`),
          sql`, `
        )})`
      : sql`1`;
    const hidden = hiddenRow(
      this.#engine,
      sql`${schema.providerResources.connectionId}`,
      sql`${schema.providerResources.locator}`,
      options
    );
    const rows = this.#db
      .select({ resource: schema.providerResources })
      .from(schema.providerResources)
      .innerJoin(
        schema.connections,
        and(
          eq(schema.connections.id, schema.providerResources.connectionId),
          eq(schema.connections.configRevision, schema.providerResources.configRevision)
        )
      )
      .where(
        and(
          sql`${schema.providerResources.connectionId} IN (${ids})`,
          // The engine's rows only: another engine's profile in the list reads none.
          eq(schema.providerResources.providerId, this.#engine.providerId),
          eq(schema.providerResources.stale, 0),
          kinds,
          sql`NOT ${hidden}`
        )
      )
      .orderBy(
        schema.providerResources.connectionId,
        schema.providerResources.name,
        schema.providerResources.kind,
        schema.providerResources.id
      )
      .limit(limit)
      .offset(offset)
      .all();
    return rows.map(({ resource }) => ({
      connectionId: resource.connectionId,
      item: this.#cachedRowOf(resource).item,
      cachedAt: resource.observedAt
    }));
  }

  /** Each known parent's coverage at the current revision, at most `limit`. */
  cachedCoverage(
    profileIds: readonly string[],
    options: CoverageOptions = {},
    limit = Number.POSITIVE_INFINITY
  ): { entries: CachedCoverage[]; truncated: boolean } {
    if (profileIds.length === 0) return { entries: [], truncated: false };
    const ids = sql.join(
      profileIds.map((id) => sql`${id}`),
      sql`, `
    );
    const scopes = this.#db.all<{
      connectionId: string;
      parentKey: string;
      coverage: 'partial' | 'complete' | 'stale';
      listedAt: number;
      hasRows: number;
      filter: string;
      parentKind: string | null;
    }>(sql`
      SELECT s.connection_id AS connectionId, s.parent_key AS parentKey, s.coverage AS coverage,
        s.observed_at AS listedAt, s.filter AS filter, p.kind AS parentKind,
        EXISTS (
          SELECT 1 FROM provider_resources r
          WHERE r.connection_id = s.connection_id AND r.parent_key = s.parent_key
            AND r.config_revision = s.config_revision AND r.stale = 0
            AND r.kind IN (SELECT value FROM json_each(json_extract(s.filter, '$[1]')))
        ) AS hasRows
      FROM provider_catalog_scopes s
      JOIN connections c ON c.id = s.connection_id AND c.config_revision = s.config_revision
      LEFT JOIN provider_resources p
        ON p.connection_id = s.connection_id AND p.locator_key = s.parent_key
      WHERE s.connection_id IN (${ids})
        AND NOT ${hiddenRow(this.#engine, sql`s.connection_id`, sql`p.locator`, options)}
    `);
    const kinds = this.#engine.parentKinds ?? [];
    const unlisted =
      kinds.length === 0
        ? []
        : this.#db.all<{ connectionId: string; parentKey: string; parentKind: string }>(sql`
            SELECT p.connection_id AS connectionId, p.locator_key AS parentKey, p.kind AS parentKind
            FROM provider_resources p
            JOIN connections c ON c.id = p.connection_id AND c.config_revision = p.config_revision
            WHERE p.connection_id IN (${ids})
              AND p.provider_id = ${this.#engine.providerId}
              AND p.stale = 0
              AND p.kind IN (${sql.join(
                kinds.map((kind) => sql`${kind}`),
                sql`, `
              )})
              AND NOT ${hiddenRow(this.#engine, sql`p.connection_id`, sql`p.locator`, options)}
          `);
    // A profile is a parent too: its root, never listed when no scope has it.
    const roots = profileIds.map((connectionId) => ({
      connectionId,
      parentKey: 'root',
      parentKind: 'root'
    }));

    const parents = new Map<string, CoverageParent>();
    const parentOf = (connectionId: string, parentKey: string, kind: string | null) => {
      const key = `${connectionId}\u0000${parentKey}`;
      let parent = parents.get(key);
      if (!parent) {
        parent = { connectionId, parentKey, scopes: [] };
        parents.set(key, parent);
      }
      const parentKind = parentKey === 'root' ? 'root' : kind;
      if (parentKind) parent.parentKind = parentKind;
      return parent;
    };
    for (const scope of scopes) {
      const [, listed, showSystem] = JSON.parse(scope.filter) as [number, string[], boolean];
      parentOf(scope.connectionId, scope.parentKey, scope.parentKind).scopes.push({
        coverage: scope.coverage,
        listedAt: scope.listedAt,
        hasRows: scope.hasRows !== 0,
        kinds: listed,
        showSystem
      });
    }
    for (const row of [...unlisted, ...roots]) {
      parentOf(row.connectionId, row.parentKey, row.parentKind);
    }

    const entries = [...parents.values()]
      .sort((a, b) =>
        a.connectionId === b.connectionId
          ? compareText(a.parentKey, b.parentKey)
          : compareText(a.connectionId, b.connectionId)
      )
      .map((parent) => coverageOf(parent, options.listedKinds?.get(parent.connectionId)));
    return entries.length > limit
      ? { entries: entries.slice(0, limit), truncated: true }
      : { entries, truncated: false };
  }

  /** Cached databases for the AI Access scope picker, without what the tree hides. */
  cachedDatabases(
    profileIds: readonly string[],
    options: HideOptions = {}
  ): { connectionId: string; name: string }[] {
    if (profileIds.length === 0) return [];
    const ids = sql.join(
      profileIds.map((id) => sql`${id}`),
      sql`, `
    );
    return this.#db
      .select({
        connectionId: schema.providerResources.connectionId,
        name: schema.providerResources.name
      })
      .from(schema.providerResources)
      .innerJoin(
        schema.connections,
        and(
          eq(schema.connections.id, schema.providerResources.connectionId),
          eq(schema.connections.configRevision, schema.providerResources.configRevision)
        )
      )
      .where(
        and(
          sql`${schema.providerResources.connectionId} IN (${ids})`,
          eq(schema.providerResources.providerId, this.#engine.providerId),
          eq(schema.providerResources.kind, 'database'),
          eq(schema.providerResources.stale, 0),
          sql`NOT ${hiddenRow(
            this.#engine,
            sql`${schema.providerResources.connectionId}`,
            sql`${schema.providerResources.locator}`,
            options
          )}`
        )
      )
      .orderBy(schema.providerResources.connectionId, schema.providerResources.name)
      .all();
  }

  /** Whether `listing` is still its scope's generation: a superseded one reads nothing. */
  isCurrent(scope: CatalogScope, listing: CatalogListingRef): boolean {
    return this.#scopeRow(this.#db, scope)?.listingGeneration === listing.generation;
  }

  /** An older complete scope with a kind in common no longer describes the rows. */
  #staleOlderOverlaps(
    tx: DrizzleTransaction,
    scope: CatalogScope,
    revision: number,
    startedAt: number
  ): void {
    const { filterKey } = filterOf(scope);
    const older = tx
      .select({
        filterKey: schema.providerCatalogScopes.filterKey,
        filter: schema.providerCatalogScopes.filter
      })
      .from(schema.providerCatalogScopes)
      .where(
        and(
          eq(schema.providerCatalogScopes.connectionId, scope.connectionId),
          eq(schema.providerCatalogScopes.parentKey, scope.parentKey),
          eq(schema.providerCatalogScopes.configRevision, revision),
          eq(schema.providerCatalogScopes.coverage, 'complete'),
          sql`${schema.providerCatalogScopes.filterKey} <> ${filterKey}`,
          sql`${schema.providerCatalogScopes.observedAt} < ${startedAt}`
        )
      )
      .all();
    for (const other of older) {
      if (!kindsOfFilter(other.filter).some((kind) => scope.kinds.includes(kind))) continue;
      tx.update(schema.providerCatalogScopes)
        .set({ coverage: 'stale' })
        .where(
          and(
            eq(schema.providerCatalogScopes.connectionId, scope.connectionId),
            eq(schema.providerCatalogScopes.parentKey, scope.parentKey),
            eq(schema.providerCatalogScopes.filterKey, other.filterKey)
          )
        )
        .run();
    }
  }

  /** Writes one listed row; answers whether the cache changed. */
  #upsert(
    tx: DrizzleTransaction,
    connectionId: string,
    revision: number,
    observedAt: number,
    row: CachedRow<Item>
  ): boolean {
    const { item, locatorKey } = row;
    const metadata = JSON.stringify({ ...item.metadata, oid: row.oid });
    const locator = JSON.stringify(item.locator);
    const existing = tx
      .select({
        revision: schema.providerResources.configRevision,
        metadata: schema.providerResources.metadata,
        stale: schema.providerResources.stale,
        observedAt: schema.providerResources.observedAt
      })
      .from(schema.providerResources)
      .where(
        and(
          eq(schema.providerResources.connectionId, connectionId),
          eq(schema.providerResources.locatorKey, locatorKey)
        )
      )
      .get();
    // A listing started after this one observed the row: its view wins.
    if (existing && existing.revision === revision && existing.observedAt > observedAt)
      return false;
    tx.insert(schema.providerResources)
      .values({
        id: item.id,
        connectionId,
        providerId: this.#engine.providerId,
        configRevision: revision,
        locatorVersion: 1,
        locatorKey,
        locator,
        parentKey: item.parentKey,
        kind: item.kind,
        name: item.name,
        metadata,
        observedAt,
        stale: 0
      })
      .onConflictDoUpdate({
        target: [schema.providerResources.connectionId, schema.providerResources.locatorKey],
        set: { configRevision: revision, metadata, observedAt, stale: 0 }
      })
      .run();
    return (
      existing?.stale !== 0 || existing.revision !== revision || existing.metadata !== metadata
    );
  }
}
