/**
 * Hand-written MongoDB driver type definitions injected into Monaco so the
 * editor understands the shell-flavoured sandbox: the `Filter<T>` /
 * `UpdateFilter<T>` / `PipelineStage` / `Collection<T>` / cursor API the
 * user actually calls, plus shell constructors (`ObjectId()`, `NumberLong()`,
 * `BinData()`, …) that work with and without `new`.
 *
 * Why hand-written vs. pulling from the real `mongodb` package: our runtime
 * is a mash-up — Node driver API under the hood but mongo-shell ergonomics
 * on the surface (flexible constructors, a permissive `Filter<T>` that
 * tolerates schemaless docs). The real types would over-constrain valid
 * shell-style code. The numeric constructors return real BSON instances,
 * matching `getShellGlobals()` in `src/sidecar/providers/mongodb/script/sandboxGlobals.ts`.
 *
 * BSON class shapes (`Binary`, `Long`, `Decimal128`, etc.) are surfaced
 * as globals by `SANDBOX_BSON_ALIASES` in `./injectedTypes.ts`, which pulls
 * them from the `bson` package.
 */
import { aggregateSignature, PIPELINE_FOLD_TYPES } from './pipelineTypes';

export const MONGODB_TYPES_TEMPLATE = `
  // ============================================
  // MongoDB BSON Types
  // ============================================
  type OptionalId<T> = Pick<T, Exclude<keyof T, '_id' | 'createdAt' | 'updatedAt' | 'created_at' | 'updated_at' | '__v'>> & {
    _id?: any;
    createdAt?: any;
    updatedAt?: any;
    created_at?: any;
    updated_at?: any;
    __v?: any;
  };

  // BSON class types (Binary, Long, Decimal128, UUID, Timestamp, MinKey,
  // MaxKey, DBRef, ObjectId) are surfaced as globals by sandbox-bson-aliases.d.ts,
  // which pulls the real class shapes straight from the \`bson\` package.

  // ============================================
  // Query Filter Operators
  // ============================================
  interface QuerySelector<T> {
    // Comparison
    $eq?: T;
    $gt?: T;
    $gte?: T;
    $in?: T[];
    $lt?: T;
    $lte?: T;
    $ne?: T;
    $nin?: T[];

    // Logical (for root level)
    $not?: QuerySelector<T> | RegExp;

    // Element
    $exists?: boolean | number;
    $type?: number | string | string[];

    // Evaluation
    $expr?: any;
    $jsonSchema?: any;
    $mod?: [number, number];
    $regex?: RegExp | string;
    $options?: string;
    $where?: string | Function;

    // Geospatial
    $geoIntersects?: { $geometry: any };
    $geoWithin?: { $geometry?: any; $box?: any; $polygon?: any; $center?: any; $centerSphere?: any };
    $near?: { $geometry: any; $maxDistance?: number; $minDistance?: number } | [number, number];
    $nearSphere?: { $geometry: any; $maxDistance?: number; $minDistance?: number } | [number, number];

    // Array
    $all?: T[];
    $elemMatch?: any;
    $size?: number;

    // Bitwise
    $bitsAllClear?: number | number[];
    $bitsAllSet?: number | number[];
    $bitsAnyClear?: number | number[];
    $bitsAnySet?: number | number[];

    // Miscellaneous
    $rand?: {};
  }

  interface RootQuerySelector {
    $and?: Filter<any>[];
    $nor?: Filter<any>[];
    $or?: Filter<any>[];
    $text?: { $search: string; $language?: string; $caseSensitive?: boolean; $diacriticSensitive?: boolean };
    $where?: string | Function;
    $expr?: any;
    $comment?: string;
  }

  type Filter<T> = {
    [P in keyof T]?: T[P] | QuerySelector<T[P]>;
  } & RootQuerySelector;

  // ============================================
  // Update Operators
  // ============================================
  interface UpdateFilter<T> {
    // Field Update Operators
    $currentDate?: { [key: string]: true | { $type: 'date' | 'timestamp' } };
    $inc?: { [P in keyof T]?: number } & { [key: string]: number };
    $min?: Partial<T> & { [key: string]: any };
    $max?: Partial<T> & { [key: string]: any };
    $mul?: { [P in keyof T]?: number } & { [key: string]: number };
    $rename?: { [key: string]: string };
    $set?: Partial<T> & { [key: string]: any };
    $setOnInsert?: Partial<T> & { [key: string]: any };
    $unset?: { [P in keyof T]?: '' | 1 | true } & { [key: string]: '' | 1 | true };

    // Array Update Operators
    $addToSet?: { [P in keyof T]?: any } & { [key: string]: any | { $each: any[] } };
    $pop?: { [P in keyof T]?: -1 | 1 } & { [key: string]: -1 | 1 };
    $pull?: { [P in keyof T]?: any } & { [key: string]: any };
    $push?: { [P in keyof T]?: any } & { [key: string]: any | { $each: any[]; $position?: number; $slice?: number; $sort?: any } };
    $pullAll?: { [P in keyof T]?: any[] } & { [key: string]: any[] };

    // Bitwise Update Operators
    $bit?: { [key: string]: { and?: number; or?: number; xor?: number } };
  }

  // ============================================
  // Aggregation Pipeline Stages
  // ============================================
  // A single interface rather than a discriminated union: Monaco's TS worker
  // contextually types each \`$stage: { … }\` value from its declared type
  // here, so typing inside \`$lookup: { | }\` offers \`from\`, \`localField\`,
  // \`foreignField\`, \`as\`, \`let\`, \`pipeline\`. A union with a catch-all
  // (\`{ [key: string]: any }\`) would defeat that narrowing.
  // The trailing index signature keeps unknown / newer stages valid.
  interface PipelineStage {
    $match?: Filter<any>;
    $project?: { [key: string]: 0 | 1 | boolean | string | any };
    $group?: { _id: any; [key: string]: any };
    $sort?: { [key: string]: 1 | -1 | { $meta: string } };
    $limit?: number;
    $skip?: number;
    $unwind?: string | { path: string; includeArrayIndex?: string; preserveNullAndEmptyArrays?: boolean };
    $lookup?: { from: string; localField?: string; foreignField?: string; let?: { [key: string]: any }; pipeline?: PipelineStage[]; as: string };
    $addFields?: { [key: string]: any };
    $set?: { [key: string]: any };
    $unset?: string | string[];
    $replaceRoot?: { newRoot: any };
    $replaceWith?: any;
    $count?: string;
    $sample?: { size: number };
    $out?: string | { db?: string; coll: string; timeseries?: { timeField: string; metaField?: string; granularity?: string } };
    $merge?: { into: string | { db: string; coll: string }; on?: string | string[]; let?: { [key: string]: any }; whenMatched?: 'replace' | 'keepExisting' | 'merge' | 'fail' | PipelineStage[]; whenNotMatched?: 'insert' | 'discard' | 'fail' };
    $facet?: { [key: string]: PipelineStage[] };
    $bucket?: { groupBy: any; boundaries: any[]; default?: any; output?: { [key: string]: any } };
    $bucketAuto?: { groupBy: any; buckets: number; output?: { [key: string]: any }; granularity?: 'R5' | 'R10' | 'R20' | 'R40' | 'R80' | '1-2-5' | 'E6' | 'E12' | 'E24' | 'E48' | 'E96' | 'E192' | 'POWERSOF2' };
    $sortByCount?: any;
    $graphLookup?: { from: string; startWith: any; connectFromField: string; connectToField: string; as: string; maxDepth?: number; depthField?: string; restrictSearchWithMatch?: any };
    $unionWith?: string | { coll: string; pipeline?: PipelineStage[] };
    $redact?: any;
    $geoNear?: { near: any; distanceField: string; spherical?: boolean; maxDistance?: number; minDistance?: number; query?: any; distanceMultiplier?: number; includeLocs?: string; key?: string };
    $search?: { index?: string; text?: any; autocomplete?: any; compound?: any; [key: string]: any };
    $searchMeta?: { index?: string; [key: string]: any };
    $densify?: { field: string; partitionByFields?: string[]; range: { step: number; unit?: 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year'; bounds: 'full' | 'partition' | [any, any] } };
    $fill?: { partitionBy?: any; partitionByFields?: string[]; sortBy?: { [key: string]: 1 | -1 }; output: { [key: string]: { value?: any; method?: 'linear' | 'locf' } } };
    $setWindowFields?: { partitionBy?: any; sortBy?: { [key: string]: 1 | -1 }; output: { [key: string]: any } };
    $changeStream?: { allChangesForCluster?: boolean; fullDocument?: 'default' | 'updateLookup' | 'whenAvailable' | 'required'; fullDocumentBeforeChange?: 'off' | 'whenAvailable' | 'required'; resumeAfter?: any; startAfter?: any; startAtOperationTime?: Timestamp; showExpandedEvents?: boolean };
    $collStats?: { latencyStats?: { histograms?: boolean }; storageStats?: { scale?: number }; count?: {}; queryExecStats?: {} };
    $currentOp?: { allUsers?: boolean; idleConnections?: boolean; idleCursors?: boolean; idleSessions?: boolean; localOps?: boolean; backtrace?: boolean };
    $listSessions?: { users?: { user: string; db: string }[]; allUsers?: boolean };
    $documents?: any[];
    $indexStats?: {};
    $planCacheStats?: {};
    $vectorSearch?: { index: string; path: string; queryVector: number[]; numCandidates?: number; limit: number; filter?: any; exact?: boolean };

    // ── Hybrid search (MongoDB 8.0+) ──────────────────────────────────────
    // \\$rankFusion combines input pipelines by reciprocal rank; \\$scoreFusion by a
    // weighted average of normalized scores; \\$score computes one directly.
    $rankFusion?: { input: { pipelines: { [name: string]: PipelineStage[] }; }; combination?: { weights?: { [name: string]: number } }; scoreDetails?: boolean };
    $scoreFusion?: { input: { pipelines: { [name: string]: PipelineStage[] }; normalization?: 'none' | 'sigmoid' | 'minMaxScaler' }; combination?: { method?: 'avg' | 'expression'; weights?: { [name: string]: number }; expression?: any }; scoreDetails?: boolean };
    $score?: { score: any; normalization?: 'none' | 'sigmoid' | 'minMaxScaler'; weight?: any; scoreDetails?: boolean };

    // ── Diagnostics and administration ────────────────────────────────────
    $changeStreamSplitLargeEvent?: {};
    $listSearchIndexes?: { id?: string; name?: string };
    $listSampledQueries?: { namespace?: string };
    $listClusterCatalog?: { shards?: boolean; balancingConfiguration?: boolean };
    $listLocalSessions?: { users?: { user: string; db: string }[]; allUsers?: boolean };
    $querySettings?: { showDebugQueryShape?: boolean };
    $queryStats?: { transformIdentifiers?: { algorithm: string; hmacKey: any } };
    $shardedDataDistribution?: {};

    [key: string]: any;
  }

  // ============================================
  // Aggregation Expressions
  // ============================================
  interface AccumulatorOperators {
    $sum: any;
    $avg: any;
    $first: any;
    $last: any;
    $firstN: { input: any; n: number };
    $lastN: { input: any; n: number };
    $max: any;
    $min: any;
    $maxN: { input: any; n: number };
    $minN: { input: any; n: number };
    $push: any;
    $addToSet: any;
    $stdDevPop: any;
    $stdDevSamp: any;
    $count: {};
    $mergeObjects: any;
    $top: { sortBy: { [key: string]: 1 | -1 }; output: any };
    $topN: { sortBy: { [key: string]: 1 | -1 }; output: any; n: number };
    $bottom: { sortBy: { [key: string]: 1 | -1 }; output: any };
    $bottomN: { sortBy: { [key: string]: 1 | -1 }; output: any; n: number };
    $median: { input: any; method: string };
    $percentile: { input: any; p: number[]; method: string };
    $accumulator: { init: string; initArgs?: any[]; accumulate: string; accumulateArgs: any[]; merge: string; finalize?: string; lang: string };
    // Accumulator forms added in MongoDB 8.1 — the expression spellings are older.
    $concatArrays: any;
    $setUnion: any;
  }

  // ============================================
  // Window Operators (\\$setWindowFields.output only)
  // ============================================
  // Every accumulator above is also valid here; these are the ones that exist ONLY
  // in a window, because each is defined by its position in the sorted partition.
  interface WindowOperators {
    $rank: {};
    $denseRank: {};
    $documentNumber: {};
    $shift: { output: any; by: number; default?: any };
    $expMovingAvg: { input: any; N?: number; alpha?: number };
    $derivative: { input: any; unit?: string };
    $integral: { input: any; unit?: string };
    $covariancePop: [any, any];
    $covarianceSamp: [any, any];
    $linearFill: any;
    $locf: any;
    $minMaxScaler: { input: any; min?: number; max?: number };
  }

  // ============================================
  // Options Interfaces
  // ============================================
  interface Collation {
    locale: string;
    caseLevel?: boolean;
    caseFirst?: 'upper' | 'lower' | 'off';
    strength?: 1 | 2 | 3 | 4 | 5;
    numericOrdering?: boolean;
    alternate?: 'non-ignorable' | 'shifted';
    maxVariable?: 'punct' | 'space';
    backwards?: boolean;
  }

  interface ReadConcern {
    level: 'local' | 'available' | 'majority' | 'linearizable' | 'snapshot';
  }

  interface WriteConcern {
    w?: number | 'majority';
    j?: boolean;
    wtimeout?: number;
  }

  // ============================================
  // Projected result shapes
  // ============================================
  //
  // \`find(filter, { projection: { status: 1 } })\` returns documents with \`_id\` and \`status\` and
  // nothing else, so the cursor is typed with those fields: what a projection is FOR stays visible
  // to everything downstream of it.
  //
  // The derivation is deliberately conservative in the one direction that costs something. A field
  // we wrongly DROP becomes a red squiggle on valid code; a field we wrongly keep is only a
  // suggestion nobody wanted. So a projection this cannot model falls back to the whole document,
  // and a key that is not in the schema is kept as \`any\` rather than dropped — a computed
  // projection names fields the collection does not have, and the schema itself is inferred from a
  // SAMPLE, so "not in the type" never means "not in the document".

  /** The keys a projection excludes — the ones written \`0\` or \`false\`. */
  type ProjectionExcluded<P> = { [K in keyof P]-?: P[K] extends 0 | false ? K : never }[keyof P];
  /** Everything else it names: an inclusion flag, or a computed expression. */
  type ProjectionKept<P> = { [K in keyof P]-?: P[K] extends 0 | false ? never : K }[keyof P];

  /** \`Pick\`, but a key the schema has never seen survives as \`any\` instead of vanishing. */
  type KeepKeys<T, K extends PropertyKey> = Pick<T, Extract<K, keyof T>> & {
    [P in Exclude<K, keyof T>]: any;
  };

  type ProjectedDoc<T, P> = [P] extends [undefined]
    ? T
    : [Extract<keyof P, \`\${string}.\${string}\`>] extends [never]
      ? [ProjectionKept<P>] extends [never]
        ? Omit<T, Extract<ProjectionExcluded<P>, keyof T>>
        : KeepKeys<
            T,
            | Exclude<ProjectionKept<P>, ProjectionExcluded<P>>
            | ('_id' extends ProjectionExcluded<P> ? never : '_id')
          >
      : // A DOTTED key projects into a nested shape — \`{ 'shipping.city': 1 }\` returns a
        // \`shipping\` subdocument, not a field called \`shipping.city\`. Modelling that is a
        // different problem, and guessing it wrong is the failure mode worth avoiding.
        T;

  /** The projection an options bag carries, or \`undefined\` when it carries none. */
  type ProjectionOf<O> = O extends { projection: infer P } ? P : undefined;
${PIPELINE_FOLD_TYPES}
  interface FindOptions<T = any> {
    limit?: number;
    skip?: number;
    sort?: { [P in keyof T]?: 1 | -1 | { $meta: string } } | { [key: string]: 1 | -1 | { $meta: string } };
    projection?: { [P in keyof T]?: 0 | 1 | { $meta: string } } | { [key: string]: 0 | 1 | { $meta: string } | any };
    hint?: string | { [key: string]: 1 | -1 };
    maxTimeMS?: number;
    readConcern?: ReadConcern;
    collation?: Collation;
    allowDiskUse?: boolean;
    noCursorTimeout?: boolean;
    batchSize?: number;
    returnKey?: boolean;
    showRecordId?: boolean;
    min?: any;
    max?: any;
    comment?: string;
    let?: { [key: string]: any };
  }

  interface AggregateOptions {
    allowDiskUse?: boolean;
    batchSize?: number;
    maxTimeMS?: number;
    readConcern?: ReadConcern;
    collation?: Collation;
    hint?: string | { [key: string]: 1 | -1 };
    comment?: string;
    let?: { [key: string]: any };
  }

  interface UpdateOptions {
    upsert?: boolean;
    arrayFilters?: { [key: string]: any }[];
    collation?: Collation;
    hint?: string | { [key: string]: 1 | -1 };
    writeConcern?: WriteConcern;
    let?: { [key: string]: any };
  }

  interface DeleteOptions {
    collation?: Collation;
    hint?: string | { [key: string]: 1 | -1 };
    writeConcern?: WriteConcern;
    let?: { [key: string]: any };
  }

  interface InsertOptions {
    writeConcern?: WriteConcern;
    ordered?: boolean;
  }

  interface FindOneAndModifyOptions<T = any> {
    projection?: { [P in keyof T]?: 0 | 1 | { $meta: string } } | { [key: string]: 0 | 1 | { $meta: string } | any };
    sort?: { [P in keyof T]?: 1 | -1 | { $meta: string } } | { [key: string]: 1 | -1 | { $meta: string } };
    upsert?: boolean;
    returnDocument?: 'before' | 'after';
    collation?: Collation;
    arrayFilters?: { [key: string]: any }[];
    hint?: string | { [key: string]: 1 | -1 };
    maxTimeMS?: number;
    let?: { [key: string]: any };
  }

  interface IndexSpecification {
    key: { [key: string]: 1 | -1 | '2d' | '2dsphere' | 'text' | 'hashed' };
    name?: string;
    unique?: boolean;
    sparse?: boolean;
    background?: boolean;
    expireAfterSeconds?: number;
    partialFilterExpression?: Filter<any>;
    collation?: Collation;
    default_language?: string;
    language_override?: string;
    textIndexVersion?: number;
    weights?: { [key: string]: number };
    '2dsphereIndexVersion'?: number;
    bits?: number;
    min?: number;
    max?: number;
    hidden?: boolean;
  }

  // ============================================
  // Result Types
  // ============================================
  interface InsertOneResult {
    acknowledged: boolean;
    insertedId: ObjectId | any;
  }

  interface InsertManyResult {
    acknowledged: boolean;
    insertedCount: number;
    insertedIds: { [key: number]: ObjectId | any };
  }

  interface UpdateResult {
    acknowledged: boolean;
    matchedCount: number;
    modifiedCount: number;
    upsertedCount: number;
    upsertedId?: ObjectId | any;
  }

  interface DeleteResult {
    acknowledged: boolean;
    deletedCount: number;
  }

  interface BulkWriteResult {
    acknowledged: boolean;
    insertedCount: number;
    insertedIds: { [key: number]: ObjectId | any };
    matchedCount: number;
    modifiedCount: number;
    deletedCount: number;
    upsertedCount: number;
    upsertedIds: { [key: number]: ObjectId | any };
  }

  // ============================================
  // Bulk Operations
  // ============================================
  interface BulkWriteInsertOneOperation<T> { insertOne: { document: T } }
  interface BulkWriteUpdateOneOperation<T> { updateOne: { filter: Filter<T>; update: UpdateFilter<T> | any[]; upsert?: boolean; arrayFilters?: any[]; hint?: any; collation?: Collation } }
  interface BulkWriteUpdateManyOperation<T> { updateMany: { filter: Filter<T>; update: UpdateFilter<T> | any[]; upsert?: boolean; arrayFilters?: any[]; hint?: any; collation?: Collation } }
  interface BulkWriteReplaceOneOperation<T> { replaceOne: { filter: Filter<T>; replacement: T; upsert?: boolean; hint?: any; collation?: Collation } }
  interface BulkWriteDeleteOneOperation<T> { deleteOne: { filter: Filter<T>; hint?: any; collation?: Collation } }
  interface BulkWriteDeleteManyOperation<T> { deleteMany: { filter: Filter<T>; hint?: any; collation?: Collation } }

  type BulkWriteOperation<T> = BulkWriteInsertOneOperation<T> | BulkWriteUpdateOneOperation<T> | BulkWriteUpdateManyOperation<T> | BulkWriteReplaceOneOperation<T> | BulkWriteDeleteOneOperation<T> | BulkWriteDeleteManyOperation<T>;

  // ============================================
  // Cursor Types
  // ============================================
  interface Cursor<T = any> {
    // Chainable cursor methods
    limit(value: number): Cursor<T>;
    skip(value: number): Cursor<T>;
    sort(sort: { [P in keyof T]?: 1 | -1 | { $meta: string } } | { [key: string]: 1 | -1 | { $meta: string } }): Cursor<T>;
    project<const P>(projection: P & { [key: string]: 0 | 1 | any }): Cursor<ProjectedDoc<T, P>>;
    batchSize(value: number): Cursor<T>;
    collation(value: Collation): Cursor<T>;
    comment(value: string): Cursor<T>;
    hint(hint: string | { [key: string]: 1 | -1 }): Cursor<T>;
    max(value: { [key: string]: any }): Cursor<T>;
    min(value: { [key: string]: any }): Cursor<T>;
    maxTimeMS(value: number): Cursor<T>;
    maxAwaitTimeMS(value: number): Cursor<T>;
    allowDiskUse(allow?: boolean): Cursor<T>;
    returnKey(value?: boolean): Cursor<T>;
    showRecordId(value?: boolean): Cursor<T>;
    filter(filter: Filter<T>): Cursor<T>;
    map<U>(transform: (doc: T) => U): Cursor<U>;
    clone(): Cursor<T>;
    rewind(): void;
    // \`noCursorTimeout()\` is NOT a method — it is one of these flags. It was declared as one
    // for a long time, autocompleted, and threw.
    addCursorFlag(
      flag: 'tailable' | 'oplogReplay' | 'noCursorTimeout' | 'awaitData' | 'exhaust' | 'partial',
      value: boolean
    ): Cursor<T>;

    // Terminal operations
    toArray(): Promise<T[]>;
    forEach(iterator: (doc: T) => void | boolean | Promise<void | boolean>): Promise<void>;
    hasNext(): Promise<boolean>;
    next(): Promise<T | null>;
    tryNext(): Promise<T | null>;
    count(): Promise<number>;
    explain(verbosity?: 'queryPlanner' | 'executionStats' | 'allPlansExecution'): Promise<any>;
    close(): Promise<void>;
    stream(): AsyncIterable<T>;
    bufferedCount(): number;
    readBufferedDocuments(number?: number): T[];

    // Iteration support
    [Symbol.asyncIterator](): AsyncIterator<T>;
  }

  // The driver's AggregationCursor is a DIFFERENT shape from a find cursor, not a variant of it:
  // \`collation\`, \`comment\`, \`hint\` and \`allowDiskUse\` are aggregate() OPTIONS here, not chain
  // methods, and in exchange it can grow its own pipeline through the stage shorthands below.
  interface AggregationCursor<T = any> {
    // Chainable cursor configuration
    batchSize(value: number): AggregationCursor<T>;
    maxTimeMS(value: number): AggregationCursor<T>;
    map<U>(transform: (doc: T) => U): AggregationCursor<U>;
    clone(): AggregationCursor<T>;
    rewind(): void;

    // Stage shorthands — each appends to the pipeline, so each reshapes the result exactly as the
    // stage it appends does, and answers the type the same stage answers in the pipeline array.
    addStage<const S extends PipelineStage>(stage: S & PipelineStage): AggregationCursor<FoldStage<T, S>>;
    match(filter: Filter<any>): AggregationCursor<T>;
    project<const P>(projection: P & { [key: string]: any }): AggregationCursor<ProjectedDoc<T, P>>;
    group<const G>(group: G & { _id: any; [key: string]: any }): AggregationCursor<GroupResult<T, G>>;
    sort(sort: { [key: string]: 1 | -1 | { $meta: string } }): AggregationCursor<T>;
    limit(value: number): AggregationCursor<T>;
    skip(value: number): AggregationCursor<T>;
    unwind(field: string | { path: string; preserveNullAndEmptyArrays?: boolean }): AggregationCursor<T>;
    lookup<const L extends { as: string }>(lookup: L & { from: string; localField?: string; foreignField?: string; let?: { [key: string]: any }; pipeline?: PipelineStage[]; as: string }): AggregationCursor<WithStageField<T, L['as'], any[]>>;
    geoNear(geoNear: { near: any; distanceField: string; [key: string]: any }): AggregationCursor<T>;
    redact(expression: any): AggregationCursor<T>;
    /** Appends a \\$out stage. Refused by write protection, exactly like the stage itself. */
    out(destination: string | { db: string; coll: string }): AggregationCursor<T>;

    // Terminal operations
    toArray(): Promise<T[]>;
    forEach(iterator: (doc: T) => void | boolean | Promise<void | boolean>): Promise<void>;
    hasNext(): Promise<boolean>;
    next(): Promise<T | null>;
    tryNext(): Promise<T | null>;
    explain(verbosity?: 'queryPlanner' | 'executionStats' | 'allPlansExecution'): Promise<any>;
    close(): Promise<void>;
    stream(): AsyncIterable<T>;

    // Iteration support
    [Symbol.asyncIterator](): AsyncIterator<T>;
  }

  interface ListIndexesCursor {
    toArray(): Promise<IndexSpecification[]>;
    hasNext(): Promise<boolean>;
    next(): Promise<IndexSpecification | null>;
    close(): Promise<void>;
    [Symbol.asyncIterator](): AsyncIterator<IndexSpecification>;
  }

  interface ListCollectionsCursor {
    toArray(): Promise<any[]>;
    hasNext(): Promise<boolean>;
    next(): Promise<any | null>;
    close(): Promise<void>;
    [Symbol.asyncIterator](): AsyncIterator<any>;
  }

  // ============================================
  // Change Stream Types
  // ============================================
  interface ChangeStreamDocument<T = any> {
    _id: any;
    operationType: 'insert' | 'update' | 'replace' | 'delete' | 'invalidate' | 'drop' | 'dropDatabase' | 'rename';
    fullDocument?: T;
    ns: { db: string; coll: string };
    to?: { db: string; coll: string };
    documentKey?: { _id: ObjectId | any };
    updateDescription?: { updatedFields?: any; removedFields?: string[]; truncatedArrays?: any[] };
    clusterTime?: Timestamp;
    txnNumber?: Long;
    lsid?: { id: any; uid: any };
  }

  interface ChangeStream<T = any> {
    close(): Promise<void>;
    hasNext(): Promise<boolean>;
    next(): Promise<ChangeStreamDocument<T>>;
    tryNext(): Promise<ChangeStreamDocument<T> | null>;
    [Symbol.asyncIterator](): AsyncIterator<ChangeStreamDocument<T>>;
  }

  // ============================================
  // Collection Interface
  // ============================================
  interface Collection<T = any> {
    // Query operations
    find<const O extends FindOptions<T> = FindOptions<T>>(filter?: Filter<T>, options?: O): Cursor<ProjectedDoc<T, ProjectionOf<O>>>;
    findOne<const O extends FindOptions<T> = FindOptions<T>>(filter?: Filter<T>, options?: O): Promise<ProjectedDoc<T, ProjectionOf<O>> | null>;

    // Insert operations
    insertOne(doc: T, options?: InsertOptions): Promise<InsertOneResult>;
    insertMany(docs: T[], options?: InsertOptions): Promise<InsertManyResult>;

    // Update operations
    updateOne(filter: Filter<T>, update: UpdateFilter<T> | any[], options?: UpdateOptions): Promise<UpdateResult>;
    updateMany(filter: Filter<T>, update: UpdateFilter<T> | any[], options?: UpdateOptions): Promise<UpdateResult>;
    replaceOne(filter: Filter<T>, replacement: T, options?: UpdateOptions): Promise<UpdateResult>;
    findOneAndUpdate<const O extends FindOneAndModifyOptions<T> = FindOneAndModifyOptions<T>>(filter: Filter<T>, update: UpdateFilter<T> | any[], options?: O): Promise<ProjectedDoc<T, ProjectionOf<O>> | null>;
    findOneAndReplace<const O extends FindOneAndModifyOptions<T> = FindOneAndModifyOptions<T>>(filter: Filter<T>, replacement: T, options?: O): Promise<ProjectedDoc<T, ProjectionOf<O>> | null>;

    // Delete operations
    deleteOne(filter: Filter<T>, options?: DeleteOptions): Promise<DeleteResult>;
    deleteMany(filter: Filter<T>, options?: DeleteOptions): Promise<DeleteResult>;
    findOneAndDelete<const O extends FindOneAndModifyOptions<T> = FindOneAndModifyOptions<T>>(filter: Filter<T>, options?: O): Promise<ProjectedDoc<T, ProjectionOf<O>> | null>;

    // Count operations
    countDocuments(filter?: Filter<T>, options?: { limit?: number; skip?: number; hint?: any; maxTimeMS?: number; collation?: Collation }): Promise<number>;
    estimatedDocumentCount(options?: { maxTimeMS?: number }): Promise<number>;

    // Distinct operation
    distinct<K extends keyof T>(field: K, filter?: Filter<T>, options?: { collation?: Collation; maxTimeMS?: number }): Promise<T[K][]>;
    distinct(field: string, filter?: Filter<T>, options?: { collation?: Collation; maxTimeMS?: number }): Promise<any[]>;

    // Aggregation
    ${aggregateSignature('T')}

    // Index operations
    createIndex(indexSpec: { [key: string]: 1 | -1 | '2d' | '2dsphere' | 'text' | 'hashed' }, options?: Omit<IndexSpecification, 'key'>): Promise<string>;
    createIndexes(indexSpecs: IndexSpecification[]): Promise<string[]>;
    dropIndex(indexName: string): Promise<any>;
    dropIndexes(): Promise<any>;
    listIndexes(): ListIndexesCursor;
    indexes(): Promise<IndexSpecification[]>;
    indexExists(indexes: string | string[]): Promise<boolean>;
    indexInformation(options?: { full?: boolean }): Promise<any>;

    // Collection management
    drop(): Promise<boolean>;
    rename(newName: string, options?: { dropTarget?: boolean }): Promise<Collection<T>>;
    isCapped(): Promise<boolean>;
    options(): Promise<any>;
    // No \`stats()\`: the driver dropped it from Collection before 7.6.0 and it survives on
    // \`Db\` only. Use \`db.command({ collStats: 'name' })\` or a \`$collStats\` stage.

    // Search indexes (Atlas)
    createSearchIndex(description: { name?: string; definition: any }): Promise<string>;
    createSearchIndexes(descriptions: { name?: string; definition: any }[]): Promise<string[]>;
    dropSearchIndex(name: string): Promise<void>;
    listSearchIndexes(name?: string): AggregationCursor<any>;
    updateSearchIndex(name: string, definition: any): Promise<void>;

    // Bulk operations
    bulkWrite(operations: BulkWriteOperation<T>[], options?: { ordered?: boolean; writeConcern?: WriteConcern }): Promise<BulkWriteResult>;
    initializeOrderedBulkOp(): any;
    initializeUnorderedBulkOp(): any;

    // Watch (change streams)
    watch<C = T>(pipeline?: PipelineStage[], options?: { fullDocument?: 'default' | 'updateLookup' | 'whenAvailable' | 'required'; maxAwaitTimeMS?: number; batchSize?: number; collation?: Collation; startAfter?: any; resumeAfter?: any; startAtOperationTime?: Timestamp }): ChangeStream<C>;
  }

  // ============================================
  // Constructor Functions
  // ============================================
  // \`number\` is deliberately absent: bson refuses it and \`ObjectId(12345)\` throws
  // \`BSONError: Argument passed in does not match the accepted types\`. Use
  // \`ObjectId.createFromTime(seconds)\` for an id from a timestamp. Kept in step with
  // \`ObjectIdInput\` in \`sidecar/providers/mongodb/script/sandboxGlobals.ts\`, which is what actually runs.
  declare const ObjectId: {
    new(id?: string | ObjectId): ObjectId;
    (id?: string | ObjectId): ObjectId;
    isValid(id: any): boolean;
    createFromTime(time: number): ObjectId;
    createFromHexString(hexString: string): ObjectId;
  };

  declare const ISODate: {
    new(dateString?: string): Date;
    (dateString?: string): Date;
  };

  // The numeric constructors hand back real BSON instances, exactly as the sandbox does —
  // a Long stays a Long all the way into the collection. Call .valueOf() (Int32, Double) or
  // .toNumber() (Long) to get a plain JS number back out.
  declare const NumberLong: {
    new(value: number | string): Long;
    (value: number | string): Long;
  };

  declare const NumberInt: {
    new(value: number | string): Int32;
    (value: number | string): Int32;
  };

  declare const NumberDecimal: {
    new(value: number | string): Decimal128;
    (value: number | string): Decimal128;
  };

  declare const Decimal128: {
    new(value: number | string): Decimal128;
    (value: number | string): Decimal128;
  };

  declare const Long: {
    new(value: number | string): Long;
    (value: number | string): Long;
  };

  declare const Int32: {
    new(value: number | string): Int32;
    (value: number | string): Int32;
  };

  declare const Double: {
    new(value: number | string): Double;
    (value: number | string): Double;
  };

  declare const BinData: {
    new(subType: number, base64: string): Binary;
    (subType: number, base64: string): Binary;
  };

  declare const UUID: {
    new(uuid?: string): UUID;
    (uuid?: string): UUID;
  };

  declare const MinKey: {
    new(): MinKey;
    (): MinKey;
  };

  declare const MaxKey: {
    new(): MaxKey;
    (): MaxKey;
  };

  // Shell signature is Timestamp(t, i) where t is seconds since epoch and i is
  // the increment/ordinal — matches getShellGlobals() runtime wrapper.
  declare const Timestamp: {
    new(t?: number | { t: number; i: number }, i?: number): Timestamp;
    (t?: number | { t: number; i: number }, i?: number): Timestamp;
  };

  declare const DBRef: {
    new(collection: string, oid: ObjectId, db?: string): DBRef;
    (collection: string, oid: ObjectId, db?: string): DBRef;
  };

  declare const Code: {
    new(code: string, scope?: Record<string, unknown>): Code;
    (code: string, scope?: Record<string, unknown>): Code;
  };

  // ============================================
  // Global Variables
  // ============================================

  // Note: db declaration is generated dynamically in schema-types.d.ts
  // to include collection-specific overloads. The bare collection global
  // is only available when the tab uses a collection-name comment,
  // so it is not declared ambiently here.

  // Shell helper — shorthand for ObjectId
  declare function id(value?: string | ObjectId): ObjectId;

  // Print / shell helpers
  declare function print(...args: any[]): void;
  declare function printjson(obj: any): void;
  declare function tojson(obj: any, indent?: string | number, nolint?: boolean): string;
  declare function toEJSON(obj: any, options?: { relaxed?: boolean; legacy?: boolean; useBigInt64?: boolean; indent?: number | string }): string;
  declare function sleep(ms: number): Promise<void>;

  // AbortSignal tied to this query's lifetime — aborted when the user cancels
  // the operation or the connection timeout fires. Pass it to fetch(), attach
  // a listener, or use AbortSignal.any([abortSignal, …]) to chain your own
  // cancellation into the sandbox abort.
  declare const abortSignal: AbortSignal;

  // Faker and Luxon are available via type references above
  `;
