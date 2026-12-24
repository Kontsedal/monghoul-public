/**
 * What a SQL write changes outside its own result. After a write that
 * committed, or may have, every client hears that the data changed; after DDL the profile's
 * catalog cache is stale too, and its stored Browse parts go. An unknown outcome invalidates as a
 * committed one would. Nothing runs again.
 *
 * A PostgreSQL write changes the database of its draft only. A ClickHouse write can name another
 * database (`INSERT INTO other.t`), and a materialized view can write on to a third one, so its
 * event names no database: every database of the connection heard it.
 * The ClickHouse edit snapshots of the connection end for the same reason.
 *
 * A maintenance command is DDL to the classifiers, but it changes statistics, storage or a view's
 * rows, never which objects exist or their columns, so it leaves the catalog current: an ANALYZE
 * must not mark every open level of the tree stale.
 */

import type { AtomicEvent } from '@shared/events';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { SqlDescriptionStore } from '../catalog/sqlDescriptionStore';

/**
 * ANALYZE, VACUUM, REINDEX, CLUSTER, REFRESH MATERIALIZED VIEW and ClickHouse's OPTIMIZE TABLE. A
 * PostgreSQL result's command is the driver's tag, whose first word only it keeps: the tag of
 * REFRESH MATERIALIZED VIEW reads `REFRESH`.
 */
const MAINTENANCE_COMMAND = /^(ANALYZE|VACUUM|REINDEX|CLUSTER|OPTIMIZE|REFRESH)\b/i;

/** Whether a write's command is maintenance, which changes no object of the catalog. */
export function isMaintenanceCommand(command: string | undefined): boolean {
  return command !== undefined && MAINTENANCE_COMMAND.test(command.trim());
}

export function sqlWriteEffects(deps: {
  /** The catalog listing the clients read again after DDL. */
  listing: 'postgresql' | 'clickhouse' | 'sqlite';
  cache: { markProfileStale(connectionId: string): void };
  broadcast: (event: AtomicEvent) => void;
  /** The edit snapshots of the database end: their row versions may be gone. */
  edits?: { endDatabase(connectionId: string, database: string): void };
  /** The stored Browse parts: a DDL can change any object's columns. */
  descriptions?: Pick<SqlDescriptionStore, 'forgetProfile'>;
  /** A write can reach any database of the connection (ClickHouse): the event names none. */
  wholeConnection?: boolean;
}): (input: { profile: { id: string }; request: { database: string } }, result: SqlResult) => void {
  return (input, result) => {
    const connectionId = input.profile.id;
    deps.edits?.endDatabase(connectionId, input.request.database);
    deps.broadcast({
      type: 'providerData:changed',
      payload: {
        connectionId,
        ...(deps.wholeConnection ? {} : { database: input.request.database }),
        operationId: result.operationId
      }
    });
    if (result.statementClass !== 'ddl' || isMaintenanceCommand(result.command)) return;
    deps.cache.markProfileStale(connectionId);
    deps.descriptions?.forgetProfile(connectionId);
    deps.broadcast({
      type: 'providerCatalog:invalidate',
      payload: { connectionId, listing: deps.listing, parentKey: '', ddl: true }
    });
  };
}
