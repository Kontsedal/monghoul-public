/**
 * The `mongodb.databaseMap` feature.
 *
 * The Database Map's server work. A scan and a check lease an admin client: opened for the
 * configuration the caller read, refused when an edit ended it, closed when the caller's signal
 * aborts and on release. The reference lookup runs on the runtime's pool under the request's
 * signal and registers nothing, as the users reads do.
 *
 * `DatabaseMapModel` stays the one registry of runs and map rows that both transports share. Each
 * entry resolves this feature first and hands it to the model.
 */
import type { ConnectionData } from '@shared/connectionTypes';
import { SCAN_LIMITS } from '@shared/databaseMap/databaseMap';
import type { Document } from 'mongodb';
import { withAbort } from '../platform/abort';
import type { AdminClientLease, AdminClients } from '../providers/mongodb/client/adminClients';
import type { ConnectionPool } from '../providers/mongodb/client/connectionPool';

/** The document a reference in a result names. */
export interface ReferenceTarget {
  dbName: string;
  collection: string;
  path: string;
  /** The cell's value, decoded from its Extended JSON. */
  value: unknown;
}

export class DatabaseMapFeature {
  private readonly adminClients: Pick<AdminClients, 'acquire'>;
  private readonly pool: Pick<ConnectionPool, 'getOrCreate'>;
  private readonly now: () => number;

  constructor(deps: {
    adminClients: Pick<AdminClients, 'acquire'>;
    pool: Pick<ConnectionPool, 'getOrCreate'>;
    now?: () => number;
  }) {
    this.adminClients = deps.adminClients;
    this.pool = deps.pool;
    this.now = deps.now ?? Date.now;
  }

  /**
   * A connected admin client for a scan or a check. Refused for a configuration an edit
   * ended; `signal` stops the open, and once it is open an abort closes it.
   */
  openClient(connection: ConnectionData, signal: AbortSignal): Promise<AdminClientLease> {
    return this.adminClients.acquire(connection, signal);
  }

  /**
   * One `findOne` on the runtime's pool, with the scan's per-command time limit. `ms` counts the
   * read, not the pool's connect.
   */
  async followReference(
    connection: ConnectionData,
    target: ReferenceTarget,
    signal: AbortSignal
  ): Promise<{ document: Document | null; ms: number }> {
    signal.throwIfAborted();
    const client = await this.pool.getOrCreate(connection, signal);
    const started = this.now();
    const document = await withAbort(
      client
        .db(target.dbName)
        .collection(target.collection)
        .findOne({ [target.path]: target.value }, { maxTimeMS: SCAN_LIMITS.commandMs }),
      signal
    );
    return { document, ms: this.now() - started };
  }
}
