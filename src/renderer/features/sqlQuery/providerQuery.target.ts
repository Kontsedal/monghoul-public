/**
 * The draft's target lists: the databases of the draft's profile and, for an engine with schemas,
 * the schemas of the draft's database. Each list is the engine's cached catalog listing, which the
 * client adapter names (`catalog`); an engine with no catalog lists nothing, and the toolbar then
 * shows the current names only.
 */
import { type Ctx, computed, createQuery, type ReadSignal } from '@kontsedal/olas-core';
import {
  type ClickhouseListingRequest,
  clickhouseListingQuery
} from '@renderer/data/queries/catalog/clickhouseCatalog';
import {
  type PostgresqlListing,
  type PostgresqlListingRequest,
  postgresqlListingQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { TrpcClient } from '@renderer/platform/deps';
import { sqlClientAdapterOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { CH_SYSTEM_DATABASES } from '@shared/providers/clickhouse/clickhouseLimits';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';

export interface DraftTargetInputs {
  connectionId: ReadSignal<string | undefined>;
  /** The profile's revision, when the profile list holds the draft's profile. */
  revision: ReadSignal<number | undefined>;
  providerId: ReadSignal<string | undefined>;
  /** The request the user edits. */
  request: ReadSignal<SqlRequest | null>;
}

/** The root listing of a profile: its databases. */
function rootListing(connectionId: string, revision: number) {
  return {
    connectionId,
    revision,
    parent: null,
    parentKey: 'root',
    kinds: undefined,
    showSystem: false
  };
}

/** The names to offer, the current one first when the cache does not hold it. */
const withCurrent = (names: string[], current: string | null): string[] =>
  current === null || names.includes(current) ? names : [current, ...names];

export function createDraftTarget(ctx: Ctx, inputs: DraftTargetInputs) {
  const catalog = computed(() => sqlClientAdapterOf(inputs.providerId.value)?.catalog);
  const root = computed(() => {
    const id = inputs.connectionId.value;
    const revision = inputs.revision.value;
    return id === undefined || revision === undefined ? null : rootListing(id, revision);
  });
  // The target alone, so the lists do not change with each keystroke.
  const currentDatabase = computed(() => inputs.request.value?.database ?? null);
  const currentSchema = computed(() => inputs.request.value?.schema ?? null);

  const postgresqlDatabases = createQuery(ctx, postgresqlListingQuery, {
    key: () => [root.value, 1] as [PostgresqlListingRequest, number],
    enabled: () => root.value !== null && catalog.value === 'postgresql'
  });
  const clickhouseDatabases = createQuery(ctx, clickhouseListingQuery, {
    key: () => [root.value, 1] as [ClickhouseListingRequest, number],
    enabled: () => root.value !== null && catalog.value === 'clickhouse'
  });

  /** The schema listing of the draft's database, for an engine with schemas. */
  const schemaRequest = computed<PostgresqlListingRequest | null>(() => {
    const listing = root.value;
    const database = currentDatabase.value;
    if (listing === null || database === null || catalog.value !== 'postgresql') return null;
    const parent = { version: 1, providerId: 'postgresql', kind: 'database', database } as const;
    return { ...listing, parent, parentKey: postgresqlLocatorKey(parent) };
  });
  const schemaListing = createQuery(ctx, postgresqlListingQuery, {
    key: () => [schemaRequest.value, 1] as [PostgresqlListingRequest, number],
    enabled: () => schemaRequest.value !== null
  });

  const databases = computed(() => {
    const listing =
      catalog.value === 'clickhouse'
        ? clickhouseDatabases.data.value
        : catalog.value === 'postgresql'
          ? postgresqlDatabases.data.value
          : undefined;
    return withCurrent(
      (listing?.items ?? []).map((item) => item.name),
      currentDatabase.value
    );
  });
  // The listing keeps the last database's answer while the new one loads, so only the rows of
  // the request's database count.
  const schemas = computed(() => {
    const request = schemaRequest.value;
    return withCurrent(
      (schemaListing.data.value?.items ?? [])
        .filter((item) => item.parentKey === request?.parentKey)
        .map((item) => item.name),
      currentSchema.value
    );
  });

  return {
    databases,
    schemas,
    /** The schema listing of the draft's database: completion reads its `hasMore`. */
    schemaListing: schemaListing.data as ReadSignal<PostgresqlListing | undefined>,
    /** Whether the engine has a schema level: the toolbar shows the schema picker. */
    hasSchemas: computed(() => sqlClientAdapterOf(inputs.providerId.value)?.schemas === true)
  };
}

export type DraftTarget = ReturnType<typeof createDraftTarget>;

/** The database names of a profile, and whether the listing holds all of them. */
export interface DatabaseNames {
  names: string[];
  /** The cache listed the whole root and holds it on one page: a name not in it is not there. */
  complete: boolean;
}

/**
 * The database names of another profile of the engine, from its cached root listing; no names when
 * it cannot be read (a password to type, the server away) or the engine has no catalog. A move
 * keeps the draft's database unless a complete listing does not have it. The listing hides
 * ClickHouse's system databases, which every ClickHouse server has, so they count as listed.
 */
export async function databaseNamesOf(
  trpc: TrpcClient,
  providerId: string | undefined,
  connectionId: string,
  revision: number
): Promise<DatabaseNames> {
  const catalog = sqlClientAdapterOf(providerId)?.catalog;
  const listing = rootListing(connectionId, revision);
  const answer =
    catalog === 'postgresql'
      ? await bindFor(trpc, postgresqlListingQuery)
          .prefetch(listing, 1)
          .catch(() => undefined)
      : catalog === 'clickhouse'
        ? await bindFor(trpc, clickhouseListingQuery)
            .prefetch(listing, 1)
            .catch(() => undefined)
        : undefined;
  // A SQLite profile has one database, its main file.
  if (catalog === 'sqlite') return { names: ['main'], complete: true };
  if (!answer) return { names: [], complete: false };
  const names = answer.items.map((item) => item.name);
  return {
    names: catalog === 'clickhouse' ? [...names, ...CH_SYSTEM_DATABASES] : names,
    complete: answer.coverage === 'complete' && !answer.hasMore && !answer.listingError
  };
}
