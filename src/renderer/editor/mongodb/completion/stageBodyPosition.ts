import {
  isDynamicKeyMapAt,
  isEmptyDocumentAt,
  operatorFields,
  operatorFieldsAt
} from '../operatorSchemas';
import type { MongoContext } from '../parse/types';
import {
  enclosingKeyChain,
  enclosingOperatorChain,
  isAtKeyPosition,
  isAtPipelineStageLevel,
  operatorKeyPath,
  pendingValueKey,
  stageBodyPath
} from './completionHelpers';
import {
  isAccumulatorSlot,
  NO_OPERATOR_BODY_STAGES,
  QUERY_PREDICATE_SLOTS,
  STAGE_NAMES
} from './operatorContexts';
import type { ResolvedPosition } from './positionTypes';
import { type StageConstraints, stageConstraints } from './stageConstraints';

/** Where inside a stage's body the cursor is; shared by both editors, lexical only. */

/**
 * The key path to the cursor, including a key whose value started without a brace (`values: $|`).
 */
function slotPath(text: string, stageType: string | null, bodyIsStage: boolean): string[] | null {
  const path = stageBodyPath(text, stageType, bodyIsStage);
  if (path === null) return null;
  const pending = pendingValueKey(text);
  return pending === null ? path : [...path, pending];
}

/** Is the cursor in a slot of this stage where an accumulator is the value? */
function inAccumulatorSlot(text: string, stageType: string | null, bodyIsStage: boolean): boolean {
  const path = slotPath(text, stageType, bodyIsStage);
  return (
    path !== null &&
    isAccumulatorSlot(stageType, path, new Set(operatorFields(stageType).map((f) => f.name)))
  );
}

/** Is the cursor under the one slot of this stage that takes a query predicate? */
function inPredicateSlot(text: string, stageType: string | null | undefined): boolean {
  const slot = stageType ? QUERY_PREDICATE_SLOTS[stageType] : undefined;
  return slot !== undefined && enclosingKeyChain(text).includes(slot);
}

/**
 * Whether this is a sort value, and whether `{ $meta: … }` belongs beside the directions: a `$sort`
 * body and `$search.sort` take it; `sortBy` and `$search`'s `order` do not.
 */
function sortValueKind(
  text: string,
  stageType: string | null,
  bodyIsStage: boolean
): null | 'plain' | 'meta' {
  const path = slotPath(text, stageType, bodyIsStage);
  if (path === null) return null;
  // A `$sort` body IS the sort specification, so any key inside it is a direction.
  if (stageType === '$sort') return path.length > 0 ? 'meta' : null;
  // `$search` / `$searchMeta` carry one under `sort`. One level in is the field being sorted; a
  // level deeper is the structured form, whose `order` is a direction too — and whose `noData`
  // takes two STRINGS, so it is not a direction and the depth test cannot simply be `>= 2`.
  if (SORT_KEY_STAGES.has(stageType ?? '')) {
    if (path[0] !== 'sort') return null;
    if (path.length === 2) return 'meta';
    return path.length === 3 && path[2] === 'order' ? 'plain' : null;
  }
  // `$setWindowFields` and `$fill` both carry one under a `sortBy` key, and the stage editor
  // recognised those while the resolver did not — so the same position answered differently
  // depending on which editor asked, which is the class of bug the resolver exists to end.
  const byKey = SORT_BY_STAGES.has(stageType ?? '') && path[0] === 'sortBy' && path.length > 1;
  return byKey ? 'plain' : null;
}

/** Stages that carry a sort specification under a `sortBy` key rather than as their whole body. */
const SORT_BY_STAGES = new Set(['$setWindowFields', '$fill']);

/** Stages whose sort key is `sort`, taking `1`, `-1`, `{ $meta: … }` or a structured form. */
const SORT_KEY_STAGES = new Set(['$search', '$searchMeta']);

/** Operators with a `sortBy` key. `$sortArray` is an expression, so no stage rule sees it. */
const SORT_BY_OPERATORS = new Set([
  '$sortArray',
  // The four ACCUMULATORS that take one. As in `$sortArray`, the slot's syntax is
  // `sortBy: { <field>: <sort order> }`, so `{ $top: { sortBy: { price: | } } }` takes a sort
  // order, not one of the 167 expressions.
  '$top',
  '$bottom',
  '$topN',
  '$bottomN'
]);

/** `$sortArray` sorts arrays of scalars, so its `sortBy` may be a bare direction. */
const SCALAR_SORT_BY_OPERATORS = new Set(['$sortArray']);

/**
 * In an operator's sort spec: `sortBy: |` takes a direction, `sortBy: { |` a field name,
 * `sortBy: { price: |` a direction.
 */
function inOperatorSortValue(text: string): boolean {
  const nested = operatorKeyPath(text);
  if (nested.operator === null || !SORT_BY_OPERATORS.has(nested.operator)) return false;
  const pending = pendingValueKey(text);
  if (nested.path.length === 0) {
    return pending === 'sortBy' && SCALAR_SORT_BY_OPERATORS.has(nested.operator);
  }
  return nested.path[0] === 'sortBy' && pending !== null;
}

/**
 * What `$expr` means here: it switches to expression syntax but keeps an operator's option keys as
 * keys, so `{ $expr: { $dateAdd: { $| } } }` still takes `startDate`.
 */
export function insideExprPosition(
  text: string,
  base: { inGeoOperator: boolean; windowOperators: boolean; aggregationPredicate: boolean },
  bodyIsStage = false,
  stageType: string | null = null
): ResolvedPosition {
  if (inOperatorOptionsKey(text, bodyIsStage, stageType)) {
    return {
      ...base,
      kind: 'no-operators',
      takesNothing: inEmptyDocument(text, bodyIsStage, stageType)
    };
  }
  return { ...base, kind: 'expression' };
}

/** Is the cursor inside a document the table describes as having NO keys — `count: {}`? */
function inEmptyDocument(text: string, bodyIsStage: boolean, stageType: string | null): boolean {
  if (!isAtKeyPosition(text)) return false;
  const nested = operatorKeyPath(text);
  const owner = nested.operator ?? (bodyIsStage ? stageType : null);
  return owner !== null && isEmptyDocumentAt(owner, nested.path);
}

function inOperatorOptionsKey(text: string, bodyIsStage: boolean, stageType: string | null) {
  if (!isAtKeyPosition(text)) return false;
  const nested = operatorKeyPath(text);
  // A stage editor's outermost brace IS the stage's body, so nothing writes the stage name in
  // front of it and `operatorKeyPath` finds no owner — the stage itself is the owner.
  const owner = nested.operator ?? (bodyIsStage ? stageType : null);
  if (owner === null) return false;
  // A document the table describes as EMPTY takes nothing, and that is not the same as a document
  // the table says nothing about: `{ $collStats: { count: { | } } }` is documented as `count: {}`.
  if (isEmptyDocumentAt(owner, nested.path)) return true;
  // A MAP whose keys the user names is a key position too — `let`, `vars`, `output`, `sortBy`.
  // `operatorFieldsAt` returns `[]` there on purpose, which the length test below cannot tell
  // apart from "nothing is known about this level".
  if (isDynamicKeyMapAt(owner, nested.path)) return true;
  return operatorFieldsAt(owner, nested.path).length > 0;
}

/** The nearest stage from the operator chain, for a pipeline the AST did not classify. */
function nearestStage(text: string): string | null {
  for (const op of enclosingOperatorChain(text)) {
    if (STAGE_NAMES.has(op)) return op;
  }
  return null;
}

/** A `pipeline-stage` position; with no stage allowed, the answer is nothing, not fields. */
export function pipelineStageAt(
  base: { inGeoOperator: boolean; windowOperators: boolean; aggregationPredicate: boolean },
  stages: StageConstraints
): ResolvedPosition {
  return { ...base, kind: 'pipeline-stage', stages, takesNothing: stages.afterFinalStage };
}

export function resolveInPipeline(
  text: string,
  ctx: MongoContext,
  base: { inGeoOperator: boolean; windowOperators: boolean; aggregationPredicate: boolean },
  insideExpr: boolean
): ResolvedPosition {
  if (isAtPipelineStageLevel(text)) {
    return pipelineStageAt(base, stageConstraints(text, ctx));
  }
  return resolveInStageBody(text, ctx, base, insideExpr);
}

/**
 * Rules inside a stage body. Split out because at `{ $limit: $| }` the element test would say yes.
 */
export function resolveInStageBody(
  text: string,
  ctx: MongoContext,
  base: { inGeoOperator: boolean; windowOperators: boolean; aggregationPredicate: boolean },
  insideExpr: boolean,
  bodyIsStage = false
): ResolvedPosition {
  const position = stageBodyKind(text, ctx, base, insideExpr, bodyIsStage);
  const stageType = ctx.currentStageType ?? nearestStage(text);
  // A key at the root of a `$sort` or `$project` body names a field with a dotted path, as a
  // filter's key does. Only the root: a nested document's keys are relative to it.
  if (
    !insideExpr &&
    stageType !== null &&
    DOTTED_KEY_STAGES.has(stageType) &&
    position.kind !== 'sort-direction' &&
    (stageBodyPath(text, stageType, bodyIsStage)?.length ?? 1) === 0
  ) {
    return { ...position, dottedKeys: true };
  }
  return position;
}

/** The stages whose body keys are field paths and so take a dotted key. */
const DOTTED_KEY_STAGES = new Set(['$sort', '$project']);

function stageBodyKind(
  text: string,
  ctx: MongoContext,
  base: { inGeoOperator: boolean; windowOperators: boolean; aggregationPredicate: boolean },
  insideExpr: boolean,
  bodyIsStage: boolean
): ResolvedPosition {
  const stageType = ctx.currentStageType ?? nearestStage(text);
  // Before `insideExpr`, because `$sortArray` is itself an expression and may sit inside `$expr`:
  // its `sortBy` is a sort specification wherever it is written.
  if (inOperatorSortValue(text)) return { ...base, kind: 'sort-direction' };
  if (insideExpr) return insideExprPosition(text, base, bodyIsStage, stageType);
  const sortKind = sortValueKind(text, stageType, bodyIsStage);
  if (sortKind !== null) {
    // `$search`'s sort takes `$meta`; its `order` and `sortBy` take directions only.
    return { ...base, kind: 'sort-direction', sortMeta: sortKind === 'meta' };
  }
  if (inAccumulatorSlot(text, stageType, bodyIsStage)) {
    return {
      ...base,
      kind: 'accumulator-slot',
      windowOperators: stageType === '$setWindowFields'
    };
  }
  // After the accumulator slot, where keys and accumulators coexist (`$setWindowFields` output).
  if (inOperatorOptionsKey(text, bodyIsStage, stageType)) {
    return {
      ...base,
      kind: 'no-operators',
      // A described-empty document takes nothing at all; every other key position here takes the
      // user's own field names, which the providers are right to offer.
      takesNothing: inEmptyDocument(text, bodyIsStage, stageType)
    };
  }
  // AFTER the option-key branch, so a `$unwind` or `$out` that HAS opened its brace still gets
  // its own keys — this catches the value position that never opened one, and a `$` written at a
  // key position where only a documented key belongs.
  if (stageType !== null && NO_OPERATOR_BODY_STAGES.has(stageType)) {
    return { ...base, kind: 'no-operators' };
  }

  if (stageType === '$project') {
    // A projected field takes `1` / `0` as readily as a computed expression.
    return { ...base, kind: 'expression', projectionLiterals: true };
  }
  if (!insideExpr && (stageType === '$match' || inPredicateSlot(text, stageType))) {
    if (stageType === '$vectorSearch') {
      return { ...base, kind: 'query-predicate', vectorPreFilter: true };
    }
    // `$sampleRate` only at the top level of a `$match` body.
    const atBodyRoot = (stageBodyPath(text, stageType, bodyIsStage)?.length ?? 1) === 0;
    return {
      ...base,
      kind: 'query-predicate',
      aggregationPredicate: stageType === '$match' && atBodyRoot
    };
  }
  return { ...base, kind: 'expression' };
}
