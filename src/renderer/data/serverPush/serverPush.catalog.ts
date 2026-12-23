/**
 * The events of the connection tree: the profiles, their status, the catalog listings and the pins.
 * Each one makes the reads of what changed read again.
 */
import { clickhouseListingQuery } from '@renderer/data/queries/catalog/clickhouseCatalog';
import {
  postgresqlListingQuery,
  sqlPinsQuery,
  sqlProfileViewQuery
} from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  cachedResourcesQuery,
  catalogDescriptionsQuery,
  catalogListQuery
} from '@renderer/data/queries/catalog/providerCatalog';
import { redisListingQuery } from '@renderer/data/queries/catalog/redisCatalog';
import {
  cachedSqlDatabasesQuery,
  cachedSqlObjectsQuery,
  paletteDatabasesQuery
} from '@renderer/data/queries/catalog/sqlCachedObjects';
import { sqliteListingQuery } from '@renderer/data/queries/catalog/sqliteCatalog';
import {
  connectionStatusesQuery,
  dbSchemasQuery,
  indexesQuery,
  pinnedCollectionsQuery
} from '@renderer/data/queries/connections/connectionTree';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { sidebarTreeQuery } from '@renderer/data/queries/sidebarTree';
import type { AppDeps, TrpcClient } from '@renderer/platform/deps';
import type { AtomicEvent } from '@shared/types';

/** Every catalog read: a broad tree event, or a profile deleted or edited. */
function invalidateCatalog(trpc: TrpcClient): void {
  bindFor(trpc, catalogListQuery).invalidateAll();
  bindFor(trpc, catalogDescriptionsQuery).invalidateAll();
  bindFor(trpc, cachedResourcesQuery).invalidate();
  bindFor(trpc, cachedSqlObjectsQuery).invalidate();
  bindFor(trpc, cachedSqlDatabasesQuery).invalidate();
  bindFor(trpc, paletteDatabasesQuery).invalidate();
}

/** Whether the event was one of these. */
export function applyCatalogEvent(
  type: AtomicEvent['type'],
  payload: unknown,
  { trpc, events }: Pick<AppDeps, 'trpc' | 'events'>
): boolean {
  switch (type) {
    case 'connectionStatus:changed':
      // One of `getConnectionStatuses`'s two invalidators. Fire-and-forget.
      bindFor(trpc, connectionStatusesQuery).invalidate();
      return true;

    // Any write that may change the tree: every listing is re-read.
    case 'connectionTree:invalidate':
      invalidateCatalog(trpc);
      // Hover card, palette and schema modal read stored schemas there.
      bindFor(trpc, dbSchemasQuery).invalidateAll();
      return true;

    // The profiles read also writes the summaries.
    case 'providerProfiles:invalidate': {
      bindFor(trpc, profilesQuery).invalidate();
      invalidateCatalog(trpc);
      // A saved name or a deleted row changes the connections section in every window.
      bindFor(trpc, sidebarTreeQuery).invalidate('connections');
      // Only a delete changes favorites and pins.
      if ((payload as { deleted?: boolean } | undefined)?.deleted) {
        bindFor(trpc, favoriteQueriesQuery).invalidate();
        bindFor(trpc, sidebarTreeQuery).invalidate('favorites');
        bindFor(trpc, pinnedCollectionsQuery).invalidate();
        bindFor(trpc, sidebarTreeQuery).invalidate('pinned');
      }
      // An edit starts a new revision, which a PostgreSQL pin's state reads.
      bindFor(trpc, sqlPinsQuery).invalidate();
      // The hover card and the editor's options read a SQL profile's view.
      bindFor(trpc, sqlProfileViewQuery).invalidateAll();
      return true;
    }

    // Only that listing's catalog reads are re-read.
    case 'providerCatalog:invalidate': {
      const listed = payload as {
        connectionId: string;
        listing:
          | 'databases'
          | 'collections'
          | 'indexes'
          | 'postgresql'
          | 'clickhouse'
          | 'sqlite'
          | 'redis';
        database?: string;
        collection?: string;
      };
      // The open listings reread the local cache, at no server cost.
      if (
        listed.listing === 'clickhouse' ||
        listed.listing === 'postgresql' ||
        listed.listing === 'sqlite'
      ) {
        events.sqlCatalogChanged.emit({ connectionId: listed.connectionId });
        // A DDL statement made every listing stale: the open levels list again.
        if ((payload as { ddl?: true }).ddl) {
          events.sqlCatalogDdl.emit({ connectionId: listed.connectionId });
        }
      }
      // A SQLite DDL marked the file's listing stale: the next read lists the file.
      if (listed.listing === 'sqlite') {
        bindFor(trpc, sqliteListingQuery).invalidateAll();
        bindFor(trpc, sqlPinsQuery).invalidate();
        bindFor(trpc, cachedSqlObjectsQuery).invalidate();
        return true;
      }
      if (listed.listing === 'clickhouse') {
        bindFor(trpc, clickhouseListingQuery).invalidateAll();
        bindFor(trpc, sqlPinsQuery).invalidate();
        // The palette's objects read the same cache.
        bindFor(trpc, cachedSqlObjectsQuery).invalidate();
        bindFor(trpc, cachedSqlDatabasesQuery).invalidate();
        bindFor(trpc, paletteDatabasesQuery).invalidate();
        return true;
      }
      // The tree and the AI Access picker reread Redis databases.
      if (listed.listing === 'redis') {
        bindFor(trpc, redisListingQuery).invalidateAll();
        bindFor(trpc, cachedSqlDatabasesQuery).invalidate();
        bindFor(trpc, paletteDatabasesQuery).invalidate();
        return true;
      }
      if (listed.listing === 'postgresql') {
        bindFor(trpc, postgresqlListingQuery).invalidateAll();
        // A pin's state and the palette's objects read the same cache.
        bindFor(trpc, sqlPinsQuery).invalidate();
        bindFor(trpc, cachedSqlObjectsQuery).invalidate();
        bindFor(trpc, cachedSqlDatabasesQuery).invalidate();
        bindFor(trpc, paletteDatabasesQuery).invalidate();
        return true;
      }
      const { connectionId } = listed;
      const database = listed.database ?? '';
      if (listed.listing === 'databases') {
        // The listing writes the server version into the profile.
        bindFor(trpc, profilesQuery).invalidate();
        bindFor(trpc, catalogListQuery).invalidate(connectionId, null);
        bindFor(trpc, catalogDescriptionsQuery).invalidate(connectionId, null);
        bindFor(trpc, cachedResourcesQuery).invalidate();
      } else if (listed.listing === 'collections') {
        bindFor(trpc, catalogListQuery).invalidate(connectionId, database);
        bindFor(trpc, catalogDescriptionsQuery).invalidate(connectionId, database);
        // The databases' descriptions carry each database's collection count.
        bindFor(trpc, catalogDescriptionsQuery).invalidate(connectionId, null);
        bindFor(trpc, cachedResourcesQuery).invalidate();
      } else {
        bindFor(trpc, catalogDescriptionsQuery).invalidate(connectionId, database);
        // The only invalidator of `getIndexes`, keyed to the collection.
        bindFor(trpc, indexesQuery).invalidate(connectionId, database, listed.collection ?? '');
      }
      return true;
    }

    case 'pinnedCollections:added': {
      // Invalidate rather than patch — the event carries no DB-generated id to insert with.
      bindFor(trpc, pinnedCollectionsQuery).invalidate();
      bindFor(trpc, sidebarTreeQuery).invalidate('pinned');
      return true;
    }

    case 'pinnedCollections:removed': {
      bindFor(trpc, pinnedCollectionsQuery).invalidate();
      bindFor(trpc, sidebarTreeQuery).invalidate('pinned');
      return true;
    }

    // The palette's index is old.
    case 'providerCatalog:coverage':
      bindFor(trpc, cachedSqlObjectsQuery).invalidate();
      // A tree options write changes which databases the palette lists.
      bindFor(trpc, paletteDatabasesQuery).invalidate();
      return true;

    // A PostgreSQL pin was added or removed: its row and its node.
    case 'providerPins:changed':
      bindFor(trpc, sqlPinsQuery).invalidate();
      bindFor(trpc, sidebarTreeQuery).invalidate('pinned');
      return true;

    case 'pinnedCollections:invalidate':
      bindFor(trpc, pinnedCollectionsQuery).invalidate();
      bindFor(trpc, sidebarTreeQuery).invalidate('pinned');
      return true;

    default:
      return false;
  }
}
