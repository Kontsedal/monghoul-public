/**
 * Where the tree select's names come from: the catalog cache the sidebar's listings wrote, and,
 * while the connection is open, the server (`providerCatalog.listChildren` with `refresh`).
 *
 * `read` reads one container from the cache and reaches no server. `list` lists it on the server,
 * which writes the cache as the sidebar's listing does. The editor calls `list` only while the
 * connection is open, so the form never connects by itself. A source answers `undefined` names
 * for a container never listed, so the form can tell it from an empty one.
 */

import { fetchListing } from '@renderer/data/queries/catalog/providerCatalog';
import {
  fetchCachedSqlListing,
  refreshSqlPage,
  type SqlListingRequest
} from '@renderer/data/queries/catalog/sqlCatalog';
import type { TrpcClient } from '@renderer/platform/deps';
import { CLICKHOUSE_OBJECT_GROUPS } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseDatabaseLocator,
  clickhouseLocatorKey
} from '@shared/providers/clickhouse/clickhouseNavigation';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  POSTGRESQL_RELATION_GROUPS,
  postgresqlLocatorKey
} from '@shared/providers/postgresql/postgresqlNavigation';

/** The most pages one container reads: 10 of 200 server rows, or of 500 cached ones. */
const MAX_PAGES = 10;

export interface TreeFilterSource {
  /** The cached names of a container, or undefined when it was never listed. */
  read(path: readonly string[], signal: AbortSignal): Promise<readonly string[] | undefined>;
  /** Lists a container on the server and answers its names. */
  list(path: readonly string[], signal: AbortSignal): Promise<readonly string[]>;
}

/** MongoDB's source: one listing per level, the databases or a database's collections. */
export function mongoTreeFilterSource(trpc: TrpcClient, connectionId: string): TreeFilterSource {
  return {
    async read(path, signal) {
      const page = await fetchListing(trpc, connectionId, path[0] ?? null, { signal });
      return page.listing.state === 'never' ? undefined : page.items.map((item) => item.name);
    },
    async list(path, signal) {
      const page = await fetchListing(trpc, connectionId, path[0] ?? null, {
        refresh: true,
        signal
      });
      return page.items.map((item) => item.name);
    }
  };
}

type Request = SqlListingRequest<unknown, string>;

/** The listings of one SQL container: one request, or one per kind group. */
function sqlRequests(
  providerId: 'postgresql' | 'clickhouse',
  base: { connectionId: string; revision: number; showSystem: boolean },
  path: readonly string[]
): Request[] {
  const of = (parent: unknown, parentKey: string, kinds: string[] | undefined): Request => ({
    ...base,
    parent,
    parentKey,
    kinds
  });
  if (path.length === 0) {
    // ClickHouse lists every database and its tree's filter hides the system ones.
    return [of(null, 'root', undefined)].map((request) =>
      providerId === 'clickhouse' ? { ...request, showSystem: true } : request
    );
  }
  const [database = '', schema] = path;
  if (providerId === 'clickhouse') {
    const parent = clickhouseDatabaseLocator(database);
    const key = clickhouseLocatorKey(parent as ClickhouseLocator);
    return CLICKHOUSE_OBJECT_GROUPS.map((group) => ({
      ...of(parent, key, [...group.kinds]),
      showSystem: true
    }));
  }
  const db: PostgresqlLocator = {
    version: 1,
    providerId: 'postgresql',
    kind: 'database',
    database
  };
  if (schema === undefined) return [of(db, postgresqlLocatorKey(db), undefined)];
  const parent: PostgresqlLocator = { ...db, kind: 'schema', schema };
  return POSTGRESQL_RELATION_GROUPS.map((group) =>
    of(parent, postgresqlLocatorKey(parent), [...group.kinds])
  );
}

/**
 * A SQL engine's source: PostgreSQL's databases, schemas and relations, ClickHouse's databases
 * and objects. `revision` and `showSystem` are read at each call, so a listing names the profile's
 * revision now and the form's Show system schemas.
 */
export function sqlTreeFilterSource(
  trpc: TrpcClient,
  providerId: 'postgresql' | 'clickhouse',
  connectionId: string,
  current: () => Promise<{ revision: number | undefined; showSystem: boolean }>
): TreeFilterSource {
  const requestsOf = async (path: readonly string[]): Promise<Request[]> => {
    const { revision, showSystem } = await current();
    if (revision === undefined) return [];
    return sqlRequests(providerId, { connectionId, revision, showSystem }, path);
  };
  return {
    async read(path, signal) {
      const requests = await requestsOf(path);
      if (requests.length === 0) return undefined;
      const listings = await Promise.all(
        requests.map((request) =>
          fetchCachedSqlListing<{ name: string }, unknown, string>(
            trpc,
            providerId,
            request,
            MAX_PAGES,
            signal
          )
        )
      );
      if (listings.every((listing) => listing.coverage === 'never')) return undefined;
      return listings.flatMap((listing) => listing.items.map((item) => item.name));
    },
    async list(path, signal) {
      const names: string[] = [];
      for (const request of await requestsOf(path)) {
        let token: string | undefined;
        for (let page = 0; page < MAX_PAGES; page++) {
          const read = await refreshSqlPage<{ name: string }, unknown, string>(
            trpc,
            providerId,
            request,
            token,
            signal
          );
          names.push(...read.items.map((item) => item.name));
          token = read.nextToken ?? undefined;
          if (!token) break;
        }
      }
      return names;
    }
  };
}
