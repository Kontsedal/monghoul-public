import { AGGREGATION_STAGES } from '../mongoSnippets';

/** Which operator families are valid where. Both completion providers share these. */

/**
 * Where an accumulator is the value, as the key path from the stage's body: `$group` accumulates
 * into its own fields, the other three into an `output` document.
 */
const ACCUMULATOR_PATHS: Record<string, readonly string[]> = {
  $group: [],
  $bucket: ['output'],
  $bucketAuto: ['output'],
  $setWindowFields: ['output']
};

/**
 * `declaredKeys` guards the empty-prefix case: `$group`'s field names are the user's, so a field
 * called `sortBy` must not drop `$push` from the list.
 */
export const isAccumulatorSlot = (
  stageType: string | null | undefined,
  path: readonly string[],
  declaredKeys: ReadonlySet<string>
): boolean => {
  if (stageType === null || stageType === undefined) return false;
  const prefix = ACCUMULATOR_PATHS[stageType];
  if (prefix === undefined) return false;
  if (path.length !== prefix.length + 1) return false;
  if (!prefix.every((segment, i) => segment === path[i])) return false;
  return prefix.length > 0 || !declaredKeys.has(path[path.length - 1]!);
};

/**
 * Inside a geospatial operator's body, allowing one level of nested `{ … }`, so
 * `$near: { $geometry: { … },` still offers `$minDistance`.
 */
export const IN_GEO_OPERATOR =
  /\$(?:geoWithin|geoIntersects|near|nearSphere)["']?\s*:\s*\{(?:[^{}]|\{[^{}]*\})*$/;

/** The only stages MongoDB allows in an update pipeline. `$merge.whenMatched` takes the same. */
export const UPDATE_PIPELINE_STAGES = new Set([
  '$addFields',
  '$set',
  '$project',
  '$unset',
  '$replaceRoot',
  '$replaceWith'
]);

/**
 * The two write stages must be last in the outermost pipeline, so every sub-pipeline refuses
 * them. A view and a change stream refuse them too.
 */
const TERMINAL_WRITE_STAGES = new Set(['$out', '$merge']);

/**
 * Stages after which the pipeline is over. `$out` and `$merge` must be last;
 * `$changeStreamSplitLargeEvent` must be last and appear once, which "last" covers.
 */
export const FINAL_STAGES = new Set(['$out', '$merge', '$changeStreamSplitLargeEvent']);

/**
 * Everything a view's defining pipeline refuses: the two write stages (a view is read-only),
 * `$search` (its manual says so), `$searchMeta` (its metadata half) and `$vectorSearch` (it must
 * run against the collection).
 */
export const VIEW_FORBIDDEN_STAGES = new Set([
  ...TERMINAL_WRITE_STAGES,
  '$search',
  '$searchMeta',
  '$vectorSearch'
]);

/**
 * Stages an owner refuses on top of the write stages. A denylist because the manual states it as
 * one; an allowlist would go stale and hide each new stage.
 */
const SUB_PIPELINE_FORBIDDEN: Record<string, ReadonlySet<string>> = {
  // The search stages must be the first stage, which a `$facet` branch is not.
  $facet: new Set([
    '$collStats',
    '$facet',
    '$geoNear',
    '$indexStats',
    '$planCacheStats',
    '$search',
    '$searchMeta',
    '$vectorSearch'
  ])
};

/**
 * The stages a `$rankFusion` or `$scoreFusion` input pipeline may hold: the union of both manual
 * pages, because an extra entry costs one bad suggestion and a missing one hides a valid stage.
 */
const SELECTION_PIPELINE_STAGES = [
  '$match',
  '$geoNear',
  '$search',
  '$vectorSearch',
  '$sort',
  '$skip',
  '$limit'
];

/**
 * Owners whose sub-pipelines the manual states as "must only contain". The two sets differ:
 * a ranked pipeline may `$sample`, and a scored one may `$score`.
 */
const SUB_PIPELINE_ONLY: Record<string, ReadonlySet<string>> = {
  $rankFusion: new Set([...SELECTION_PIPELINE_STAGES, '$sample']),
  $scoreFusion: new Set([...SELECTION_PIPELINE_STAGES, '$score'])
};

/**
 * `$vectorSearch` is refused in a `$lookup` sub-pipeline (and in `$facet`, by
 * `SUB_PIPELINE_FORBIDDEN`). `$unionWith` allows it; `FIRST_STAGE_ONLY` still keeps it first.
 */
const VECTOR_SEARCH_FORBIDDEN_OWNERS = new Set(['$lookup']);

/**
 * Is `stage` legal inside `enclosingOperators` (innermost first)? A non-empty chain means a
 * sub-pipeline, and every level's restriction applies, so a `$facet` inside a `$lookup` obeys both.
 */
export const stageAllowedIn = (stage: string, enclosingOperators: readonly string[]): boolean => {
  if (enclosingOperators.length > 0 && TERMINAL_WRITE_STAGES.has(stage)) return false;
  for (const op of enclosingOperators) {
    if (stage === '$vectorSearch' && VECTOR_SEARCH_FORBIDDEN_OWNERS.has(op)) return false;
    // Reached only at a stage position, and `whenMatched` is the sole pipeline `$merge` has.
    if (op === '$merge' && !UPDATE_PIPELINE_STAGES.has(stage)) return false;
    if (SUB_PIPELINE_FORBIDDEN[op]?.has(stage)) return false;
    const only = SUB_PIPELINE_ONLY[op];
    if (only && !only.has(stage)) return false;
  }
  return true;
};

/** The only stages a change stream pipeline may contain, as the manual lists them. */
export const CHANGE_STREAM_STAGES = new Set([
  '$addFields',
  // Valid ONLY in a change stream.
  '$changeStreamSplitLargeEvent',
  '$match',
  '$project',
  '$redact',
  '$replaceRoot',
  '$replaceWith',
  '$set',
  '$unset'
]);

/**
 * Stages whose body takes no operator, so `{ $limit: $| }` must not offer `$toUpper`.
 * `$sortByCount`, `$replaceWith` and `$redact` take expressions, so they are not here.
 */
export const NO_OPERATOR_BODY_STAGES = new Set([
  '$limit',
  '$skip',
  '$count',
  '$sample',
  '$unwind',
  '$out',
  '$merge',
  '$unionWith'
]);

/**
 * Stages MongoDB accepts only first. Every entry is one the manual states in those words: a wrong
 * entry hides a valid stage, so a conditional rule is left out.
 */
export const FIRST_STAGE_ONLY = new Set([
  '$changeStream',
  '$collStats',
  '$currentOp',
  // The fusion stages read the collection through their own input pipelines.
  '$rankFusion',
  '$scoreFusion',
  '$documents',
  '$geoNear',
  '$indexStats',
  '$listClusterCatalog',
  '$listLocalSessions',
  '$listSampledQueries',
  '$listSessions',
  '$planCacheStats',
  '$querySettings',
  '$queryStats',
  '$search',
  '$searchMeta',
  '$shardedDataDistribution',
  '$vectorSearch'
]);

/**
 * Database-level stages: legal in `db.aggregate()` and rejected on a collection, because they make
 * their own input or read instance state.
 */
export const DATABASE_ONLY_STAGES = new Set([
  '$currentOp',
  '$documents',
  '$listClusterCatalog',
  '$listLocalSessions',
  '$listSampledQueries',
  '$querySettings',
  // The manual: "You cannot run `$queryStats` on a specific collection."
  '$queryStats',
  '$shardedDataDistribution'
]);
// `$listSessions` is not here: it must run against `config.system.sessions`, a collection.

/**
 * The stages that may open a `db.aggregate()` pipeline, which has no collection, so the first
 * stage must produce its own documents. Generous: an omission would hide a valid stage.
 */
export const DATABASE_PIPELINE_FIRST_STAGES = new Set([
  '$changeStream',
  '$currentOp',
  '$documents',
  '$listClusterCatalog',
  '$listLocalSessions',
  '$listSampledQueries',
  '$listSessions',
  '$querySettings',
  '$queryStats',
  '$shardedDataDistribution'
]);

/** Update methods that accept a pipeline. The replace methods take a document instead. */
export const UPDATE_METHODS = new Set(['updateOne', 'updateMany', 'findOneAndUpdate', 'update']);

/** Methods whose second argument is a replacement document, so a top-level `$` key is rejected. */
export const REPLACEMENT_METHODS = new Set(['replaceOne', 'findOneAndReplace']);

/**
 * What an update operator's argument accepts, for the three that take more than a plain value:
 * `$pull` takes a query condition, `$push` and `$addToSet` take array modifiers.
 */
export const UPDATE_OPERATOR_ARGUMENTS: Record<string, 'query' | 'array-modifiers' | 'each-only'> =
  {
    $pull: 'query',
    $push: 'array-modifiers',
    $addToSet: 'each-only'
  };

/** The modifiers `$push` accepts. `$addToSet` accepts `$each` alone. */
export const ARRAY_MODIFIERS = new Set(['$each', '$position', '$slice', '$sort']);

export const ADD_TO_SET_MODIFIERS = new Set(['$each']);

export const INDEX_KEY_METHODS = new Set(['createIndex', 'createIndexes']);

/** No `geoHaystack`: MongoDB removed it in 5.0. */
export const INDEX_TYPES = ['text', 'hashed', '2d', '2dsphere'];

/** The operators legal in a projection. The positional `$` is part of a path, so it is not here. */
export const PROJECTION_OPERATORS = new Set(['$slice', '$elemMatch', '$meta']);

/** Expressions MongoDB accepts directly in a `$match` predicate. */
export const MATCH_PREDICATE_EXPRESSIONS = new Set(['$sampleRate']);

/**
 * A `$vectorSearch.filter` is a pre-filter, which its manual limits to these operators. `$nor` is
 * included by family, not by citation.
 */
export const VECTOR_SEARCH_FILTER_OPERATORS = new Set([
  '$eq',
  '$ne',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$in',
  '$nin',
  '$exists',
  '$and',
  '$or',
  '$not',
  '$nor'
]);

/** The operators a `partialFilterExpression` accepts, as the manual lists them. */
export const PARTIAL_INDEX_FILTER_OPERATORS = new Set([
  '$eq',
  '$exists',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$type',
  '$and',
  '$or',
  '$in',
  '$geoWithin',
  '$geoIntersects'
]);

/** The operators an `arrayFilters` element may not contain, as the manual lists them. */
export const ARRAY_FILTER_FORBIDDEN = new Set(['$expr', '$text', '$where']);

/** Stage options whose value is a query predicate, not an expression. */
export const QUERY_PREDICATE_SLOTS: Record<string, string> = {
  $geoNear: 'query',
  $graphLookup: 'restrictSearchWithMatch',
  $vectorSearch: 'filter'
};

/**
 * The aggregation stage names. A stage-type walk skips any other `$` key: `$or` inside a `$match`
 * is not a stage, and treating it as one would drop every query operator.
 */
export const STAGE_NAMES: ReadonlySet<string> = new Set(AGGREGATION_STAGES.map((s) => s.operator));
