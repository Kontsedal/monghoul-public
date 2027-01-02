/**
 * What the query proxy reports about a run (`dbProxy.ts`), apart from the proxy so the proxy stays
 * under the 800-line cap and so a reader of the report does not need the proxy's internals.
 */

/**
 * What the query actually did, as opposed to what its source text looks like.
 *
 * Every field is observed at the call, not read off the user's code. A regex cannot see a
 * `$merge` stage the code assembled at runtime, and then the auto-explain re-run writes twice.
 * Which cursor the script limited is asked of the cursor (`cursorLimits.ts`).
 */
export interface DbProxyObservations {
  /** `.explain()` was called on a cursor the query built. */
  explained: boolean;
  /** An aggregation carried a real `$out` or `$merge` stage, so re-running it would write. */
  hasWriteStage: boolean;
  /**
   * The run sent a call that is not a known read (`dbProxyCalls.ts`), or a write stage. Set when
   * the call is sent, so a call that then failed still counts.
   */
  mayHaveWritten: boolean;
  /**
   * The collection methods this script actually CALLED, in order, deduped.
   *
   * `readsStoredDocuments` reads it. Recorded here rather than scanned from the source because the
   * source cannot answer it. A text scan counts a commented-out call and a match inside a string,
   * and misses one reached through a variable. The proxy sees the resolved call, so bracket
   * notation, an alias and a variable method name all arrive as the same name.
   *
   * Method NAMES only. They are MongoDB's vocabulary, not the user's data.
   */
  operations: string[];
  /**
   * The collections a document-write method was called on, deduped. The execution service marks
   * their stored schemas "may have changed" (`SchemaStore.markChanged`). Recorded at the call,
   * like `operations`, so a write spelled in a way the text scan cannot see still counts.
   */
  written: { dbName: string; collectionName: string }[];
  /**
   * A call changed what a document is: an aggregation stage that does not pass documents through
   * whole, or a cursor map. A database-level pipeline starts with a stage
   * that makes documents, so it counts too. The rows are then not stored documents, and the
   * result offers no document write (`sourceDocuments.ts`).
   */
  reshaped: boolean;
}

/** The collection methods that change documents, and so what a stored schema describes. */
export const DOCUMENT_WRITE_METHODS = new Set([
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'bulkWrite',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete'
]);
