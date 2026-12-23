/**
 * The palette's object rows from the shared local index: one per cached SQL object and one per SQL
 * pin the cache does not hold. Pure, so the controller stays about state. A row's ID is
 * `object:<providerId>:<connectionId>:<locator key text>` (a routine's key carries its input
 * types), so schemas, engines and overloads stay distinct. A pin and its object's cached row merge
 * into one pinned row (with the pin boost); a pin with no row is found by its stored name. Each row
 * carries its parent's coverage. A removed profile's objects are left out.
 */
import type { SqlPin } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  PALETTE_KINDS,
  type SqlCachedIndex,
  type SqlCachedObject,
  type SqlObjectLocator,
  type SqlObjectProvider
} from '@renderer/data/queries/catalog/sqlCachedObjects';
import type { CachedCoverageState } from '@shared/providers/catalogCoverage';
import { clickhouseLocatorKeyText } from '@shared/providers/clickhouse/clickhouseLocator';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import { locatorKeyText } from '@shared/providers/postgresql/postgresqlLocator';
import type { BrowseLocator } from '@shared/providers/providerTab';
import { sqliteLocatorKeyText } from '@shared/providers/sqlite/sqliteLocator';
import type { PaletteObject, SqlObjectCandidate } from '../commandPalette.types';

/** A routine's signature in a row title is cut here, with an ellipsis. */
export const SIGNATURE_CHARS = 2000;

export const objectRowId = (providerId: string, connectionId: string, locatorKey: string) =>
  `object:${providerId}:${connectionId}:${locatorKey}`;

/** A routine's argument types, cut to `SIGNATURE_CHARS`. */
export function cutSignature(signature: string): string {
  return signature.length > SIGNATURE_CHARS ? `${signature.slice(0, SIGNATURE_CHARS)}…` : signature;
}

/** The title a row shows: a routine with its argument types. */
function titleOf(name: string, signature: string | undefined): string {
  return signature === undefined ? name : `${name}(${cutSignature(signature)})`;
}

const coverageKey = (connectionId: string, parentKey: string) =>
  `${connectionId}\u0000${parentKey}`;

/** A pin's locator as an object's, with its key text; null for a pin of no palette kind. */
function pinnedObject(
  pin: SqlPin
): { providerId: SqlObjectProvider; locator: SqlObjectLocator; key: string } | null {
  const { locator } = pin;
  if (pin.providerId === 'redis' || locator.providerId === 'redis') return null;
  const providerId = locator.providerId;
  if (!PALETTE_KINDS[providerId].includes(locator.kind) || !('name' in locator)) return null;
  if (locator.providerId === 'postgresql') {
    return { providerId, locator, key: locatorKeyText(locator) };
  }
  if (locator.providerId === 'clickhouse') {
    return { providerId, locator, key: clickhouseLocatorKeyText(locator) };
  }
  if (locator.kind !== 'table' && locator.kind !== 'view') return null;
  return {
    providerId,
    locator: { ...locator, kind: locator.kind },
    key: sqliteLocatorKeyText(locator)
  };
}

/** The database, the schema and the plain name a locator names. */
function placeOf(locator: SqlObjectLocator): {
  database: string;
  schema: string | null;
  name: string;
} {
  if (locator.providerId === 'sqlite')
    return { database: 'main', schema: null, name: locator.name };
  if (locator.providerId === 'clickhouse') {
    return { database: locator.database, schema: null, name: locator.name };
  }
  return { database: locator.database, schema: locator.schema, name: locator.name };
}

export interface ObjectCandidateInputs {
  index: SqlCachedIndex | undefined;
  /** Every engine's profile summaries: a row takes its connection's name and colour. */
  profiles: readonly ProfileSummary[];
  pins: readonly SqlPin[];
}

/** The object rows, cached objects first in the index's order, then the pins with no row. */
export function buildObjectCandidates({
  index,
  profiles,
  pins
}: ObjectCandidateInputs): SqlObjectCandidate[] {
  const byId = new Map(profiles.map((profile) => [profile.id, profile]));
  const coverage = new Map<string, ParentCoverage>();
  for (const entry of index?.coverage ?? []) {
    coverage.set(coverageKey(entry.connectionId, entry.parentKey), {
      state: entry.state,
      ...(entry.missing ? { missing: entry.missing } : {})
    });
  }
  const pinned = new Map<
    string,
    { pin: SqlPin; object: NonNullable<ReturnType<typeof pinnedObject>> }
  >();
  for (const pin of pins) {
    const object = pinnedObject(pin);
    if (object)
      pinned.set(objectRowId(object.providerId, pin.connectionId, object.key), { pin, object });
  }

  const rows: SqlObjectCandidate[] = [];
  const seen = new Set<string>();
  const rowOf = (
    profile: ProfileSummary,
    id: string,
    object: PaletteObject,
    title: string,
    place: { database: string; schema: string | null }
  ): SqlObjectCandidate => ({
    id,
    kind: 'sqlObject',
    category: 'collection',
    connectionId: profile.id,
    connectionName: profile.name,
    ...(profile.color ? { connectionColor: profile.color } : {}),
    dbName: place.database,
    ...(place.schema === null ? {} : { schemaName: place.schema }),
    label: title,
    providerId: object.providerId,
    object,
    ...(pinned.has(id) ? { isPinned: true } : {}),
    ...(object.availability === 'unavailable' ? { unavailableReason: 'Resource unavailable' } : {})
  });

  for (const cached of index?.objects ?? []) {
    const profile = byId.get(cached.connectionId);
    if (!profile) continue;
    const id = objectRowId(cached.providerId, cached.connectionId, cached.locatorKey);
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(
      rowOf(
        profile,
        id,
        objectOfCached(cached, coverage),
        titleOf(cached.name, cached.signature),
        cached
      )
    );
  }

  for (const [id, { pin, object }] of pinned) {
    if (seen.has(id)) continue;
    const profile = byId.get(pin.connectionId);
    if (!profile) continue;
    seen.add(id);
    const place = placeOf(object.locator);
    // The pin's own state: a listing found the object gone, or nothing listed its parent.
    const availability = pin.state === 'unavailable' ? 'unavailable' : 'available';
    const signature =
      object.locator.providerId === 'postgresql' && 'inputTypes' in object.locator
        ? object.locator.inputTypes.map((type) => type.name).join(', ')
        : undefined;
    rows.push(
      rowOf(
        profile,
        id,
        {
          providerId: object.providerId,
          kind: object.locator.kind,
          locator: object.locator,
          locatorKey: object.key,
          ...(signature === undefined ? {} : { signature }),
          coverage: 'never',
          cachedAt: null,
          availability
        },
        titleOf(place.name, signature),
        place
      )
    );
  }
  return rows;
}

/** A parent's coverage as a row carries it: its state, and the kinds no listing covered. */
interface ParentCoverage {
  state: CachedCoverageState;
  missing?: readonly string[];
}

function objectOfCached(
  cached: SqlCachedObject,
  coverage: ReadonlyMap<string, ParentCoverage>
): PaletteObject {
  const parent = coverage.get(coverageKey(cached.connectionId, cached.parentKey));
  return {
    providerId: cached.providerId,
    kind: cached.kind,
    locator: cached.locator,
    locatorKey: cached.locatorKey,
    ...(cached.signature === undefined ? {} : { signature: cached.signature }),
    ...(cached.estimatedRows === undefined ? {} : { estimatedRows: cached.estimatedRows }),
    coverage: parent?.state ?? 'never',
    ...(parent?.missing ? { missing: parent.missing } : {}),
    cachedAt: cached.cachedAt,
    availability: 'available'
  };
}

/** The PostgreSQL kinds a Browse opens; every ClickHouse and SQLite palette kind opens one. */
const POSTGRESQL_RELATIONS: readonly string[] = [
  'table',
  'view',
  'materialized-view',
  'foreign-table'
];

/** The locator a Browse opens for the object; null for a routine, a sequence or a type. */
export function browseLocatorOf(object: { locator: SqlObjectLocator }): BrowseLocator | null {
  const { locator } = object;
  if (locator.providerId === 'postgresql' && !POSTGRESQL_RELATIONS.includes(locator.kind)) {
    return null;
  }
  return locator as BrowseLocator;
}
