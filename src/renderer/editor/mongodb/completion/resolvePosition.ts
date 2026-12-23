/**
 * What is valid at this cursor, one answer for both editors, so each gate decides only whether to
 * fire and the range. It reads structure through the existing helpers and guesses nothing.
 */

import { driverOptionsFor } from '@shared/providers/mongodb/mongoDriverOptions';
import type { MongoContext } from '../parse/types';
import {
  enclosingKeyChain,
  enclosingKeyPath,
  enclosingOperatorChain,
  isAtPipelineStageLevel,
  isCallPipelineKey,
  pendingValueKey
} from './completionHelpers';
import { IN_GEO_OPERATOR, STAGE_NAMES, UPDATE_OPERATOR_ARGUMENTS } from './operatorContexts';
import type { PositionRoot, ResolvedPosition } from './positionTypes';
import {
  insideExprPosition,
  pipelineStageAt,
  resolveInPipeline,
  resolveInStageBody
} from './stageBodyPosition';
import { stageConstraints, subPipelineConstraints } from './stageConstraints';

// The contract this produces, re-exported so every existing importer keeps one import.
export type { PositionKind, PositionRoot, ResolvedPosition } from './positionTypes';
export type { StageConstraints } from './stageConstraints';

/** A context with nothing known but the stage, for the stage editor's root. */
const EMPTY_CONTEXT: MongoContext = {
  type: 'aggregation',
  method: null,
  argIndex: 0,
  currentStageType: null,
  inPipeline: true,
  inObject: true,
  inArray: false,
  collectionName: null,
  databaseLevel: false
};

/** Option keys whose value is a query predicate. */
const PREDICATE_OPTION_KEYS = new Set([
  'filter',
  'query',
  'validator',
  'arrayFilters',
  'partialFilterExpression'
]);

/** Keys holding the user's own document, where an option name is a field. */
const USER_DOCUMENT_KEYS = new Set(['document', 'replacement']);

/** Keys in an options document whose ARRAY value is an aggregation pipeline. */
const OPTIONS_PIPELINE_KEYS = new Set(['update', 'pipeline']);

/**
 * Inside a pipeline an options document owns: a `[` at a path the call declares
 * (`isCallPipelineKey`), anywhere within it. A `pipeline` field in a JSON Schema is not one.
 */
function inOptionsPipeline(text: string): boolean {
  const path = enclosingKeyPath(text);
  for (let i = 0; i < path.length; i++) {
    const step = path[i]!;
    if (step.bracket !== '[') continue;
    // A positional pipeline, as in `db.createView(name, on, [ … ])`, has no key before its array.
    if (step.name === null) {
      if (path[i + 1]?.bracket === '(' && path[i + 1]?.name === 'createView') return true;
      continue;
    }
    if (!OPTIONS_PIPELINE_KEYS.has(step.name)) continue;
    // The chain from this array outward to the callee, which is what the path table matches on.
    const chain = path
      .slice(i)
      .map((s) => s.name)
      .filter((n): n is string => n !== null);
    if (isCallPipelineKey(chain)) return true;
  }
  return false;
}

/** The function whose arguments the cursor is in, past any braces. */
function nearestCallee(text: string): string | null {
  for (const step of enclosingKeyPath(text)) {
    if (step.bracket === '(') return step.name;
  }
  return null;
}

/**
 * An update document at any depth; nested objects are literals except under `$pull`, `$push` and
 * `$addToSet`.
 */
function resolveUpdateDocument(
  text: string,
  base: { inGeoOperator: boolean; windowOperators: boolean; aggregationPredicate: boolean }
): ResolvedPosition {
  const chain = enclosingOperatorChain(text);
  if (chain.length === 0) return { ...base, kind: 'update-document' };
  // `$push`'s own `$sort` modifier carries a sort SPECIFICATION — `{ $sort: { value: -1 } }` —
  // and it is the nearest operator at that cursor, so the chain has to be read one deeper than
  // its head. Nothing else nests inside a modifier.
  if (chain[0] === '$sort' && chain[1] === '$push') {
    return { ...base, kind: 'sort-direction' };
  }
  // ...and its SCALAR form, `$sort: 1`, which sorts an array of non-documents. No brace is open
  // there, so `$sort` is not in the chain at all and the head is still `$push` — the same
  // pending-key hole the `$sortArray` rule had, in the operator that inspired it.
  if (chain[0] === '$push' && pendingValueKey(text) === '$sort') {
    return { ...base, kind: 'sort-direction' };
  }
  const takes = UPDATE_OPERATOR_ARGUMENTS[chain[0] ?? ''];
  if (takes === 'query') return { ...base, kind: 'query-predicate' };
  if (takes === 'array-modifiers')
    return { ...base, kind: 'update-document', arrayModifiers: true };
  if (takes === 'each-only')
    return { ...base, kind: 'update-document', arrayModifiers: true, eachOnly: true };
  // `$pop` takes one of two integers and nothing else, and the position had no answer at all.
  if (chain[0] === '$pop') return { ...base, kind: 'no-operators', popEnds: true };
  return { ...base, kind: 'no-operators' };
}

/** The one place this is decided. `text` is the whole document up to the cursor. */
export function resolvePosition(text: string, root: PositionRoot): ResolvedPosition {
  const inGeoOperator = IN_GEO_OPERATOR.test(text);
  // `$expr` opens expressions anywhere, read from the operator chain so a closed one does not
  // count.
  // It beats a predicate slot.
  const insideExpr = enclosingOperatorChain(text).includes('$expr');
  const base = { inGeoOperator, windowOperators: false, aggregationPredicate: false };

  // A cursor's `.sort({ score: | })` takes `1`, `-1` or `{ $meta: … }`, exactly as the stage of
  // the same name does. `sort` is not a method any classifier knows, so the position fell through
  // to "unknown context" and opened all 255 — in a document that accepts three things.
  if (nearestCallee(text) === 'sort') {
    return { ...base, kind: 'sort-direction', sortMeta: true };
  }

  // A `$jsonSchema` body takes plain keys only, in every context.
  if (enclosingOperatorChain(text).includes('$jsonSchema')) {
    return { ...base, kind: 'no-operators' };
  }

  if (root.kind === 'stage-body') {
    const op = root.stageOperator;
    // A sub-pipeline inside a stage body is still a pipeline — `$lookup: { pipeline: [ { | } ] }`.
    if (isAtPipelineStageLevel(text, op)) {
      // From `stageConstraints.ts`, so the flags match the query editor's.
      return pipelineStageAt(base, subPipelineConstraints(text, op));
    }
    // Below the stage element it is the query editor's question, with `bodyIsStage` set.
    return resolveInStageBody(
      text,
      { ...EMPTY_CONTEXT, type: 'aggregation', currentStageType: op },
      base,
      insideExpr,
      true
    );
  }

  const ctx = root.ctx;

  // A pipeline ELEMENT is a stage document, whatever the enclosing method is. Asked before the
  // per-context rules because it is the strongest signal there is: an `options` document and an
  // aggregation argument both reach a stage position, and only the brackets say so.
  if ((ctx.type === 'aggregation' || ctx.type === 'options') && isAtPipelineStageLevel(text)) {
    // Unless a stage key's value started without a brace: `[{ $limit: $| }]` is inside `$limit`.
    const pendingStage = pendingValueKey(text);
    if (pendingStage !== null && STAGE_NAMES.has(pendingStage)) {
      return resolveInStageBody(text, { ...ctx, currentStageType: pendingStage }, base, insideExpr);
    }
    return pipelineStageAt(base, stageConstraints(text, ctx));
  }

  switch (ctx.type) {
    case 'update': {
      // An `arrayFilters` element is a QUERY PREDICATE, not an update. `analyzeQuery` classifies
      // everything that is not argument 0 as `update`, so it landed here.
      if (enclosingKeyChain(text).includes('arrayFilters')) {
        return { ...base, kind: 'query-predicate' };
      }
      return resolveUpdateDocument(text, base);
    }

    case 'query': {
      if (insideExpr) return insideExprPosition(text, base);
      return { ...base, kind: 'query-predicate' };
    }

    // A `$match` body is a query predicate, and so are two SLOTS of stages that are otherwise
    // expression-shaped. `$expr` wins over both, which is why it was tested above.
    case 'aggregation':
      return resolveInPipeline(text, ctx, base, insideExpr);

    case 'options': {
      // An options document — `findAndModify({ query, update })`, `bulkWrite`,
      // `createCollection(name, { viewOn, pipeline, validator })`. Which family depends on the key
      // the cursor is under, and `$expr` overrides all of them.
      if (insideExpr) return insideExprPosition(text, base);

      // An options-owned pipeline follows aggregation rules: `update: [` takes stages, `update: {`
      // update operators.
      if (inOptionsPipeline(text)) {
        return resolveInPipeline(text, ctx, base, insideExpr);
      }

      // The outermost option key wins; `document` and `replacement` hold user data and stop the
      // walk.
      for (const key of [...enclosingKeyChain(text)].reverse()) {
        if (USER_DOCUMENT_KEYS.has(key)) return { ...base, kind: 'no-operators' };
        if (PREDICATE_OPTION_KEYS.has(key)) {
          return {
            ...base,
            kind: 'query-predicate',
            // A partial index's filter takes a documented SUBSET of MQL, not the whole family.
            partialIndexFilter: key === 'partialFilterExpression',
            // `arrayFilters` forbids three operators outright.
            arrayFilter: key === 'arrayFilters'
          };
        }
        // A PROJECTION, which since 4.4 may be computed. `fields` is `findAndModify`'s legacy
        // spelling and `projection` is what every modern method calls it.
        if (key === 'fields' || key === 'projection') return { ...base, kind: 'projection' };
        // `wildcardProjection` takes include and exclude flags and no computed values.
        if (key === 'wildcardProjection') {
          return { ...base, kind: 'no-operators', projectionLiterals: true };
        }
        // A `sort` option takes `1` / `-1`, like the stage of the same name.
        if (key === 'sort') return { ...base, kind: 'sort-direction', sortMeta: true };
        // A `hint` is an index KEY PATTERN — the same directions and types `createIndex` takes.
        if (key === 'hint') return { ...base, kind: 'index-key' };
        // A `let` value is an expression, not an update.
        if (key === 'let') return { ...base, kind: 'expression' };
        if (key === 'update') return resolveUpdateDocument(text, base);
      }

      // Other option keys take nothing, so `takesNothing` stops a field fallback. Option names go
      // only at the options document's own level, where the innermost brace has no key.
      const [innermost] = enclosingKeyPath(text);
      const atOptionsRoot = innermost?.bracket === '{' && innermost.name === null;
      return {
        ...base,
        kind: 'no-operators',
        takesNothing: true,
        optionKeys: atOptionsRoot ? (driverOptionsFor(ctx.method) ?? undefined) : undefined
      };
    }

    case 'insert':
      return { ...base, kind: 'no-operators' };

    case 'indexKeys':
      return { ...base, kind: 'index-key' };

    // There is no `projection` CONTEXT. `find`'s second argument is an options document
    // — the Node driver's shape, and the one the sandbox enforces — so a projection is reached
    // through the `projection:` key like every other option, by the walk in `case 'options'`.

    default:
      return { ...base, kind: 'unknown' };
  }
}
