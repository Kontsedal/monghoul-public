/**
 * The type a pipeline returns, so `aggregate()` is not `AggregationCursor<any>`. Shared by the
 * three
 * `aggregate` declarations through `aggregateSignature()`; joined into one ambient `.d.ts`.
 */

/**
 * The `aggregate` declaration for `doc`, checked in `injectedTypes.typecheck.client.test.ts`: `const P`
 * keeps
 * literal 0 and 1, a readonly constraint lets it infer, and the mapped parameter keeps completions.
 */
export const aggregateSignature = (doc: string): string =>
  `aggregate<const P extends readonly PipelineStage[] = readonly PipelineStage[]>(pipeline?: { readonly [K in keyof P]: P[K] & PipelineStage }, options?: AggregateOptions): AggregationCursor<FoldPipeline<${doc}, P>>;`;

/**
 * The fold as ambient `.d.ts` text, erring toward the whole document: only `$group`, `$project` and
 * `$count` narrow. Transcribed from `parse/stageFields.ts`; the typecheck test keeps them in step.
 */
export const PIPELINE_FOLD_TYPES = `
  // ============================================
  // What a pipeline returns
  // ============================================
  // See \`editor/mongodb/pipelineTypes.ts\` for why each arm is shaped the way it is. In short: only the
  // stages whose output is a CLOSED set narrow; everything else passes its input through, and the
  // source document's index signature means a pass-through can never error on a field this
  // failed to model.

  /** The keys a stage writes, all \`any\`: the KEY SET is what completions need. */
  type StageKeys<K> = { -readonly [P in keyof K]: any };

  /** An additive stage — the incoming shape, plus the keys it writes. */
  type WithStageKeys<T, K> = T & StageKeys<K>;

  /** One stage-named field, added to the incoming shape. */
  type WithStageField<T, N, V> = N extends string ? T & { [K in N]: V } : T;

  /**
   * \\$geoNear writes the computed distance into \`distanceField\` and, when
   * asked, the matched location into \`includeLocs\`. Both are names the user chooses.
   * The stage folded as pass-through, so a \`dist\` it had just written was missing from
   * everything after it — \`parse/stageFields.ts\` had the same gap and is fixed with it.
   */
  type GeoNearResult<T, G> = WithStageField<
    WithStageField<T, G extends { includeLocs: infer L } ? L : never, any>,
    G extends { distanceField: infer D } ? D : never,
    number
  >;

  /** \\$unset names its fields two ways: \`'a'\` and \`['a', 'b']\`. */
  type UnsetKeys<U> = U extends string
    ? U
    : Extract<U extends readonly (infer E)[] ? E : never, string>;

  /**
   * The shape of an EXPRESSION, for the two forms of it that can be read: a bare \`$field\`
   * reference, and a document literal. Everything else is \`any\`.
   *
   * Two stages ask this and they ask exactly the same thing — \\$replaceRoot's \`newRoot\` and
   * \\$group's \`_id\`. For \\$replaceRoot it is the one place where passing the input through would be
   * actively WRONG, because the stage is defined by discarding it, and a wrong CLOSED type is the
   * shape that squiggles.
   *
   * A \`$\`-prefixed KEY is what separates the two object cases: \`{ total: '$total' }\` is a document
   * whose fields are known, \`{ $mergeObjects: [ '$$ROOT', … ] }\` is an expression whose result is
   * not. Without that test the second one derives \`{ $mergeObjects: any }\` — a closed type with one
   * field nobody can read, which turns every line after it red. It is also what makes
   * \`_id: { year: …, month: … }\` offer \`year\` and \`month\` while \`_id: { $year: '$createdAt' }\`
   * offers nothing, which is the same split \`stageFields.ts\` makes at run time.
   */
  type ExpressionShape<T, R> = R extends \`$\${infer F}\`
    ? F extends keyof T
      ? T[F]
      : any
    : R extends object
      ? [Extract<keyof R, \`$\${string}\`>] extends [never]
        ? StageKeys<R>
        : any
      : any;

  /**
   * What an accumulator produces, for the ones whose result cannot depend on the expression
   * inside them.
   *
   * \\$sum is a number whatever you sum — MongoDB answers 0 for non-numeric input, never a string —
   * and \\$avg, \\$count and the standard deviations are the same. The N-valued accumulators are
   * arrays. Everything else stays \`any\`, because \\$min: '$total' is the type of \`total\` and
   * \\$push: { sku: '$items.sku' } is a shape built from an expression, and reading either means
   * evaluating aggregation expressions at the type level — which is the part that is not worth
   * building.
   *
   * \\$avg over a group with no numeric values is \`null\`, and this still says \`number\`. A type that
   * is too permissive costs a missed error; a type that is too strict puts a squiggle on code that
   * runs. Those are not equally bad, and the whole file leans the same way.
   */
  type AccumulatorResult<A> =
    A extends { $sum: any } | { $avg: any } | { $count: any } ? number
    : A extends { $stdDevPop: any } | { $stdDevSamp: any } ? number
    : A extends { $push: any } | { $addToSet: any } ? any[]
    : A extends { $topN: any } | { $bottomN: any } | { $firstN: any } | { $lastN: any } ? any[]
    : A extends { $maxN: any } | { $minN: any } ? any[]
    : any;

  /** An accumulator DOCUMENT — \\$bucket's \`output\`, \\$setWindowFields' \`output\`. */
  type AccumulatedKeys<A> = { -readonly [K in keyof A]: AccumulatorResult<A[K]> };

  /**
   * \\$group's output: the group key under \`_id\`, plus one key per accumulator. \`_id\` is the one
   * key that is not an accumulator, and it is an ordinary expression — so it is read by the same
   * rule \\$replaceRoot uses rather than a second one written here.
   */
  type GroupResult<T, G> = {
    -readonly [K in keyof G]: K extends '_id' ? ExpressionShape<T, G[K]> : AccumulatorResult<G[K]>;
  };

  /** One stage applied to the shape reaching it. */
  type FoldStage<T, S> =
    // ── Reshaping: the output is a closed set, so narrowing it means something ──
    S extends { $project: infer P } ? ProjectedDoc<T, P>
    : S extends { $group: infer G } ? GroupResult<T, G>
    : S extends { $replaceRoot: { newRoot: infer R } } ? ExpressionShape<T, R>
    : S extends { $replaceWith: infer R } ? ExpressionShape<T, R>
    : S extends { $facet: infer F } ? { -readonly [K in keyof F]: any[] }
    : S extends { $bucket: { output: infer O } } ? AccumulatedKeys<O> & { _id: any }
    : S extends { $bucketAuto: { output: infer O } } ? AccumulatedKeys<O> & { _id: any }
    : S extends { $bucket: any } ? { _id: any; count: number }
    : S extends { $bucketAuto: any } ? { _id: any; count: number }
    : S extends { $sortByCount: any } ? { _id: any; count: number }
    : S extends { $count: infer N } ? (N extends string ? { [K in N]: number } : T)
    // ── Additive: the incoming shape plus what the stage writes ──
    : S extends { $addFields: infer K } ? WithStageKeys<T, K>
    : S extends { $set: infer K } ? WithStageKeys<T, K>
    : S extends { $setWindowFields: { output: infer O } } ? T & AccumulatedKeys<O>
    : S extends { $lookup: { as: infer A } } ? WithStageField<T, A, any[]>
    : S extends { $graphLookup: { as: infer A } } ? WithStageField<T, A, any[]>
    : S extends { $unwind: { includeArrayIndex: infer I } } ? WithStageField<T, I, number>
    : S extends { $geoNear: infer G } ? GeoNearResult<T, G>
    // ── Removing ──
    : S extends { $unset: infer U } ? Omit<T, Extract<UnsetKeys<U>, keyof T>>
    // ── Replacing: the output has nothing to do with the collection ──
    //
    // Each of these supplies its own input and must be the first stage, so folding them as
    // pass-through typed their output as the collection's documents. An open index signature
    // is what this layer can honestly say, and it permits everything
    // \`parse/stageFields.ts\` offers — the two are held together by
    // \`injectedTypes.typecheck.client.test.ts\`.
    : S extends { \\$documents: any } ? { [key: string]: any }
    : S extends { \\$collStats: any } ? { [key: string]: any }
    : S extends { \\$indexStats: any } ? { [key: string]: any }
    : S extends { \\$currentOp: any } ? { [key: string]: any }
    : S extends { \\$listSessions: any } ? { [key: string]: any }
    : S extends { \\$searchMeta: any } ? { [key: string]: any }
    // \\$unionWith brings in documents from a collection this cannot see, so any key is possible
    // again — which is the same answer \`stageFields.ts\` gives, arrived at from the other side.
    : S extends { $unionWith: any } ? T & { [key: string]: any }
    // ── Everything else passes through: \\$match, \\$sort, \\$limit, and any stage newer than this
    // file. An unrecognised stage narrows nothing and poisons nothing.
    : T;

  /**
   * The pipeline, folded left. A pipeline that is not a literal tuple — a variable, a spread, or
   * no argument at all — fails the first arm and yields the source document unchanged.
   */
  type FoldPipeline<T, P> = P extends readonly [infer S, ...infer Rest]
    ? FoldPipeline<FoldStage<T, S>, Rest>
    : T;
`;
