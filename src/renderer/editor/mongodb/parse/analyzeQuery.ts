/**
 * Main "one call" function for QueryEditor autocomplete context.
 * Parses once with acorn-loose, walks the AST to extract all context:
 * library call detection, MongoDB method/arg/stage, prior stages, variables.
 */

import type { CallExpression, Expression, Node, ObjectExpression } from 'estree';
import {
  INDEX_KEY_METHODS,
  REPLACEMENT_METHODS,
  STAGE_NAMES,
  UPDATE_METHODS
} from '../completion/operatorContexts';
import {
  buildParentMap,
  classifyMethod,
  detectOperatorValueField,
  extractCollectionFromChain,
  findNodeAtOffset,
  getArgumentIndex,
  getMethodName,
  getPropertyKeyName,
  isDatabaseLevelCall,
  isInLibraryCallChain,
  walkAncestors
} from './astWalkers';
import { parseFullText } from './parseToAst';
import { extractPriorStagesFromCode } from './stageFields';
import type { DbSchema, QueryAnalysis } from './types';
import { extractUserVariablesFromAst } from './variableExtractor';

type AcornNode = Node & { start: number; end: number };

/**
 * Analyze a full query editor text at a given cursor offset.
 * Returns all context needed for the completion provider in a single call.
 *
 * @param fullText - The full editor text up to and including the cursor position
 * @param cursorOffset - The 0-based character offset of the cursor
 * @param _schemas - Optional collection schemas for $lookup/$group resolution (reserved for stage analysis)
 */
export function analyzeQuery(
  fullText: string,
  cursorOffset: number,
  _schemas?: DbSchema[]
): QueryAnalysis {
  const ast = parseFullText(fullText);
  const parentMap = buildParentMap(ast);
  const cursorNode = findNodeAtOffset(ast, cursorOffset);

  const result: QueryAnalysis = {
    insideLibraryCall: false,
    context: {
      type: 'none',
      method: null,
      argIndex: 0,
      currentStageType: null,
      inPipeline: false,
      inObject: false,
      inArray: false,
      collectionName: null,
      databaseLevel: false
    },
    priorStages: null,
    operatorValueField: null,
    userVariables: []
  };

  if (!cursorNode) return result;

  result.insideLibraryCall = isInLibraryCallChain(cursorNode, parentMap);
  if (result.insideLibraryCall) return result;

  const ancestors = [cursorNode, ...walkAncestors(cursorNode, parentMap)];

  // Track inObject / inArray
  for (const node of ancestors) {
    if (node.type === 'ObjectExpression') result.context.inObject = true;
    if (node.type === 'ArrayExpression') result.context.inArray = true;
  }

  for (const node of ancestors) {
    if (node.type !== 'CallExpression') continue;
    const call = node as CallExpression;
    const methodName = getMethodName(call);
    if (!methodName) continue;
    const classified = classifyMethod(methodName);
    if (!classified) continue;

    result.context.method = methodName;
    result.context.argIndex = getArgumentIndex(call, cursorOffset);

    // Determine context type based on method + argIndex
    if (methodName === 'distinct') {
      // `distinct(field, query, options)` — argument 2 is the options document, and calling it a
      // query offered the whole predicate family inside a `collation`.
      result.context.type =
        result.context.argIndex === 0
          ? 'fieldName'
          : result.context.argIndex === 1
            ? 'query'
            : 'options';
    } else if (classified === 'query') {
      // Argument 1 of EVERY query method is the options document, including `find`'s and
      // `findOne`'s, which mongosh reads as a bare PROJECTION.
      //
      // This sandbox is the Node driver, where the second argument is an options bag and a
      // projection put there is silently ignored. `dbProxy.ts` refuses it outright rather than
      // returning every field, and the injected `.d.ts` reports it as an excess property on
      // `FindOptions`, so completing field names there would offer the one spelling the other two
      // halves of the app both reject. The projection gets its own routing, one key in:
      // `{ projection: { … } }`, which the options branch of `resolvePosition` resolves.
      result.context.type = result.context.argIndex === 0 ? 'query' : 'options';
    } else if (classified === 'update') {
      // An array in the update position is an aggregation-style update (`updateOne(f, [{ $set: …
      // }])`), whose elements are pipeline stages, not update operators. Judged from the argument
      // itself, not any array ancestor, because `{ $push: { tags: { $each: [ { … } ] } } }` is an
      // ordinary update. Only for methods that accept a pipeline: an array for `replaceOne` or
      // `findOneAndReplace` is a mistake, and offering stages would hide it.
      const updatePipeline =
        result.context.argIndex === 1 &&
        UPDATE_METHODS.has(methodName) &&
        call.arguments[1]?.type === 'ArrayExpression';
      if (updatePipeline) {
        result.context.type = 'aggregation';
        result.context.inPipeline = true;
      } else if (result.context.argIndex >= 2) {
        // Argument 2 of any write method is its OPTIONS document — `upsert`, `writeConcern`,
        // `collation`, `hint`, `arrayFilters`, `let`. Classified as an update,
        // `updateOne({}, {}, { hint: { x: $| } })` would be offered `$inc` and `$push` in a
        // document whose keys are none of those. The options router already
        // handles the two keys that DO take a family — `arrayFilters` a predicate and `let` an
        // expression — regardless of which argument they arrive in.
        result.context.type = 'options';
      } else if (result.context.argIndex === 1 && REPLACEMENT_METHODS.has(methodName)) {
        // A REPLACEMENT document, not an update. `replaceOne` and `findOneAndReplace` swap the
        // whole document for the one given, so a top-level `$` key is as illegal as it is in an
        // insert — the server rejects it with "the replacement document must not contain atomic
        // operators". They were classified `update` along with everything past argument 0 and
        // offered `$set` and `$inc`, which is advice to write the one thing that cannot work.
        result.context.type = 'insert';
      } else {
        result.context.type = result.context.argIndex === 0 ? 'query' : 'update';
      }
    } else if (classified === 'insert' && result.context.argIndex >= 1) {
      // `insertOne(doc, options)` / `insertMany(docs, options)` — argument 1 is `writeConcern` and
      // `ordered`, not another document. Classified as an insert along with argument 0, it would
      // be offered the collection's field names, which belong one argument to the left.
      result.context.type = 'options';
    } else if (classified === 'aggregation' && result.context.argIndex >= 1) {
      // `aggregate(pipeline, options)` — argument 1 holds `hint`, `allowDiskUse`, `collation` and
      // friends, and treating it as part of the aggregation offered the 167 expressions in them.
      // The varargs spelling has no options argument at all, so this cannot swallow a stage: the
      // manual makes the two forms exclusive.
      result.context.type = 'options';
    } else if (classified === 'options' && INDEX_KEY_METHODS.has(methodName)) {
      // `createIndex(keys, options)` — argument 0 is the index KEY SPECIFICATION, a map of field
      // to direction or index type, and only argument 1 is the options document. Classifying the
      // whole call as options left the key spec with no values at all.
      result.context.type = result.context.argIndex === 0 ? 'indexKeys' : 'options';
    } else {
      result.context.type = classified;
    }

    // Extract collection name from the call chain
    result.context.collectionName = extractCollectionFromChain(call.callee as Expression);
    result.context.databaseLevel = isDatabaseLevelCall(call.callee as Expression);

    // Check for pipeline array (aggregate)
    if (classified === 'aggregation') {
      for (const ancestor of ancestors) {
        if (ancestor.type === 'ArrayExpression') {
          const acornAncestor = ancestor as AcornNode;
          const acornCall = call as unknown as AcornNode;
          if (acornAncestor.start > acornCall.start) {
            result.context.inPipeline = true;
            break;
          }
        }
      }
    }

    break; // Found the MongoDB method, stop looking
  }

  // ── The collection, when the enclosing call is not a MongoDB method ──
  //
  // A CHAINED cursor method — `.sort()`, `.limit()`, `.skip()` — has no classification, so the
  // loop above skips it and never reaches the `extractCollectionFromChain` line inside it. With
  // the collection null, every field suggestion would fall back to the MERGED set across every
  // collection: `db.collection('orders').find({}).sort({ | })` would offer every field in the
  // database. The chain still names the collection.
  if (result.context.collectionName === null) {
    for (const node of ancestors) {
      if (node.type !== 'CallExpression') continue;
      const chained = extractCollectionFromChain((node as CallExpression).callee as Expression);
      if (chained !== null) {
        result.context.collectionName = chained;
        break;
      }
    }
  }

  if (result.context.type === 'aggregation') {
    // Walk ancestors outward for an object with a `$` key. A key of exactly `$` is skipped: it is
    // the operator being typed, and taking it would report `{ $group: { n: { $| } } }`'s stage as
    // `$` and silence the accumulators. The search stops at the nearest real stage, so a `$match`
    // in a `$lookup` sub-pipeline is a `$match` context, and `$or` is never taken for a stage.
    for (const node of ancestors) {
      if (node.type !== 'ObjectExpression') continue;
      const obj = node as ObjectExpression;
      for (const prop of obj.properties) {
        if (prop.type !== 'Property') continue;
        const key = getPropertyKeyName(prop);
        if (key && STAGE_NAMES.has(key)) {
          result.context.currentStageType = key;
          break;
        }
      }
      if (result.context.currentStageType) break;
    }
  }

  if (result.context.type === 'aggregation') {
    result.priorStages = extractPriorStagesFromCode(fullText);
  }

  result.operatorValueField = detectOperatorValueField(cursorNode, parentMap);

  result.userVariables = extractUserVariablesFromAst(ast);

  return result;
}
