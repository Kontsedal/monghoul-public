import {
  type CollectionSchema,
  countSchemaFields,
  type SchemaCuration,
  type SchemaCurationEdit,
  type SchemaOrigin
} from '@shared/connectionTypes';
import type { MongoClient } from 'mongodb';
import type { ConnectionData } from '../../../connections/connectionsModel';
import type { OperationsModel } from '../../../operations/operationsModel';
import type { FeatureContext } from '../../../operations/outerOperation';
import { logger } from '../../../platform/logger';
import { getTelemetry, sampleSizeBucket, TelemetryEvents } from '../../../telemetry';
import type { DisposeReason } from '../../profile/profileResources';
import { ProfileNotFoundError, StaleProfileRevisionError } from '../../providerUnavailable';
import type { MongoCatalogModel } from '../catalog/mongoCatalogModel';
import type { AdminClients } from '../client/adminClients';
import type { ConnectionPool } from '../client/connectionPool';
import { analyzeDocumentsWithLimit, sampleCollection } from './schemaSampling';
import type { SchemaRef } from './schemaStore';

/** What one analysis is asked to do. */
export type AnalyzeRequest = {
  sampleSize: number;
  origin: SchemaOrigin;
  /**
   * A run the user did not ask for: the query tab's automatic analysis. It samples within a byte
   * and time budget, waits its turn behind other background runs on the connection, joins a run
   * already going for the collection, and is skipped for a while after the collection failed.
   */
  background?: boolean;
};

/** The limits a background run samples within, the way the Map scan limits its own. */
const BACKGROUND_LIMITS = { maxBytes: 16 * 1024 * 1024, maxTimeMS: 30_000, batchSize: 100 };

/** A background run is skipped this long after the collection failed, doubling each time. */
const BACKOFF_BASE_MS = 5 * 60 * 1000;
const BACKOFF_MAX_MS = 60 * 60 * 1000;

export class SchemaSkippedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaSkippedError';
  }
}

function refKey(connectionId: string, dbName: string, collectionName: string): string {
  return JSON.stringify([connectionId, dbName, collectionName]);
}

/**
 * The `schema` feature. An analysis the user or an assistant
 * asked for borrows its entry's operation (`FeatureContext`): its signal closes the sampling
 * cursor, and it reports progress on that operation without registering one. A background run has
 * no operation; it stops on the profile's signal, which the profile generation's end aborts
 * (`stopProfile`).
 */
export class SchemaService {
  private readonly catalogModel: MongoCatalogModel;
  private readonly adminClients: AdminClients;
  private readonly operationsModel?: OperationsModel;
  private readonly now: () => number;
  /** The runtime's query pool, whose open connection a run reuses. */
  private readonly pool?: Pick<ConnectionPool, 'has' | 'getOrCreate'>;
  /** Runs in flight, per collection, so a background request joins one instead of starting another. */
  private readonly running = new Map<string, Promise<CollectionSchema>>();
  /** The tail of each connection's background queue. */
  private readonly backgroundQueue = new Map<string, Promise<unknown>>();
  /** Per collection: when background runs may try again, and how many failures in a row. */
  private readonly backoff = new Map<string, { until: number; failures: number }>();
  /** Per profile: the signal its background runs stop on. A generation end aborts and drops it. */
  private readonly backgroundStops = new Map<string, AbortController>();

  constructor(
    catalogModel: MongoCatalogModel,
    adminClients: AdminClients,
    operationsModel?: OperationsModel,
    options: { now?: () => number; pool?: Pick<ConnectionPool, 'has' | 'getOrCreate'> } = {}
  ) {
    this.catalogModel = catalogModel;
    this.adminClients = adminClients;
    this.operationsModel = operationsModel;
    this.now = options.now ?? Date.now;
    this.pool = options.pool;
  }

  /**
   * The profile's generation ended: its background runs stop. A delete
   * also forgets the profile's runs, queue and backoff entries; the operations a delete
   * stops are the registry's.
   */
  stopProfile(connectionId: string, reason: DisposeReason): void {
    this.backgroundStops.get(connectionId)?.abort(new Error('Schema analysis cancelled'));
    this.backgroundStops.delete(connectionId);
    if (reason !== 'delete') return;
    this.backgroundQueue.delete(connectionId);
    for (const map of [this.running, this.backoff]) {
      for (const key of map.keys()) {
        if ((JSON.parse(key) as string[])[0] === connectionId) map.delete(key);
      }
    }
  }

  private backgroundSignal(connectionId: string): AbortSignal {
    let stop = this.backgroundStops.get(connectionId);
    if (!stop) {
      stop = new AbortController();
      this.backgroundStops.set(connectionId, stop);
    }
    return stop.signal;
  }

  async analyzeSchema(
    connection: ConnectionData,
    dbName: string,
    collectionName: string,
    request: AnalyzeRequest,
    context?: FeatureContext
  ): Promise<CollectionSchema> {
    const key = refKey(connection.id, dbName, collectionName);
    if (!request.background) {
      const signal = context?.signal ?? this.backgroundSignal(connection.id);
      return this.track(
        key,
        this.run(connection, dbName, collectionName, request, signal, context?.operationId)
      );
    }

    const running = this.running.get(key);
    if (running) return running;
    const blocked = this.backoff.get(key);
    if (blocked && blocked.until > this.now()) {
      throw new SchemaSkippedError('Schema analysis skipped after a recent failure');
    }
    const previous = this.backgroundQueue.get(connection.id) ?? Promise.resolve();
    const signal = this.backgroundSignal(connection.id);
    const start = () => this.run(connection, dbName, collectionName, request, signal);
    const run = previous.then(start, start);
    const settled = run.then(
      () => undefined,
      () => undefined
    );
    this.backgroundQueue.set(connection.id, settled);
    void settled.then(() => {
      if (this.backgroundQueue.get(connection.id) === settled)
        this.backgroundQueue.delete(connection.id);
    });
    return this.track(key, run);
  }

  private track(key: string, run: Promise<CollectionSchema>): Promise<CollectionSchema> {
    this.running.set(key, run);
    return run.then(
      (schema) => {
        if (this.running.get(key) === run) this.running.delete(key);
        this.backoff.delete(key);
        return schema;
      },
      (error: unknown) => {
        if (this.running.get(key) === run) this.running.delete(key);
        const cancelled = error instanceof Error && error.message.includes('cancelled');
        if (!cancelled) {
          const failures = (this.backoff.get(key)?.failures ?? 0) + 1;
          const wait = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failures - 1));
          this.backoff.set(key, { until: this.now() + wait, failures });
        }
        throw error;
      }
    );
  }

  /**
   * The client to sample with. An open pooled connection is reused, which is what the tree and
   * every query already hold; otherwise the admin role opens one for this run. It refuses a
   * configuration an edit ended, stops on the signal, and leaks nothing when the open fails.
   * A service built with no pool always uses the admin role.
   */
  private async clientFor(
    connection: ConnectionData,
    signal: AbortSignal
  ): Promise<{ client: MongoClient; release: () => Promise<void> }> {
    const pool = this.pool;
    if (pool?.has(connection.id)) {
      try {
        return { client: await pool.getOrCreate(connection, signal), release: async () => {} };
      } catch (error) {
        // A profile an edit changed or a delete removed is not one to open a client for: the
        // analysis was queued before it. A stop ends the run.
        if (
          signal.aborted ||
          error instanceof StaleProfileRevisionError ||
          error instanceof ProfileNotFoundError
        ) {
          throw error;
        }
        logger.warn({ error, connectionId: connection.id }, 'Pooled client failed; opening one');
      }
    }
    return this.adminClients.acquire(connection, signal);
  }

  private progress(operationId: string | undefined, percent: number, message: string): void {
    if (operationId && this.operationsModel) {
      this.operationsModel.updateProgress(operationId, percent, message);
    }
  }

  private async run(
    connection: ConnectionData,
    dbName: string,
    collectionName: string,
    request: AnalyzeRequest,
    signal: AbortSignal,
    operationId?: string
  ): Promise<CollectionSchema> {
    signal.throwIfAborted();
    const { sampleSize } = request;
    logger.info(
      { dbName, collectionName, sampleSize, origin: request.origin },
      'Starting schema analysis'
    );
    const sampledAt = new Date(this.now()).toISOString();
    this.progress(operationId, 5, `Connecting to ${dbName}.${collectionName}...`);
    const { client, release } = await this.clientFor(connection, signal);
    let stopSampling: (() => void) | undefined;
    const onAbort = () => stopSampling?.();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const collection = client.db(dbName).collection(collectionName);
      this.progress(operationId, 10, `Sampling ${sampleSize.toLocaleString()} documents...`);

      // Stream documents with progress reporting. The signal closes the cursor; a stop that
      // landed before the cursor opened closes it at once.
      const sample = await sampleCollection(collection, sampleSize, {
        promoteValues: false,
        ...(request.background ? BACKGROUND_LIMITS : {}),
        setStop: (stop) => {
          stopSampling = stop;
          if (signal.aborted) stop();
        },
        onDocument: (processedCount) => {
          if (processedCount % 100 === 0 || processedCount === sampleSize) {
            const percentage = Math.min(90, 10 + Math.floor((processedCount / sampleSize) * 70));
            this.progress(
              operationId,
              percentage,
              `Sampled ${processedCount.toLocaleString()} / ${sampleSize.toLocaleString()} documents...`
            );
          }
        }
      });
      if (sample.cancelled) throw new Error('Schema analysis cancelled');
      if (sample.documents.length === 0) throw new Error('No documents found in collection');

      this.progress(
        operationId,
        85,
        `Analyzing ${sample.documents.length.toLocaleString()} documents...`
      );
      const analysis = analyzeDocumentsWithLimit(sample.documents);
      // A view cannot count, and an old server may refuse: the count is a nicety, not the job.
      const documentCount = await collection
        .estimatedDocumentCount({ maxTimeMS: 5000 })
        .catch(() => undefined);
      if (sample.cancelled) throw new Error('Schema analysis cancelled');

      const totalFields = countSchemaFields(analysis.fields);
      this.progress(operationId, 95, `Saving schema (${totalFields} fields)...`);
      const result = await this.catalogModel.schemaStore.commitAnalysis(
        { connectionId: connection.id, dbName, collectionName },
        {
          fields: analysis.fields,
          sampleSize: sample.documents.length,
          sampledAt,
          origin: request.origin,
          ...(documentCount !== undefined ? { documentCount } : {}),
          ...(analysis.pathLimit !== undefined ? { pathLimit: analysis.pathLimit } : {})
        }
      );
      const keptNewer = !result.written && result.reason === 'older';
      if (keptNewer) {
        logger.info({ dbName, collectionName }, 'A newer analysis was stored first; kept it');
      }
      // Here rather than in each caller, so a background request that joined a run already
      // going is not counted twice.
      getTelemetry().track(TelemetryEvents.SCHEMA_ANALYZED, {
        sample_size_bucket: sampleSizeBucket(sampleSize)
      });

      // An assistant's analysis shows no toast: its tool answers it.
      if (operationId && this.operationsModel && request.origin !== 'mcp') {
        // The toast describes what is stored, which is not this run's result when a newer one
        // was stored first.
        const message = keptNewer
          ? `A newer analysis of ${collectionName} was saved first, so Monghoul kept it`
          : `Analyzed schema for ${collectionName}: found ${countSchemaFields(result.schema.fields)} fields`;
        this.operationsModel.setOnSuccess(operationId, [
          { type: 'toast:show', payload: { message, level: 'success' } },
          { type: 'connectionTree:invalidate' }
        ]);
      }
      // 99, not 100: the entry's outer operation completes the row, which sends the success
      // events and schedules its removal.
      this.progress(
        operationId,
        99,
        `Schema analysis completed: ${analysis.fields.length} top-level fields found`
      );
      return result.schema;
    } finally {
      signal.removeEventListener('abort', onAbort);
      await release();
    }
  }

  curation(ref: SchemaRef): SchemaCuration {
    return this.catalogModel.schemaStore.curation(ref);
  }

  editCuration(ref: SchemaRef, edit: SchemaCurationEdit) {
    return this.catalogModel.schemaStore.editCuration(ref, edit);
  }

  async getDbSchemas(
    connectionId: string,
    dbName: string
  ): Promise<
    {
      collectionName: string;
      schema: CollectionSchema;
      indexes?: { name: string; keys: Record<string, number>; unique?: boolean }[];
    }[]
  > {
    return this.catalogModel.getDbSchemas({ connectionId, dbName });
  }
}
