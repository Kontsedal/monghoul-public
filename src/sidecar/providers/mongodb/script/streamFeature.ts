/**
 * The `mongodb.stream` feature.
 *
 * The export of a query tab's results re-runs the tab's code with the limits bypassed and streams
 * every document to a file. The feature runs it on the runtime's pool under the borrowed signal,
 * and settles the operations the code leaves pending. It answers a handle that the export
 * reads, and the entry registers the handle's close as a cleanup, so the cursor closes on every
 * exit.
 */
import { type ConnectionData, DEFAULT_TIMEOUT_MS } from '../../../connections/connectionsModel';
import type { FeatureContext } from '../../../operations/outerOperation';
import { withAbort } from '../../../platform/abort';
import type { ConnectionPool } from '../client/connectionPool';
import { createDbProxy } from './dbProxy/dbProxy';
import { createWriteGuard } from './dbProxy/writeGuard';
import { runScript, type ScriptRun } from './worker/scriptHost';

/** What the export reads: the documents, the collection name, and a close for the cursor. */
export interface QueryStream {
  documents: AsyncIterable<unknown> | Iterable<unknown>;
  collectionName: string | undefined;
  /** Closes the cursor and the sandbox timers. Safe to call more than once. */
  close(): Promise<void>;
}

export interface StreamRequest {
  database: string;
  code: string;
  readPreference?: string;
}

export class StreamFeature {
  private readonly pool: Pick<ConnectionPool, 'getOrCreate'>;

  constructor(deps: { pool: Pick<ConnectionPool, 'getOrCreate'> }) {
    this.pool = deps.pool;
  }

  /**
   * Runs the code with `.limit()`, `.skip()` and outer `$limit` and `$skip` stages dropped, and
   * answers its documents. A stop closes the handle at once, so a pending batch read ends.
   */
  async open(
    connection: ConnectionData,
    request: StreamRequest,
    context: FeatureContext
  ): Promise<QueryStream> {
    const { signal } = context;
    signal.throwIfAborted();
    const timeout = connection.timeout ?? DEFAULT_TIMEOUT_MS;
    const client = await this.pool.getOrCreate(connection, signal);

    const dbOptions: Record<string, unknown> = {};
    if (request.readPreference) dbOptions['readPreference'] = request.readPreference;
    const db = client.db(request.database, dbOptions as never);
    const {
      proxy: trackedDb,
      getCollectionName,
      settlePending,
      closeOpened
    } = createDbProxy(db, signal, {
      bypassLimits: true,
      writeGuard: createWriteGuard({
        connectionName: connection.name,
        writeProtection: connection.writeProtection,
        dbName: request.database
      }),
      openSiblingDb: (name) => client.db(name)
    });

    return this.openInWorker(request, timeout, signal, {
      db: trackedDb,
      getCollectionName,
      settlePending,
      closeOpened
    });
  }

  /** The code in its own worker: the export reads the cursor it returned, here in the sidecar. */
  private async openInWorker(
    request: StreamRequest,
    timeout: number,
    signal: AbortSignal,
    proxy: {
      db: object;
      getCollectionName(): string | undefined;
      settlePending(): Promise<void>;
      closeOpened(): Promise<void>;
    }
  ): Promise<QueryStream> {
    const script = runScript({
      db: proxy.db,
      database: request.database,
      onLog: () => {},
      data: { code: request.code, database: request.database, origin: 'user', timeoutMs: timeout }
    });
    const stop = () => script.terminate();
    signal.addEventListener('abort', stop, { once: true });
    let closing: Promise<void> | undefined;
    const close = () => {
      closing ??= (async () => {
        signal.removeEventListener('abort', stop);
        script.terminate();
        await proxy.settlePending();
        await proxy.closeOpened();
      })();
      return closing;
    };
    try {
      const end = await script.ended;
      await withAbort(proxy.settlePending(), signal);
      signal.throwIfAborted();
      let documents: AsyncIterable<unknown> | Iterable<unknown>;
      if (end.kind === 'cursor') {
        const cursor = end.cursor as AsyncIterable<unknown> & { next(): Promise<unknown> };
        documents = end.maps > 0 ? mappedIn(script, end.id, cursor) : cursor;
      } else if (Array.isArray(end.value)) {
        documents = end.value;
      } else {
        const value = end.value;
        throw new Error(
          `Result is not exportable as a stream — got ${typeof value === 'object' && value !== null ? 'object' : typeof value}. Expected a cursor or array.`
        );
      }
      return { documents, collectionName: proxy.getCollectionName(), close };
    } catch (error) {
      await close();
      throw signal.aborted ? (signal.reason ?? error) : error;
    }
  }
}

/** The documents of a cursor the sidecar holds, with the script's `map` functions applied. */
async function* mappedIn(
  script: ScriptRun,
  id: number,
  cursor: { next(): Promise<unknown> }
): AsyncGenerator<unknown> {
  for (;;) {
    const docs: unknown[] = [];
    while (docs.length < 1000) {
      const doc = await cursor.next();
      if (doc === null) break;
      docs.push(doc);
    }
    if (docs.length > 0) yield* await script.mapDocs(id, docs);
    if (docs.length < 1000) return;
  }
}
