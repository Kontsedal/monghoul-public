/**
 * What the proxy notes of a call before it is sent: the collections, the methods, the writes and
 * the reshaped rows. The write guard judges a pipeline here too, in the step that notes it.
 */
import type { DbProxyContext } from './dbProxyContext';
import { copyPipeline, type ObservedChainMethod } from './dbProxyCursor';
import { DOCUMENT_WRITE_METHODS } from './dbProxyObservations';
import { sentForm } from './sentForm';
import { pipelineKeepsDocuments } from './sourceDocuments';
import { WRITE_STAGES, writeStageTargets } from './writeGuard';

/** How many distinct collection methods one run records. */
const OPERATION_LIMIT = 8;
/** How many DISTINCT collections one run records as written. A script may write to many. */
const WRITTEN_LIMIT = 100;

/** The single-key stage names of a pipeline's OUTER stages, in order. */
function outerStageNames(pipeline: unknown): string[] {
  if (!Array.isArray(pipeline)) return [];
  const names: string[] = [];
  for (const stage of pipeline) {
    if (!stage || typeof stage !== 'object') continue;
    for (const key of Object.keys(stage as Record<string, unknown>)) names.push(key);
  }
  return names;
}

export type DbProxyNotes = ReturnType<typeof createDbProxyNotes>;

export function createDbProxyNotes({ db, writeGuard, shared }: DbProxyContext) {
  const { calledCollections, calledDatabases, observations } = shared;

  const noteCollection = (name: string): void => {
    calledCollections.add(name);
    calledDatabases.add(db.databaseName);
  };

  /** `skip` is not a cap: counted as one, `find().skip(20)` would load the whole collection. */
  const noteReshape = (): void => {
    observations.reshaped = true;
  };

  const onChainCall = (method: ObservedChainMethod): void => {
    if (method === 'explain') observations.explained = true;
  };

  /** A `$out` meets write protection and sets `hasWriteStage`, so auto-explain never reruns it. */
  const observePipeline = (pipeline: unknown, sourceCollection?: string): void => {
    const stages = outerStageNames(pipeline);
    // A stage that does not keep documents whole, such as `$documents`.
    if (!pipelineKeepsDocuments(pipeline)) {
      observations.reshaped = true;
    }
    if (stages.some((name) => WRITE_STAGES.has(name))) {
      observations.hasWriteStage = true;
      observations.mayHaveWritten = true;
      for (const target of writeStageTargets(pipeline)) {
        if (target.coll !== undefined) recordWritten(target.db ?? db.databaseName, target.coll);
      }
    }
    // A write stage is not a destructive method, so only this check sees it.
    writeGuard?.assertPipelineWrites(pipeline, sourceCollection);
  };

  /** Note one collection method, deduped and capped so a loop cannot grow the array. */
  const noteOperation = (method: string): void => {
    const seen = observations.operations;
    if (seen.length >= OPERATION_LIMIT || seen.includes(method)) return;
    seen.push(method);
  };

  const recordWritten = (dbName: string, collectionName: string): void => {
    const written = observations.written;
    if (written.length >= WRITTEN_LIMIT) return;
    if (written.some((w) => w.dbName === dbName && w.collectionName === collectionName)) return;
    written.push({ dbName, collectionName });
  };

  const noteWrite = (method: string, collectionName: string): void => {
    if (!DOCUMENT_WRITE_METHODS.has(method)) return;
    recordWritten(db.databaseName, collectionName);
  };

  /** Under a guard, the sent form (`sentForm.ts`): the guard reads what the server runs. */
  const judgedPipeline = (pipeline: unknown, options: unknown): unknown =>
    writeGuard && Array.isArray(pipeline)
      ? sentForm(pipeline, db, options)
      : copyPipeline(pipeline);

  return {
    noteCollection,
    noteReshape,
    onChainCall,
    observePipeline,
    noteOperation,
    recordWritten,
    noteWrite,
    judgedPipeline
  };
}
