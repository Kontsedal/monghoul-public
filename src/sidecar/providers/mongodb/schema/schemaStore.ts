/**
 * The one writer of `collections.schema`.
 *
 * Four callers analyze a collection: the Schema modal, the query tab, the MCP `mongodb_schema_analyze`
 * tool and the Database Map scan. Every write goes through here, so a value the user added in the
 * modal survives the next analysis from any of them.
 *
 * - **Observations and curation stay apart.** An analysis replaces the observations; the user's
 *   curation lives in `schema_curation` and is read at commit time, so an edit made while an
 *   analysis ran is kept. `enumValues` is recomputed from both on every write
 *   (`projectSchema`), so a reader needs to know nothing about curation.
 * - **One write at a time per collection.** A promise chain per collection serializes commits,
 *   curation edits and change marks, in the process: tRPC and MCP each build their own services,
 *   but they share `ConnectionsModel`, which owns this store.
 * - **An older sample never replaces a newer one.** A commit whose sample started before the
 *   stored one's is refused, so a slow 100-document run cannot overwrite a 10,000-document run
 *   that started after it.
 */
import type {
  CollectionSchema,
  SchemaCuration,
  SchemaCurationEdit,
  SchemaField,
  SchemaOrigin
} from '@shared/connectionTypes';
import {
  applyCurationEdit,
  asLegacySchema,
  defaultCuration,
  legacyEdits,
  projectSchema,
  withLegacyEdits
} from '@shared/schemaCuration';
import { broadcastEvent } from '../../../platform/eventBus';
import { curationId } from './schemaCurationRepository';

export type SchemaRef = { connectionId: string; dbName: string; collectionName: string };

/** What an analysis hands the store. */
export type SchemaCommit = {
  fields: SchemaField[];
  sampleSize: number;
  /** When the sample started, as an ISO string. */
  sampledAt: string;
  origin: SchemaOrigin;
  documentCount?: number;
  pathLimit?: number;
  /** The Map scan's rule: write only when this sample is larger than the stored one. */
  onlyIfLarger?: boolean;
};

export type CommitResult =
  | { written: true; schema: CollectionSchema }
  | { written: false; reason: 'older' | 'smaller'; schema: CollectionSchema }
  /** The tree never listed the collection, so there is no row. `schema` is the unsaved result. */
  | { written: false; reason: 'no-collection'; schema: CollectionSchema };

/** The storage the store needs. `ConnectionsRepository` provides it. */
export interface SchemaStoreRepository {
  getCollectionSchema(
    connectionId: string,
    dbName: string,
    collectionName: string
  ): Promise<CollectionSchema | null>;
  updateCollectionSchema(
    connectionId: string,
    dbName: string,
    collectionName: string,
    schema: CollectionSchema
  ): Promise<boolean>;
  getSchemaCuration(
    connectionId: string,
    dbName: string,
    collectionName: string
  ): SchemaCuration | null;
  setSchemaCuration(
    connectionId: string,
    dbName: string,
    collectionName: string,
    curation: SchemaCuration
  ): void;
  deleteSchemaCuration(connectionId: string, dbName: string, collectionName: string): void;
}

export class SchemaStore {
  private readonly locks = new Map<string, Promise<unknown>>();
  /**
   * When Monghoul last wrote to each collection, in this process. `markChanged` stores only the
   * first write after an analysis, so a later write that lands while a sample runs would leave no
   * trace. This keeps it for `commitAnalysis`.
   */
  private readonly lastWrite = new Map<string, string>();
  private readonly repository: SchemaStoreRepository;
  private readonly now: () => number;

  constructor(repository: SchemaStoreRepository, now: () => number = Date.now) {
    this.repository = repository;
    this.now = now;
  }

  private withLock<T>(ref: SchemaRef, work: () => Promise<T>): Promise<T> {
    const key = curationId(ref.connectionId, ref.dbName, ref.collectionName);
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    const settled = run.then(
      () => undefined,
      () => undefined
    );
    this.locks.set(key, settled);
    void settled.then(() => {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    });
    return run;
  }

  private at(): string {
    return new Date(this.now()).toISOString();
  }

  /** The collection's curation, or the defaults when the user decided nothing. */
  curation(ref: SchemaRef): SchemaCuration {
    return (
      this.repository.getSchemaCuration(ref.connectionId, ref.dbName, ref.collectionName) ??
      defaultCuration()
    );
  }

  read(ref: SchemaRef): Promise<CollectionSchema | null> {
    return this.repository.getCollectionSchema(ref.connectionId, ref.dbName, ref.collectionName);
  }

  private write(ref: SchemaRef, schema: CollectionSchema): Promise<boolean> {
    return this.repository.updateCollectionSchema(
      ref.connectionId,
      ref.dbName,
      ref.collectionName,
      schema
    );
  }

  /** Store an analysis, with the curation applied. */
  commitAnalysis(ref: SchemaRef, commit: SchemaCommit): Promise<CommitResult> {
    return this.withLock(ref, async () => {
      const stored = await this.read(ref);
      const hasStored = !!stored && stored.fields.length > 0;
      if (hasStored && stored.sampledAt && commit.sampledAt < stored.sampledAt) {
        return { written: false, reason: 'older', schema: stored };
      }
      if (hasStored && commit.onlyIfLarger && commit.sampleSize <= stored.sampleSize) {
        return { written: false, reason: 'smaller', schema: stored };
      }

      let curation = this.curation(ref);
      if (hasStored && stored.version !== 2) {
        const kept = legacyEdits(stored.fields, commit.fields, curation, this.at());
        if (kept.length > 0) {
          curation = withLegacyEdits(curation, kept);
          this.repository.setSchemaCuration(
            ref.connectionId,
            ref.dbName,
            ref.collectionName,
            curation
          );
        }
      }

      // A write marked after this sample started may be missing from it, so its mark stays.
      const lastWrite = this.lastWrite.get(
        curationId(ref.connectionId, ref.dbName, ref.collectionName)
      );
      const changedAt =
        stored?.changedAt && stored.changedAt >= commit.sampledAt
          ? stored.changedAt
          : lastWrite && lastWrite >= commit.sampledAt
            ? lastWrite
            : undefined;
      const observed: CollectionSchema = {
        fields: commit.fields,
        sampleSize: commit.sampleSize,
        analyzedAt: this.at(),
        version: 2,
        sampledAt: commit.sampledAt,
        origin: commit.origin,
        ...(commit.documentCount !== undefined ? { documentCount: commit.documentCount } : {}),
        ...(commit.pathLimit !== undefined ? { pathLimit: commit.pathLimit } : {}),
        ...(changedAt ? { changedAt } : {})
      };
      const schema = projectSchema(observed, curation);
      if (!(await this.write(ref, schema))) {
        return { written: false, reason: 'no-collection', schema };
      }
      return { written: true, schema };
    });
  }

  /** Apply one curation edit, and recompute the stored schema's values from it. */
  editCuration(
    ref: SchemaRef,
    edit: SchemaCurationEdit
  ): Promise<{ curation: SchemaCuration; schema: CollectionSchema | null }> {
    return this.withLock(ref, async () => {
      const curation = applyCurationEdit(this.curation(ref), edit, this.at());
      if (edit.kind === 'reset') {
        this.repository.deleteSchemaCuration(ref.connectionId, ref.dbName, ref.collectionName);
      } else {
        this.repository.setSchemaCuration(
          ref.connectionId,
          ref.dbName,
          ref.collectionName,
          curation
        );
      }
      const stored = await this.read(ref);
      if (!stored || stored.fields.length === 0) return { curation, schema: stored };
      const schema = projectSchema(asLegacySchema(stored), curation);
      await this.write(ref, schema);
      return { curation, schema };
    });
  }

  /**
   * Forgets a deleted profile's write times. Its locks need nothing:
   * each one removes itself when the run that holds it settles.
   */
  forgetProfile(connectionId: string): void {
    const prefix = curationId(connectionId, '', '').slice(0, -'"",""]'.length);
    for (const key of [...this.lastWrite.keys()]) {
      if (key.startsWith(prefix)) this.lastWrite.delete(key);
    }
  }

  /**
   * Note that Monghoul wrote to the collection since its schema was analyzed. Only the first
   * write after an analysis changes anything, so a busy editor does not rewrite the row or
   * refresh the tree on every query.
   */
  markChanged(ref: SchemaRef): Promise<void> {
    this.lastWrite.set(curationId(ref.connectionId, ref.dbName, ref.collectionName), this.at());
    return this.withLock(ref, async () => {
      const stored = await this.read(ref);
      if (!stored || stored.fields.length === 0 || stored.changedAt) return;
      if (await this.write(ref, { ...stored, changedAt: this.at() })) {
        broadcastEvent({ type: 'connectionTree:invalidate' });
      }
    });
  }
}
