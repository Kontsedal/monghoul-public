/**
 * AST-based stage output field extraction, with schema-aware `$lookup` and `$group._id`
 * resolution.
 */

import type { ArrayExpression, ObjectExpression } from 'estree';
import { collectAllFieldPaths } from '../completion/fieldPaths';
import {
  type AcornNode,
  findProperty,
  getArrayStringValues,
  getObjectKeys,
  getObjectKeyValues,
  getPropertyKeyName,
  getStringPropertyValue
} from './astWalkers';
import { parseExpression, parseFullText } from './parseToAst';
import type { DbSchema, StageOutputFields } from './types';

/** Extract top-level keys from an `ObjectExpression` AST node. */
function extractTopLevelKeysFromAst(obj: ObjectExpression): string[] {
  return getObjectKeys(obj);
}

/** Extract top-level key-value pairs from an `ObjectExpression` AST node. */
function extractTopLevelKeyValuesFromAst(
  obj: ObjectExpression,
  sourceText: string
): { key: string; valueLiteral: string }[] {
  return getObjectKeyValues(obj, sourceText);
}

/**
 * Extract top-level keys from a JSON/JS-like object body string.
 * Parses via acorn-loose, then reads AST properties.
 */
export function extractTopLevelKeys(body: string): string[] {
  const node = parseExpression(body.trim());
  if (node?.type === 'ObjectExpression') {
    return extractTopLevelKeysFromAst(node as ObjectExpression);
  }
  return [];
}

/**
 * Extract top-level key-value pairs from a JSON/JS-like object body string.
 */
export function extractTopLevelKeyValues(body: string): { key: string; valueLiteral: string }[] {
  const trimmed = body.trim();
  const node = parseExpression(trimmed);
  if (node?.type === 'ObjectExpression') {
    // For valueLiteral extraction, we use the wrapped text offset
    // The wrapping adds "(\n" = 2 chars before the body
    return extractTopLevelKeyValuesFromAst(node as ObjectExpression, `(\n${trimmed}\n)`);
  }
  return [];
}

/**
 * Resolve a `$fieldName` reference to its nested field paths.
 * E.g., for `$address` with currentFields `["address", "address.street", "address.city"]`,
 * returns `["street", "city"]`.
 */
function resolveFieldReference(ref: string, currentFields: string[]): string[] {
  const fieldName = ref.startsWith('$') ? ref.slice(1) : ref;
  const prefix = `${fieldName}.`;
  const nested = currentFields
    .filter((f) => f.startsWith(prefix))
    .map((f) => f.slice(prefix.length));
  return nested;
}

/**
 * The fields a document-valued EXPRESSION produces, for the one form that can be read.
 *
 * `$mergeObjects: [ "$$ROOT", { active: true } ]` is the documented way to add a field to the root
 * without listing the rest, so its result is the incoming shape plus the literal objects' keys.
 * `$$ROOT` contributes everything already in scope; any other element this cannot read contributes
 * nothing, which leaves the answer short rather than wrong.
 *
 * Every other expression returns no fields — "the shape is not knowable from here" — which is the
 * honest answer and the one that leaves the previous stage's fields in place.
 */
function mergedObjectFields(node: ObjectExpression, currentFields?: string[]): string[] {
  const prop = node.properties.find(
    (p) => p.type === 'Property' && getPropertyKeyName(p) === '$mergeObjects'
  );
  if (prop?.type !== 'Property' || prop.value.type !== 'ArrayExpression') return [];
  const fields = new Set<string>();
  for (const element of (prop.value as ArrayExpression).elements) {
    if (element?.type === 'ObjectExpression') {
      for (const key of extractTopLevelKeysFromAst(element as ObjectExpression)) fields.add(key);
    } else if (element?.type === 'Literal' && element.value === '$$ROOT' && currentFields) {
      for (const f of currentFields) fields.add(f);
    }
  }
  return [...fields];
}

/**
 * Extract stage operators and body text from an ArrayExpression (sub-pipeline).
 * Used for $facet branch tracking.
 */
function extractSubPipelineStages(
  arr: import('estree').ArrayExpression,
  sourceText: string
): { operator: string; body: string }[] {
  const stages: { operator: string; body: string }[] = [];
  for (const element of arr.elements) {
    if (element?.type !== 'ObjectExpression') continue;
    const obj = element as import('estree').ObjectExpression;
    for (const prop of obj.properties) {
      if (prop.type !== 'Property') continue;
      const keyName = getPropertyKeyName(prop);
      if (keyName?.startsWith('$')) {
        const acornValue = prop.value as AcornNode;
        if (acornValue.start != null && acornValue.end != null) {
          // Extract body text from the parent source text
          // parseExpression wraps with (\n...\n) adding 2 chars, so offset by 2
          const bodyText = sourceText.slice(acornValue.start - 2, acornValue.end - 2);
          stages.push({ operator: keyName, body: bodyText });
        }
        break;
      }
    }
  }
  return stages;
}

/**
 * Determine the output fields produced by an aggregation stage.
 *
 * When `schemas` is provided, $lookup and $graphLookup resolve the `from`
 * collection's schema to add nested field paths (e.g. "orders.total").
 * $group with an object `_id` adds sub-key paths (e.g. "_id.year").
 *
 * When `currentFields` is provided, $replaceRoot/$replaceWith can resolve
 * field references (e.g. `newRoot: "$embedded"`) to their nested paths.
 * $facet sub-pipelines are accumulated to provide nested branch fields.
 */
export function extractStageOutputFields(
  operator: string,
  body: string,
  schemas?: DbSchema[],
  currentFields?: string[]
): StageOutputFields {
  const EMPTY: StageOutputFields = { fields: [], reshapes: false };
  const trimmed = body.trim();
  const node = parseExpression(trimmed);

  switch (operator) {
    case '$addFields':
    case '$set': {
      if (node?.type === 'ObjectExpression') {
        return { fields: extractTopLevelKeysFromAst(node), reshapes: false };
      }
      return EMPTY;
    }

    // Additive too, one level down: `$setWindowFields` adds the keys of its `output` document to
    // the incoming shape and changes nothing else. It sat with the stages that produce nothing,
    // so a `rolling` computed in one was missing from every `"$…"` reference after it — while the
    // same field written by `$addFields` was offered.
    case '$setWindowFields': {
      if (node?.type !== 'ObjectExpression') return EMPTY;
      const windowOutput = findProperty(node, 'output');
      if (windowOutput?.value.type !== 'ObjectExpression') return EMPTY;
      return {
        fields: extractTopLevelKeysFromAst(windowOutput.value as ObjectExpression),
        reshapes: false
      };
    }

    case '$lookup': {
      if (node?.type !== 'ObjectExpression') return EMPTY;
      const obj = node as ObjectExpression;
      const asField = getStringPropertyValue(obj, 'as');
      const fields: string[] = asField ? [asField] : [];

      if (asField && schemas) {
        const fromCollection = getStringPropertyValue(obj, 'from');
        const fromSchema = fromCollection
          ? schemas.find((s) => s.collectionName === fromCollection)
          : undefined;
        const baseFromFields = fromSchema?.schema?.fields
          ? collectAllFieldPaths(fromSchema.schema.fields)
          : [];

        // Check for pipeline form: $lookup with pipeline sub-array
        const pipelineProp = findProperty(obj, 'pipeline');
        if (pipelineProp?.value.type === 'ArrayExpression' && baseFromFields.length > 0) {
          // Pipeline form — run sub-pipeline field accumulation
          const subStages = extractSubPipelineStages(
            pipelineProp.value as import('estree').ArrayExpression,
            trimmed
          );
          if (subStages.length > 0) {
            const subEnabled = subStages.map((s) => ({ ...s, enabled: true }));
            subEnabled.push({ operator: '$match', body: '{}', enabled: true });
            const subPerStage = computeFieldPathsPerStage(subEnabled, baseFromFields, schemas);
            const subOutput = subPerStage[subPerStage.length - 1] ?? [];
            for (const path of subOutput) {
              fields.push(`${asField}.${path}`);
            }
          } else {
            // Empty pipeline — all fields from the from collection pass through
            for (const path of baseFromFields) {
              fields.push(`${asField}.${path}`);
            }
          }
        } else {
          // Basic form (localField/foreignField) — all fields from the from collection
          for (const path of baseFromFields) {
            fields.push(`${asField}.${path}`);
          }
        }
      }

      return { fields, reshapes: false };
    }

    case '$graphLookup': {
      if (node?.type !== 'ObjectExpression') return EMPTY;
      const obj = node as ObjectExpression;
      const asField = getStringPropertyValue(obj, 'as');
      const depthField = getStringPropertyValue(obj, 'depthField');
      const fields: string[] = [];
      if (asField) fields.push(asField);
      // The table puts `depthField` on each TRAVERSED document, which lives in the `as` array —
      // so it is `dest.depth`, not a root field. As a root field it would be offered where it
      // does not exist and missing from the one path that has it.
      if (asField && depthField) fields.push(`${asField}.${depthField}`);

      // Schema-aware: resolve the "from" collection's field paths
      if (asField && schemas) {
        const fromCollection = getStringPropertyValue(obj, 'from');
        if (fromCollection) {
          const schema = schemas.find((s) => s.collectionName === fromCollection);
          if (schema?.schema?.fields) {
            for (const path of collectAllFieldPaths(schema.schema.fields)) {
              fields.push(`${asField}.${path}`);
            }
          }
        }
      }

      return { fields, reshapes: false };
    }

    case '$unwind': {
      if (node?.type === 'ObjectExpression') {
        const indexField = getStringPropertyValue(node, 'includeArrayIndex');
        return { fields: indexField ? [indexField] : [], reshapes: false };
      }
      return EMPTY;
    }

    case '$unionWith': {
      // $unionWith merges documents from another collection.
      // After $unionWith, fields from both collections are available.
      if (node?.type === 'ObjectExpression' && schemas) {
        const obj = node as ObjectExpression;
        const collName = getStringPropertyValue(obj, 'coll');
        if (collName) {
          const schema = schemas.find((s) => s.collectionName === collName);
          if (schema?.schema?.fields) {
            const otherFields = collectAllFieldPaths(schema.schema.fields);
            // Pipeline form narrows the other collection's output
            const pipelineProp = findProperty(obj, 'pipeline');
            if (pipelineProp?.value.type === 'ArrayExpression') {
              const subStages = extractSubPipelineStages(
                pipelineProp.value as import('estree').ArrayExpression,
                trimmed
              );
              if (subStages.length > 0) {
                const subEnabled = subStages.map((s) => ({ ...s, enabled: true }));
                subEnabled.push({ operator: '$match', body: '{}', enabled: true });
                const subPerStage = computeFieldPathsPerStage(subEnabled, otherFields, schemas);
                return {
                  fields: subPerStage[subPerStage.length - 1] ?? [],
                  reshapes: false
                };
              }
            }
            return { fields: otherFields, reshapes: false };
          }
        }
      }
      // String form: $unionWith: "collectionName"
      if (node?.type === 'Literal' && typeof node.value === 'string' && schemas) {
        const collName = node.value as string;
        const schema = schemas.find((s) => s.collectionName === collName);
        if (schema?.schema?.fields) {
          return { fields: collectAllFieldPaths(schema.schema.fields), reshapes: false };
        }
      }
      return EMPTY;
    }

    case '$group': {
      if (node?.type !== 'ObjectExpression') return EMPTY;
      const obj = node as ObjectExpression;
      const keys = extractTopLevelKeysFromAst(obj);

      // Schema-aware: if _id is an object, extract sub-key paths
      const idProp = findProperty(obj, '_id');
      if (idProp && idProp.value.type === 'ObjectExpression') {
        const subKeys = extractTopLevelKeysFromAst(idProp.value as ObjectExpression);
        for (const subKey of subKeys) {
          keys.push(`_id.${subKey}`);
        }
      }

      return { fields: keys, reshapes: true };
    }

    case '$project': {
      if (node?.type !== 'ObjectExpression') return EMPTY;
      const obj = node as ObjectExpression;
      const wrapperText = `(\n${trimmed}\n)`;
      const keyValues = extractTopLevelKeyValuesFromAst(obj, wrapperText);
      if (keyValues.length === 0) return EMPTY;

      const nonIdEntries = keyValues.filter((kv) => kv.key !== '_id');
      const allZero =
        nonIdEntries.length > 0 &&
        nonIdEntries.every((kv) => kv.valueLiteral === '0' || kv.valueLiteral === 'false');

      if (allZero) {
        // Exclusion mode — removes listed fields
        const excluded = nonIdEntries.map((kv) => kv.key);
        const idEntry = keyValues.find((kv) => kv.key === '_id');
        if (idEntry && (idEntry.valueLiteral === '0' || idEntry.valueLiteral === 'false')) {
          excluded.push('_id');
        }
        return { fields: excluded, reshapes: false, removes: true };
      }

      // Inclusion mode
      const keys = keyValues.map((kv) => kv.key);
      const idEntry = keyValues.find((kv) => kv.key === '_id');
      if (idEntry && (idEntry.valueLiteral === '0' || idEntry.valueLiteral === 'false')) {
        // _id explicitly excluded in inclusion mode — remove it
        const idx = keys.indexOf('_id');
        if (idx >= 0) keys.splice(idx, 1);
      } else if (!keys.includes('_id')) {
        // _id included by default unless explicitly excluded
        keys.unshift('_id');
      }
      return { fields: keys, reshapes: true };
    }

    case '$facet': {
      if (node?.type !== 'ObjectExpression') return EMPTY;
      const obj = node as ObjectExpression;
      const fields: string[] = [];

      for (const prop of obj.properties) {
        if (prop.type !== 'Property') continue;
        const branchName = getPropertyKeyName(prop);
        if (!branchName) continue;
        fields.push(branchName);

        // Track sub-pipeline output fields for each branch
        if (prop.value.type === 'ArrayExpression' && currentFields) {
          const subStages = extractSubPipelineStages(prop.value as ArrayExpression, trimmed);
          if (subStages.length > 0) {
            const subEnabled = subStages.map((s) => ({ ...s, enabled: true }));
            // Add a dummy stage to read the final accumulated output
            subEnabled.push({ operator: '$match', body: '{}', enabled: true });
            const subPerStage = computeFieldPathsPerStage(subEnabled, currentFields, schemas);
            const subOutput = subPerStage[subPerStage.length - 1] ?? [];
            for (const f of subOutput) {
              fields.push(`${branchName}.${f}`);
            }
          }
        }
      }

      return { fields, reshapes: true };
    }

    case '$replaceRoot': {
      if (node?.type !== 'ObjectExpression') return { fields: [], reshapes: true };
      const obj = node as ObjectExpression;
      const newRootProp = findProperty(obj, 'newRoot');
      if (!newRootProp) return { fields: [], reshapes: true };

      // Case 1: newRoot is an object literal → extract its keys
      // (skip if it's an expression like { $mergeObjects: [...] })
      if (newRootProp.value.type === 'ObjectExpression') {
        const keys = extractTopLevelKeysFromAst(newRootProp.value as ObjectExpression);
        const isExpression = keys.length > 0 && keys[0]!.startsWith('$');
        if (!isExpression) {
          return { fields: keys, reshapes: true };
        }
      }

      // Case 2: newRoot is a field reference like "$embedded"
      if (newRootProp.value.type === 'Literal' && typeof newRootProp.value.value === 'string') {
        const ref = newRootProp.value.value as string;
        if (ref.startsWith('$') && currentFields) {
          return { fields: resolveFieldReference(ref, currentFields), reshapes: true };
        }
      }

      return { fields: [], reshapes: true };
    }

    case '$replaceWith': {
      // String form: $replaceWith: "$embedded"
      if (node?.type === 'Literal' && typeof node.value === 'string') {
        const ref = node.value as string;
        if (ref.startsWith('$') && currentFields) {
          return { fields: resolveFieldReference(ref, currentFields), reshapes: true };
        }
      }

      // Object form: $replaceWith: { field1: "$a", field2: "$b" }
      if (node?.type === 'ObjectExpression') {
        const keys = extractTopLevelKeysFromAst(node);
        // ...unless the object is an EXPRESSION, in which case its one key is an operator name
        // and not a field. `$replaceWith: { $mergeObjects: [ "$$ROOT", { active: true } ] }` is
        // the documented way to add a field to the root, and it offered `$$mergeObjects` as
        // though the result had a field of that name.
        if (keys.length === 1 && keys[0]?.startsWith('$')) {
          return { fields: mergedObjectFields(node, currentFields), reshapes: true };
        }
        return { fields: keys, reshapes: true };
      }

      return { fields: [], reshapes: true };
    }

    case '$bucket':
    case '$bucketAuto': {
      if (node?.type !== 'ObjectExpression') {
        return { fields: ['_id', 'count'], reshapes: true };
      }
      const outputProp = findProperty(node, 'output');
      if (outputProp?.value.type === 'ObjectExpression') {
        // "If you do not specify an output document, the operation returns a count field" — so
        // with one, `count` exists only if the user declared it, and offering it anyway named a
        // field the documents do not have.
        const outputFields = extractTopLevelKeysFromAst(outputProp.value as ObjectExpression);
        return { fields: ['_id', ...outputFields], reshapes: true };
      }
      return { fields: ['_id', 'count'], reshapes: true };
    }

    case '$count': {
      // $count: "fieldName"
      if (node?.type === 'Literal' && typeof node.value === 'string') {
        return { fields: [node.value], reshapes: true };
      }
      return { fields: [], reshapes: true };
    }

    case '$unset': {
      // $unset: "fieldName" or $unset: ["fieldA", "fieldB"]
      if (node?.type === 'ArrayExpression') {
        const removed = getArrayStringValues(node as ArrayExpression);
        return { fields: removed, reshapes: false, removes: true };
      }
      if (node?.type === 'Literal' && typeof node.value === 'string') {
        return { fields: [node.value], reshapes: false, removes: true };
      }
      return EMPTY;
    }

    // ── $sortByCount (reshaping, not pass-through) ─────────────────────
    case '$sortByCount':
      // Equivalent to $group + $sort. Always produces { _id, count }.
      return { fields: ['_id', 'count'], reshapes: true };

    // `$geoNear` is ADDITIVE, and sat with the pass-through stages: it writes the computed
    // distance into the field named by `distanceField` and, when asked, the matched location
    // into `includeLocs`. Both are names the user chooses, both are on every document the stage
    // emits, and neither was ever offered after it. `pipelineTypes.ts` folds the same two.
    case '$geoNear': {
      if (node?.type !== 'ObjectExpression') return EMPTY;
      const obj = node as ObjectExpression;
      const written = [
        getStringPropertyValue(obj, 'distanceField'),
        getStringPropertyValue(obj, 'includeLocs')
      ].filter((name): name is string => !!name);
      return { fields: written, reshapes: false };
    }

    //
    // None of these emits the collection's documents, so passing the incoming shape through
    // would offer the fields of a collection the stage has stopped reading. `reshapes: true` with
    // no fields says "the shape is something this cannot describe", which is the honest answer and
    // the one that offers nothing rather than something wrong.
    // `pipelineTypes.ts` folds each to an open index signature, which permits everything the
    // completions here offer.
    case '$indexStats':
    case '$collStats':
    case '$currentOp':
    case '$listSessions':
    case '$searchMeta':
      return { fields: [], reshapes: true };

    // `$documents` is the one whose replacement shape IS readable: it is a literal array of
    // literal documents, so its keys are the union of theirs.
    case '$documents': {
      if (node?.type !== 'ArrayExpression') return { fields: [], reshapes: true };
      const keys = new Set<string>();
      for (const element of (node as ArrayExpression).elements) {
        if (element?.type === 'ObjectExpression') {
          for (const key of extractTopLevelKeysFromAst(element as ObjectExpression)) keys.add(key);
        }
      }
      return { fields: [...keys], reshapes: true };
    }

    case '$match':
    case '$sort':
    case '$limit':
    case '$skip':
    case '$sample':
    case '$redact':
    case '$out':
    case '$merge':
      return EMPTY;

    default:
      return EMPTY;
  }
}

/**
 * Compute accumulated field paths for each stage in a pipeline.
 * Returns an array where index i contains the fields available as INPUT to stage i.
 *
 * When `schemas` is provided, $lookup stages resolve the "from" collection's
 * schema to include nested field paths.
 */
export function computeFieldPathsPerStage(
  stages: { operator: string; body: string; enabled: boolean }[],
  baseFieldPaths: string[],
  schemas?: DbSchema[]
): string[][] {
  const result: string[][] = [];
  let currentFields = baseFieldPaths;

  for (let i = 0; i < stages.length; i++) {
    result.push(currentFields);

    if (!stages[i]!.enabled) continue;

    const { fields, reshapes, removes } = extractStageOutputFields(
      stages[i]!.operator,
      stages[i]!.body,
      schemas,
      currentFields
    );
    if (fields.length === 0 && !reshapes) continue;

    if (removes) {
      currentFields = currentFields.filter(
        (f) => !fields.includes(f) && !fields.some((r) => f.startsWith(`${r}.`))
      );
    } else if (reshapes) {
      currentFields = fields;
    } else {
      const merged = new Set(currentFields);
      for (const f of fields) merged.add(f);
      currentFields = [...merged];
    }
  }

  return result;
}

/**
 * Parse completed aggregation stages from code text.
 * Extracts { operator, body } for each stage before the cursor position.
 */
export function extractPriorStagesFromCode(
  fullText: string
): { operator: string; body: string }[] | null {
  // The pipeline may be an `aggregate()` argument OR an aggregation-style UPDATE — `updateOne`,
  // `updateMany`, `findOneAndUpdate` and `findAndModify` all take one as their second argument,
  // and matching only `.aggregate([` meant a `$set` in one never saw the fields an earlier `$set`
  // had produced. The array is what makes it a pipeline in either spelling.
  const aggMatch = fullText.match(
    /\.(?:aggregate|updateOne|updateMany|findOneAndUpdate|findAndModify)\s*\([^[]*\[/
  );
  if (!aggMatch || aggMatch.index === undefined) return null;

  const pipelineStart = aggMatch.index + aggMatch[0].length;
  const pipelineText = fullText.slice(pipelineStart);

  // Parse as a full program — `[...]` is unambiguous (always an array, never a block).
  // Using parseFullText directly avoids the extra (\n...\n) wrapping of parseExpression
  // which would shift AST positions by 2 extra characters.
  const wrapped = `[${pipelineText}]`;
  const ast = parseFullText(wrapped);
  const stmt = ast.body[0];
  if (stmt?.type !== 'ExpressionStatement') return null;
  const expr = stmt.expression;
  if (expr?.type !== 'ArrayExpression') return null;

  const arr = expr as ArrayExpression;
  const stages: { operator: string; body: string }[] = [];
  // The original pipeline text length (positions in wrapped text beyond this are synthetic)
  const realTextEnd = pipelineText.length + 1; // +1 for the leading `[`

  for (const element of arr.elements) {
    if (element?.type !== 'ObjectExpression') continue;
    const obj = element as ObjectExpression;
    const objEnd = (obj as AcornNode).end as number;

    // Skip stages whose closing `}` was auto-inserted by acorn-loose (incomplete stages).
    // A stage is complete only if its end position falls within the actual source text
    // AND the character at that position is actually `}`.
    if (objEnd > realTextEnd || wrapped[objEnd - 1] !== '}') continue;

    // Check if this is a completed stage (has properties with $-prefixed keys)
    for (const prop of obj.properties) {
      if (prop.type !== 'Property') continue;
      const keyName = getPropertyKeyName(prop);
      if (keyName?.startsWith('$')) {
        const acornValue = prop.value as AcornNode;
        if (acornValue.start != null && acornValue.end != null) {
          // Offset by 1 for the leading `[` we added
          const bodyText = pipelineText.slice(acornValue.start - 1, acornValue.end - 1);
          stages.push({ operator: keyName, body: bodyText });
        }
        break; // Only take the first $-prefixed key per stage object
      }
    }
  }

  return stages;
}
