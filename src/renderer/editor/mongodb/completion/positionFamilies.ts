/**
 * What a resolved position OFFERS — the families, and the literal values.
 *
 * The resolver (`resolvePosition.ts`) answers WHICH POSITION this is, and this answers WHAT THAT
 * POSITION TAKES. Nothing here reads the document; everything here reads a `ResolvedPosition`.
 *
 * Keeping the split on that line matters because the two change for different reasons. The
 * resolver changes when MongoDB adds a SHAPE — a new call form, a new nesting — and this file
 * changes when it adds an OPERATOR or narrows a slot, which is far more often.
 */

import type { MongoSnippet } from '../mongoSnippets';
import {
  ACCUMULATOR_FORM_EXPRESSIONS,
  ACCUMULATORS,
  AGGREGATION_STAGES,
  EXPRESSIONS,
  GEO_SHAPES,
  QUERY_OPERATORS,
  UPDATE_OPERATORS,
  WINDOW_OPERATORS
} from '../mongoSnippets';
import {
  ADD_TO_SET_MODIFIERS,
  ARRAY_FILTER_FORBIDDEN,
  ARRAY_MODIFIERS,
  CHANGE_STREAM_STAGES,
  DATABASE_ONLY_STAGES,
  DATABASE_PIPELINE_FIRST_STAGES,
  FIRST_STAGE_ONLY,
  INDEX_TYPES,
  MATCH_PREDICATE_EXPRESSIONS,
  PARTIAL_INDEX_FILTER_OPERATORS,
  PROJECTION_OPERATORS,
  stageAllowedIn,
  UPDATE_PIPELINE_STAGES,
  VECTOR_SEARCH_FILTER_OPERATORS,
  VIEW_FORBIDDEN_STAGES
} from './operatorContexts';
import type { ResolvedPosition, StageConstraints } from './resolvePosition';

/** One family of suggestions, in the order they should be offered. */
export interface Family {
  snippets: readonly MongoSnippet[];
  /** Monaco preselects the first entry, for a slot with one obvious answer. */
  preselect?: boolean;
}

/**
 * The literal VALUES a position accepts, for the positions whose whole answer is a literal.
 *
 * Not snippets, so they cannot travel in a `Family` — but they are the same kind of decision, and
 * having them in one place is the point: the stage editor hard-coded `1` / `-1` / `0` and the query
 * editor rendered none of them, so `aggregate([{ $sort: { createdAt: | } }])` offered `$meta` alone
 * in one editor and the two directions plus `$meta` in the other.
 */
export interface LiteralValue {
  label: string;
  insertText: string;
  detail: string;
}

/**
 * The query operators a predicate position accepts: the whole family, except the three slots the
 * manual restricts (a `$vectorSearch` pre-filter and a partial-index filter by allowlist, an
 * `arrayFilters` element by a three-item denylist). Exported so the two renderers that bypass
 * `familiesFor` (the ranking gate after `field: {`, the stage editor's `$match` root) apply the
 * same restrictions.
 */
export function predicateOperators(resolved: ResolvedPosition): readonly MongoSnippet[] {
  if (resolved.vectorPreFilter === true) {
    return QUERY_OPERATORS.filter((op) => VECTOR_SEARCH_FILTER_OPERATORS.has(op.operator));
  }
  if (resolved.partialIndexFilter === true) {
    return QUERY_OPERATORS.filter((op) => PARTIAL_INDEX_FILTER_OPERATORS.has(op.operator));
  }
  if (resolved.arrayFilter === true) {
    return QUERY_OPERATORS.filter((op) => !ARRAY_FILTER_FORBIDDEN.has(op.operator));
  }
  return QUERY_OPERATORS;
}

export function literalsFor(resolved: ResolvedPosition): LiteralValue[] {
  if (resolved.popEnds === true) {
    return [
      { label: '-1', insertText: '-1', detail: 'Remove the FIRST element' },
      { label: '1', insertText: '1', detail: 'Remove the LAST element' }
    ];
  }
  if (resolved.kind === 'sort-direction') {
    return [
      { label: '1', insertText: '1', detail: 'Ascending' },
      { label: '-1', insertText: '-1', detail: 'Descending' }
    ];
  }
  if (resolved.kind === 'index-key') {
    return [
      { label: '1', insertText: '1', detail: 'Ascending index' },
      { label: '-1', insertText: '-1', detail: 'Descending index' },
      ...INDEX_TYPES.map((t) => ({
        label: `"${t}"`,
        insertText: `"${t}"`,
        detail: `${t} index`
      }))
    ];
  }
  if (resolved.kind === 'projection' || resolved.projectionLiterals === true) {
    return [
      { label: '1', insertText: '1', detail: 'Include field' },
      { label: '0', insertText: '0', detail: 'Exclude field' },
      { label: 'true', insertText: 'true', detail: 'Include field' },
      { label: 'false', insertText: 'false', detail: 'Exclude field' }
    ];
  }
  return [];
}

/**
 * The stages legal at a pipeline position — the whole list minus what the position bans.
 *
 * One function, so each rule applies in both places a stage is offered.
 */
export function stagesAllowed(c: StageConstraints): MongoSnippet[] {
  // A pipeline that has already reached a stage which must be LAST takes nothing more. The only
  // rule here that is about what came BEFORE rather than about where the cursor sits.
  if (c.afterFinalStage) return [];
  // "If you omit the `coll` field, you must specify a `pipeline` field with a first stage of
  // `$documents`" — the `$unionWith` field table, stating a one-entry set.
  if (c.sourcelessUnionStart) {
    return AGGREGATION_STAGES.filter((s) => s.operator === '$documents');
  }
  return AGGREGATION_STAGES.filter(
    (s) =>
      (!c.updatePipeline || UPDATE_PIPELINE_STAGES.has(s.operator)) &&
      (!c.changeStream || CHANGE_STREAM_STAGES.has(s.operator)) &&
      // A VIEW is read-only, and it also refuses the three search stages: `$vectorSearch` must
      // run against the collection itself rather than a view over one, and `$search`'s own
      // Behavior section states that it "cannot be used in: a view definition". `$searchMeta` is
      // the same stage's metadata half and carries the restriction with it.
      (!c.viewPipeline || !VIEW_FORBIDDEN_STAGES.has(s.operator)) &&
      (!c.notFirst || !FIRST_STAGE_ONLY.has(s.operator)) &&
      (!c.onACollection || !DATABASE_ONLY_STAGES.has(s.operator)) &&
      (!c.databasePipelineStart || DATABASE_PIPELINE_FIRST_STAGES.has(s.operator)) &&
      stageAllowedIn(s.operator, c.enclosingOperators)
  );
}

/**
 * The families a resolved position takes, in the order they should be offered.
 *
 * A table rather than a branch: adding a position kind is a row here, and the row states its whole
 * answer instead of relying on what an earlier branch already added.
 */
export function familiesFor(resolved: ResolvedPosition): Family[] {
  const geo: Family[] = resolved.inGeoOperator ? [{ snippets: GEO_SHAPES, preselect: true }] : [];

  switch (resolved.kind) {
    case 'pipeline-stage':
      return [{ snippets: resolved.stages ? stagesAllowed(resolved.stages) : AGGREGATION_STAGES }];

    case 'query-predicate':
      return [
        ...geo,
        { snippets: predicateOperators(resolved) },
        // An aggregation `$match` takes `$sampleRate`, which a `find()` filter does not.
        ...(resolved.aggregationPredicate
          ? [
              {
                snippets: EXPRESSIONS.filter((e) => MATCH_PREDICATE_EXPRESSIONS.has(e.operator))
              }
            ]
          : [])
      ];

    case 'expression':
      // The expression FORM of an accumulator name — `{ $max: ['$a','$b'] }` — is an ordinary
      // expression. Offered only where accumulators are NOT, or the list carries two `$max`
      // entries differing only in the snippet they insert.
      return [{ snippets: EXPRESSIONS }, { snippets: ACCUMULATOR_FORM_EXPRESSIONS }];

    case 'accumulator-slot':
      return [
        ...(resolved.windowOperators ? [{ snippets: WINDOW_OPERATORS, preselect: true }] : []),
        { snippets: ACCUMULATORS, preselect: true }
      ];

    case 'update-document': {
      if (resolved.eachOnly === true) {
        return [
          { snippets: UPDATE_OPERATORS.filter((op) => ADD_TO_SET_MODIFIERS.has(op.operator)) }
        ];
      }
      return [
        {
          snippets: resolved.arrayModifiers
            ? UPDATE_OPERATORS.filter((op) => ARRAY_MODIFIERS.has(op.operator))
            : UPDATE_OPERATORS
        }
      ];
    }

    case 'sort-direction':
      return resolved.sortMeta === true
        ? [{ snippets: EXPRESSIONS.filter((e) => e.operator === '$meta'), preselect: true }]
        : [];

    case 'projection':
      // A projection is not only `$slice`/`$elemMatch`/`$meta`: since 4.4 a projected field may be
      // COMPUTED, so cutting the list to the three projection operators removed every expression.
      return [
        {
          snippets: [...QUERY_OPERATORS, ...EXPRESSIONS].filter((op) =>
            PROJECTION_OPERATORS.has(op.operator)
          )
        },
        { snippets: EXPRESSIONS },
        { snippets: ACCUMULATOR_FORM_EXPRESSIONS }
      ];

    case 'index-key':
    case 'no-operators':
      return [];

    case 'unknown':
      return [
        { snippets: QUERY_OPERATORS },
        { snippets: UPDATE_OPERATORS },
        { snippets: EXPRESSIONS },
        { snippets: ACCUMULATORS },
        { snippets: AGGREGATION_STAGES }
      ];
  }
}
