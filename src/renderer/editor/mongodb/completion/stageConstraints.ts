/**
 * What narrows the stage list at a `pipeline-stage` position: eight constraints for update, view,
 * change stream, sub-, database and post-write pipelines. This changes when MongoDB adds a
 * placement rule.
 */

import { codeOnly, openBracketStack } from '../parse/documentScan';
import type { MongoContext } from '../parse/types';
import {
  enclosingKeyChain,
  enclosingKeyPath,
  enclosingOperatorChain,
  isFirstElementOfArray
} from './completionHelpers';
import { FINAL_STAGES, UPDATE_METHODS } from './operatorContexts';

/** What narrows the stage list at a `pipeline-stage` position. */
export interface StageConstraints {
  /** An aggregation-style UPDATE pipeline, bound to six stages. */
  updatePipeline: boolean;
  /** A change stream runs over events, not documents. */
  changeStream: boolean;
  /** A VIEW is read-only, so its defining pipeline may not write. */
  viewPipeline: boolean;
  /** Sixteen stages must come first, and this is not the first element. */
  notFirst: boolean;
  /** There IS an underlying collection, so a database-only stage is illegal. */
  onACollection: boolean;
  /** The FIRST element of a `db.aggregate()` pipeline, which must produce its own source. */
  databasePipelineStart: boolean;
  /** A stage that must be LAST already stands in this pipeline, so nothing may follow it. */
  afterFinalStage: boolean;
  /** The first element of a `$unionWith` pipeline with no `coll`, which must be `$documents`. */
  sourcelessUnionStart: boolean;
  /** The operators the cursor is nested inside, for the sub-pipeline restrictions. */
  enclosingOperators: readonly string[];
}

/** Source keys of a sub-pipeline, quoted or not, as EJSON pastes them. */
const SUB_PIPELINE_SOURCE_KEYS: Record<string, RegExp> = {
  $lookup: /(?:\bfrom|["']from["'])\s*:/,
  $unionWith: /(?:\bcoll|["']coll["'])\s*:/
};

/**
 * A brace's own top level from the code-only copy, so a nested, commented or quoted `from` is not a
 * key.
 */
function topLevelOf(text: string, braceIndex: number): string {
  const code = codeOnly(text);
  let depth = 0;
  let out = '';
  for (let i = braceIndex + 1; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    else if (depth === 0) out += ch;
  }
  return out;
}

/** The enclosing `$lookup` or `$unionWith` names a source, read before the cursor only. */
function subPipelineHasSource(text: string, stageOperator?: string): boolean {
  for (const step of enclosingKeyPath(text)) {
    if (step.name === null) continue;
    const key = SUB_PIPELINE_SOURCE_KEYS[step.name];
    if (key) return key.test(topLevelOf(text, step.index));
  }
  return sourceKeyAtStageRoot(text, stageOperator);
}

/**
 * The same for a stage editor, whose outermost brace is the stage body, so the name is supplied.
 */
function sourceKeyAtStageRoot(text: string, stageOperator?: string): boolean {
  if (stageOperator === undefined) return false;
  const key = SUB_PIPELINE_SOURCE_KEYS[stageOperator];
  if (key === undefined) return false;
  const outermost = openBracketStack(text)[0];
  if (outermost === undefined || outermost.char !== '{') return false;
  return key.test(topLevelOf(text, outermost.index));
}

/**
 * Closed stages before the cursor in its array, from the code-only copy, for the must-be-last
 * rules.
 */
function closedStagesBefore(text: string, arrayIndex: number): string[] {
  const code = codeOnly(text);
  const names: string[] = [];
  let depth = 0;
  let pending: string | null = null;
  for (let i = arrayIndex + 1; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === '{' || ch === '[') {
      if (depth === 0 && ch === '{') {
        pending = /^\s*["']?(\$[A-Za-z]\w*)/.exec(code.slice(i + 1, i + 48))?.[1] ?? null;
      }
      depth++;
    } else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0 && ch === '}') {
        if (pending !== null) names.push(pending);
        pending = null;
      }
      if (depth < 0) break; // the array itself closed
    }
  }
  return names;
}

/**
 * The first element of a `$unionWith` pipeline without `coll`, which must be `$documents`, as its
 * manual states. `$lookup` is not assumed to share the rule.
 */
function sourcelessUnionStart(text: string, stageOperator?: string): boolean {
  if (!isFirstElementOfArray(text)) return false;
  const key = SUB_PIPELINE_SOURCE_KEYS['$unionWith'];
  if (key === undefined) return false;
  for (const step of enclosingKeyPath(text)) {
    if (step.name !== '$unionWith') continue;
    return !key.test(topLevelOf(text, step.index));
  }
  // ...and the stage editor, where the `$unionWith` is the body being edited.
  return stageOperator === '$unionWith' && !sourceKeyAtStageRoot(text, stageOperator);
}

/** The stages written before the cursor in its own pipeline array. */
export function precedingStages(text: string): string[] {
  const array = [...openBracketStack(text)].reverse().find((b) => b.char === '[');
  return array === undefined ? [] : closedStagesBefore(text, array.index);
}

/** Does a stage that must be LAST already stand before the cursor in this pipeline? */
function afterFinalStage(text: string): boolean {
  return precedingStages(text).some((s) => FINAL_STAGES.has(s));
}

/** Sub-pipeline constraints in a stage editor: call-decided flags false, the rest from the text. */
export function subPipelineConstraints(text: string, stageOperator: string): StageConstraints {
  return {
    // The four a CALL would decide. A stage editor has no call.
    updatePipeline: false,
    changeStream: false,
    viewPipeline: false,
    databasePipelineStart: false,
    // Everything below is read from the TEXT, and so must match the query editor exactly.
    notFirst: !isFirstElementOfArray(text),
    onACollection: subPipelineHasSource(text, stageOperator),
    afterFinalStage: afterFinalStage(text),
    sourcelessUnionStart: sourcelessUnionStart(text, stageOperator),
    enclosingOperators: [stageOperator, ...enclosingOperatorChain(text)]
  };
}

export function stageConstraints(text: string, ctx: MongoContext): StageConstraints {
  const chain = enclosingOperatorChain(text);
  const keys = enclosingKeyChain(text);
  return {
    updatePipeline:
      (ctx.method !== undefined &&
        ctx.method !== null &&
        ctx.type === 'aggregation' &&
        UPDATE_METHODS.has(ctx.method)) ||
      // `findAndModify` and `bulkWrite` reach a pipeline through an `update:` key rather than an
      // array argument, and it is bound by the same six stages.
      (ctx.type === 'options' && keys.includes('update')),
    changeStream: ctx.method === 'watch',
    // A view's defining pipeline is read-only. `createCollection` names it with a `pipeline` key;
    // `createView(name, on, [ … ])` passes it POSITIONALLY, so there is no key to see and the
    // method is the only signal.
    viewPipeline:
      (ctx.type === 'options' && keys.includes('pipeline')) || ctx.method === 'createView',
    // Answered from the scan's comma depth rather than from `priorStages`, which also sees stages
    // written AFTER the cursor — and a wrong answer here HIDES a stage.
    notFirst: !isFirstElementOfArray(text),
    // `$documents` is legal on the outermost pipeline only for `db.aggregate()`; a sub-pipeline
    // without `from` or `coll` has no source either. From `databaseLevel`, not `collectionName`
    // (null for the `db.orders` shorthand). A `createView` pipeline reads its source collection.
    onACollection:
      (!ctx.databaseLevel && chain.length === 0) ||
      subPipelineHasSource(text) ||
      (ctx.method === 'createView' && chain.length === 0),
    // Nothing may follow a stage that has to be last.
    afterFinalStage: afterFinalStage(text),
    sourcelessUnionStart: sourcelessUnionStart(text),
    // With no collection and nothing produced yet, only a source stage fits; `aggregate` only,
    // since a `createCollection` view pipeline is an ordinary one.
    databasePipelineStart:
      ctx.databaseLevel &&
      ctx.type === 'aggregation' &&
      ctx.method === 'aggregate' &&
      chain.length === 0 &&
      isFirstElementOfArray(text),
    enclosingOperators: chain
  };
}
