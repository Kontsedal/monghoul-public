import type { DriverOption } from '@shared/providers/mongodb/mongoDriverOptions';
import type { MongoContext } from '../parse/types';
import type { StageConstraints } from './stageConstraints';

/**
 * The CONTRACT `resolvePosition` produces and everything downstream reads.
 *
 * Split out of `resolvePosition.ts` when that file passed the 800-line cap. The seam is the one
 * the subsystem already had: `resolvePosition.ts` decides WHERE the cursor is, `positionFamilies.ts`
 * decides what that position TAKES, and both providers render the result. This is the shape all
 * three agree on — a declaration file with no logic in it, which is why it rots on a different
 * clock from the walk that fills it in.
 */

/**
 * The kinds of position that take a DIFFERENT set of operator families.
 *
 * One kind per position, which is the point: precedence is decided here, once, rather than by the
 * order of the branches that ask. Deliberately about SEMANTIC role, not syntax — where the
 * cursor sits syntactically (a key, a value, inside a string) is a separate question that the
 * gates still own, because it decides the range rather than the content.
 */
export type PositionKind =
  /** A stage document, directly in a pipeline. Takes stages and nothing else. */
  | 'pipeline-stage'
  /** A filter or predicate slot — `find()`'s first argument, `$match`, `$geoNear.query`. */
  | 'query-predicate'
  /** An aggregation expression value. The commonest position in a pipeline. */
  | 'expression'
  /** A slot where an ACCUMULATOR is the value — `$group`'s fields, `$bucket.output`. */
  | 'accumulator-slot'
  /** An update document — `$set`, `$inc`, `$push`. */
  | 'update-document'
  /** A `$sort` value: `1`, `-1` or `{ $meta: … }` and nothing else. */
  | 'sort-direction'
  /** A `find()` projection, which since 4.4 also takes computed expressions. */
  | 'projection'
  /** A document being INSERTED, where a top-level `$` key is illegal. */
  | 'no-operators'
  /** A `createIndex` key specification — a direction or an index type, and no operators. */
  | 'index-key'
  /** Nothing classified the position, so everything is offered. */
  | 'unknown';

export interface ResolvedPosition {
  kind: PositionKind;
  /** A geospatial operator encloses the cursor, so its shape specifiers lead. */
  inGeoOperator: boolean;
  /** A `$setWindowFields` output slot also takes the twelve window operators. */
  windowOperators: boolean;
  /** An aggregation `$match` predicate also takes `$sampleRate`; a `find()` filter does not. */
  aggregationPredicate: boolean;
  /**
   * A `$project` / `$addFields`-style value, which takes an inclusion FLAG as well as a computed
   * expression. The kind stays `expression` because the expression family is the larger half.
   */
  projectionLiterals?: boolean;
  /**
   * A `$vectorSearch.filter` — a query predicate, but a PRE-FILTER that takes a subset of MQL.
   * The kind stays `query-predicate`; this narrows which of its operators are legal.
   */
  vectorPreFilter?: boolean;
  /** A `$push` / `$addToSet` argument, which takes the array modifiers and nothing else. */
  arrayModifiers?: boolean;
  /** ...and `$addToSet`'s share of them is `$each` alone. */
  eachOnly?: boolean;
  /** A `$pop` value, which is one of two integers naming an END of the array. */
  popEnds?: boolean;
  /**
   * The position takes nothing, not even a field name. Unlike `no-operators`, whose positions
   * mostly take the user's own fields (`{ $sort: { | } }`), a few take nothing at all
   * (`$collStats`'s `count: {}`, a pipeline element after `$out`). Both providers read an empty
   * list as permission to append the schema, so this one flag keeps the two editors from differing.
   */
  takesNothing?: boolean;
  /**
   * The driver OPTION KEYS this position accepts, when it is a method's options document.
   *
   * `takesNothing` says no schema field belongs here; this says what does. Without it, closing the
   * `find(filter, projection)` contradiction would have traded a wrong list for an empty one —
   * the position would be correctly identified and still answer nothing.
   */
  optionKeys?: readonly DriverOption[];
  /** A `partialFilterExpression`, which takes a documented subset of MQL. */
  partialIndexFilter?: boolean;
  /** An `arrayFilters` element, which forbids `$expr`, `$text` and `$where`. */
  arrayFilter?: boolean;
  /**
   * A sort direction that also accepts `{ $meta: … }` — a `$sort` body or a cursor's `.sort()`.
   * A `$setWindowFields` / `$fill` `sortBy` takes the two directions and nothing else.
   */
  sortMeta?: boolean;
  /** Present exactly when `kind` is `pipeline-stage`. */
  stages?: StageConstraints;
  /**
   * A key of a `$sort` or `$project` body, which names a nested field with a dotted key as a
   * filter does: `{ $sort: { "shipping.city": 1 } }`. `takesDottedKeys` reads it.
   */
  dottedKeys?: boolean;
}

/**
 * Where the cursor's document is rooted, which is the ONE thing the two editors do not share.
 *
 * The query editor reads its root from the AST — which method, which argument, which stage. The
 * stage editor is TOLD: it edits a bare `{ … }` with no `aggregate()` call around it, so its stage
 * operator arrives from `editorContextMap` and cannot be recovered from the text. Everything below
 * the root is identical between them, which is why the parity sweep found 44 disagreements: they
 * were all differences the two editors had no business having.
 */
export type PositionRoot =
  { kind: 'query-document'; ctx: MongoContext } | { kind: 'stage-body'; stageOperator: string };
