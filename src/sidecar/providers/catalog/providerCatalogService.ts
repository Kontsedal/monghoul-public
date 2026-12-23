/**
 * The owner of every MongoDB catalog refresh.
 *
 * A refresh lists one parent on the server (a profile's databases, a database's collections or a
 * collection's indexes) and commits the listing through the catalog model. Each one:
 *
 * 1. registers one `sync` operation with the profile's ID, so a delete, a disconnect, an edit of
 *    the client and an MCP stop (for an MCP call) cancel it;
 * 2. takes the next generation of its listing; a newer refresh of the same listing aborts the
 *    older one's reads, and the older caller answers the newer one's outcome;
 * 3. reads through the profile's catalog client (`CatalogClients`);
 * 4. with no `await` between: checks that it is still the newest, that it was not cancelled and
 *    that the pool does not call its revision stale, then commits and sends one event.
 *
 * A failed or cancelled refresh writes nothing and sends nothing; the cache keeps what it had.
 * A refresh whose operation was stopped rejects with `CatalogRefreshCancelledError`, so a
 * caller can tell a stop from a failure by its code.
 */
import type { ConnectionData } from '@shared/connectionTypes';
import type { AtomicEvent } from '@shared/events';
import type { MongoClient } from 'mongodb';
import { nanoid } from 'nanoid';
import type { OperationsModel } from '../../operations/operationsModel';
import { withOperation } from '../../operations/withOperation';
import { withAbort } from '../../platform/abort';
import { logger, serializeError } from '../../platform/logger';
import { readCollections, readDatabases, readIndexes } from '../mongodb/catalog/catalogReads';
import type { CatalogListingKind, MongoCatalogModel } from '../mongodb/catalog/mongoCatalogModel';
import type { CatalogClients } from '../mongodb/client/catalogClients';
import { CatalogRefreshCancelledError } from '../providerUnavailable';

/** The reason an older refresh's reads stop when a newer one of its listing starts. */
class Superseded extends Error {
  constructor() {
    super('A newer refresh of this list started');
    this.name = 'Superseded';
  }
}

interface Running {
  generation: number;
  controller: AbortController;
  outcome: Promise<void>;
  /** Set when the refresh's own operation was stopped. */
  cancelled: boolean;
  /** The refresh's own operation signal, once its operation runs. */
  operationSignal?: AbortSignal;
}

type Target = { listing: CatalogListingKind; database?: string; collection?: string };

export interface ProviderCatalogServiceDeps {
  catalogModel: MongoCatalogModel;
  operationsModel: OperationsModel;
  catalogClients: CatalogClients;
  /** Throws `StaleProfileRevisionError` when an edit of the client ended `connection`'s revision. */
  assertCurrent(connection: ConnectionData): void;
  broadcast(event: AtomicEvent): void;
}

export class ProviderCatalogService {
  private readonly deps: ProviderCatalogServiceDeps;
  /** The newest generation of each listing, and the refresh that holds it while it runs. */
  private readonly generations = new Map<string, number>();
  private readonly running = new Map<string, Running>();

  constructor(deps: ProviderCatalogServiceDeps) {
    this.deps = deps;
  }

  /** Lists the profile's databases and commits them, with the server version. */
  refreshDatabases(connection: ConnectionData): Promise<void> {
    return this.refresh(
      connection,
      { listing: 'databases' },
      `Syncing databases: ${connection.name}`,
      async (client, signal) => {
        const { names, serverVersion } = await readDatabases(client, signal);
        return () =>
          this.deps.catalogModel.syncDatabases({
            connectionId: connection.id,
            databases: names,
            serverVersion
          });
      }
    );
  }

  /**
   * Lists a database's collections and commits them. A listing that added the database's row
   * also says so to the tree.
   */
  refreshCollections(connection: ConnectionData, dbName: string): Promise<void> {
    return this.refresh(
      connection,
      { listing: 'collections', database: dbName },
      `Syncing collections: ${dbName}`,
      async (client, signal) => {
        const collections = await readCollections(client, dbName, signal);
        return async () => {
          const { addedDatabase } = await this.deps.catalogModel.syncCollections({
            connectionId: connection.id,
            dbName,
            collections
          });
          if (addedDatabase) this.announce(connection.id, { listing: 'databases' });
        };
      }
    );
  }

  /**
   * Lists a collection's indexes and commits them. When the cache has no row for the collection,
   * it lists the database's collections first, so an assistant can read the indexes of a
   * collection it just created. The check comes before any operation, so the footer shows no
   * failed attempt.
   */
  async refreshIndexes(
    connection: ConnectionData,
    dbName: string,
    collectionName: string
  ): Promise<void> {
    if (!this.deps.catalogModel.hasCollection(connection.id, dbName, collectionName)) {
      await this.refreshCollections(connection, dbName);
    }
    await this.refreshIndexesOnce(connection, dbName, collectionName);
  }

  /**
   * The refresh after a write the user asked for (a create, a drop, a rename, an index change).
   * The write already happened, so a refresh that fails or is stopped does not fail it: the
   * listing becomes `stale`, the tree hears about it, and the reason goes to the log.
   */
  async refreshAfterWrite(connection: ConnectionData, target: Target): Promise<void> {
    try {
      if (target.listing === 'databases') await this.refreshDatabases(connection);
      else if (target.listing === 'collections') {
        await this.refreshCollections(connection, target.database ?? '');
      } else {
        await this.refreshIndexes(connection, target.database ?? '', target.collection ?? '');
      }
    } catch (error) {
      logger.info(
        { connectionId: connection.id, listing: target.listing, error: serializeError(error) },
        'The refresh after a write did not commit; the list is marked stale'
      );
      this.deps.catalogModel.markStale(
        connection.id,
        target.listing,
        target.database,
        target.collection
      );
      this.announce(connection.id, target);
    }
  }

  private refreshIndexesOnce(
    connection: ConnectionData,
    dbName: string,
    collectionName: string
  ): Promise<void> {
    return this.refresh(
      connection,
      { listing: 'indexes', database: dbName, collection: collectionName },
      `Syncing indexes: ${dbName}.${collectionName}`,
      async (client, signal) => {
        const indexes = await readIndexes(client, dbName, collectionName, signal);
        return async () => {
          if (
            !this.deps.catalogModel.replaceIndexes(connection.id, dbName, collectionName, indexes)
          ) {
            throw new UncachedCollection(collectionName);
          }
        };
      }
    );
  }

  private refresh(
    connection: ConnectionData,
    target: { listing: CatalogListingKind; database?: string; collection?: string },
    title: string,
    read: (client: MongoClient, signal: AbortSignal) => Promise<() => Promise<void> | void>
  ): Promise<void> {
    const key = JSON.stringify([
      connection.id,
      target.listing,
      target.database ?? '',
      target.collection ?? ''
    ]);
    const generation = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, generation);
    // A newer refresh stops the older one's reads; the older caller then answers this outcome.
    this.running.get(key)?.controller.abort(new Superseded());
    const controller = new AbortController();
    const operationId = nanoid();
    const running: Running = {
      generation,
      controller,
      outcome: Promise.resolve(),
      cancelled: false
    };
    running.outcome = withOperation(
      this.deps.operationsModel,
      { id: operationId, kind: 'sync', title, connectionId: connection.id },
      async (operationSignal) => {
        running.operationSignal = operationSignal;
        const signal = AbortSignal.any([operationSignal, controller.signal]);
        try {
          const lease = await this.deps.catalogClients.acquire(connection, signal);
          try {
            const commit = await read(lease.client, signal);
            // From here to the commit nothing awaits, so no other write of this listing can
            // land between the checks and the write.
            if (this.generations.get(key) !== generation) throw new Superseded();
            signal.throwIfAborted();
            this.deps.assertCurrent(connection);
            await commit();
          } finally {
            await lease.release();
          }
        } catch (error) {
          // Replaced by a newer refresh of the same listing: this caller, and its operation,
          // answer the newer one's outcome. A stop or a failure goes on as it is.
          const newer = this.running.get(key);
          const replaced =
            error instanceof Superseded || controller.signal.reason instanceof Superseded;
          if (replaced && !operationSignal.aborted && newer && newer.generation > generation) {
            try {
              // This caller's own stop still ends its wait.
              await withAbort(newer.outcome, operationSignal);
              return;
            } catch (newerError) {
              // The newer refresh was stopped, not this one: this one ends cancelled too, never
              // as a failure nobody caused.
              if (newer.cancelled && !operationSignal.aborted) {
                this.deps.operationsModel.stop(operationId);
              }
              throw newerError;
            }
          }
          running.cancelled = operationSignal.aborted;
          throw error;
        }
        this.announce(connection.id, target);
      }
    ).catch((error: unknown) => {
      // `withOperation` rethrows a stopped operation's own reason, a plain error; the code says
      // the refresh was stopped, not that it failed.
      if (running.operationSignal?.aborted) throw new CatalogRefreshCancelledError();
      throw error;
    });
    this.running.set(key, running);
    return running.outcome.finally(() => {
      if (this.running.get(key) === running) this.running.delete(key);
    });
  }

  /** The one event of a committed listing. */
  private announce(
    connectionId: string,
    target: { listing: CatalogListingKind; database?: string; collection?: string }
  ): void {
    this.deps.broadcast({
      type: 'providerCatalog:invalidate',
      payload: { connectionId, ...target }
    });
  }
}

/** The cache has no row for the collection an index listing is for. */
class UncachedCollection extends Error {
  constructor(collectionName: string) {
    super(`Collection ${collectionName} not found`);
    this.name = 'UncachedCollection';
  }
}
