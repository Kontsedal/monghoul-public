/**
 * Whether a run's rows are stored documents of the one collection it read.
 *
 * A document write in the result menus addresses a row by its `_id` in the collection the result
 * names. That is right only when the row is a stored document: a `find` or a `findOne`, or an
 * aggregation whose stages pass documents through whole. A `$group` result also has an `_id`,
 * and it is the group key, not a document's. The proxy reports what the run did, and these rules
 * read the report. They answer no for anything they do not know, because a wrong yes lets a write
 * address another document.
 */

/** The collection methods whose answer is stored documents. */
const DOCUMENT_READ_METHODS = new Set(['find', 'findOne', 'aggregate']);

/** Aggregation stages that keep each document whole, and only pick or order them. */
const PASS_THROUGH_STAGES = new Set(['$match', '$sort', '$skip', '$limit', '$sample']);

/**
 * Cursor methods that change what a document is: a map, and the aggregation cursor's stage
 * builders other than the pass-through ones. `out` and `addStage` are not here: the proxy reads
 * the stage they append (`observePipeline`). An aggregation cursor's `project` is a `$project`
 * stage; a find cursor's is a projection, which reshapes when it does more than keep or drop
 * fields (`projectionPicksFields`, read with its argument).
 */
const RESHAPING_CURSOR_METHODS = new Set(['map', 'group', 'lookup', 'unwind', 'redact', 'geoNear']);

/** Whether calling `method` on a cursor reshapes its documents. */
export function reshapingCursorMethod(method: string, aggregation: boolean): boolean {
  return RESHAPING_CURSOR_METHODS.has(method) || (aggregation && method === 'project');
}

/**
 * A projection that only keeps or drops fields: every value is 0, 1, true or false. A computed
 * value, `$slice`, `$elemMatch` or a renamed `_id` answers no: its rows hold values
 * that are not the stored ones, or an `_id` of another document.
 */
export function projectionPicksFields(spec: unknown): boolean {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  return Object.values(spec as Record<string, unknown>).every(
    (value) => value === 0 || value === 1 || value === true || value === false
  );
}

/** A `$project` or `$unset` that only keeps or drops fields, as a find projection does. */
function picksFields(name: string, spec: unknown): boolean {
  if (name === '$unset') {
    return (
      typeof spec === 'string' ||
      (Array.isArray(spec) && spec.every((field) => typeof field === 'string'))
    );
  }
  return name === '$project' && projectionPicksFields(spec);
}

/** Whether every outer stage of `pipeline` keeps documents whole. */
export function pipelineKeepsDocuments(pipeline: unknown): boolean {
  if (!Array.isArray(pipeline)) return false;
  return pipeline.every((stage) => {
    if (!stage || typeof stage !== 'object') return false;
    const keys = Object.keys(stage as Record<string, unknown>);
    if (keys.length !== 1) return false;
    const name = keys[0]!;
    return (
      PASS_THROUGH_STAGES.has(name) || picksFields(name, (stage as Record<string, unknown>)[name])
    );
  });
}

/**
 * Whether a run that read one collection called only the read methods and no call reshaped a
 * document. The kernel also asks whether the script returned what the proxy answered (a cursor,
 * a `toArray` array, a `findOne` document): a value the script built is never stored documents.
 * A write is a method that is not a read, or a `$out` or `$merge` stage, which reshapes. The
 * proxy's list of methods holds eight; one that holds only reads holds three, so its cap never
 * hides a method from this rule.
 */
export function readsStoredDocuments(observed: {
  operations: readonly string[];
  reshaped: boolean;
}): boolean {
  return (
    !observed.reshaped &&
    observed.operations.length > 0 &&
    observed.operations.every((method) => DOCUMENT_READ_METHODS.has(method))
  );
}
