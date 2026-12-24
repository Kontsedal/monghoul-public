import type { monaco } from '@renderer/editor/monacoSetup';
import { CURSOR_METHODS } from '../mongoSnippets';
import { analyzeQuery } from '../parse';
/**
 * Monaco completion for queries: the singleton provider routing to the editor that owns the model,
 * and the dataset-dependent suggestions. `resolvePosition` decides the families.
 */
import { type CompletionDatasets, datasetLookups } from './completionDatasets';
import {
  enclosingOperatorChain,
  isInCollectionCall,
  isInsideComment,
  matchOperatorAtCursor,
  stringContextAt
} from './completionHelpers';
import { makeSnippetItem, rangeOnLine } from './completionItems';
import type { ProviderFn } from './completionRegistry';
import { pushFieldPathSuggestions } from './fieldPathCompletions';
import { pushIdentifierSuggestions } from './identifierCompletions';
import { familiesFor } from './positionFamilies';
import { pushDocumentKeys } from './query/keyCompletions';
import {
  pushOperatorsAtBrace,
  pushPredicateOperators,
  pushTypedOperators,
  pushValueOperators
} from './query/operatorCompletions';
import { priorStageFieldsOf } from './query/priorStageFields';
import type { QueryCursor } from './query/queryCursor';
import {
  pushCollectionNames,
  pushDistinctFields,
  pushEnumValues,
  pushOptionValues,
  pushVariables
} from './query/stringCompletions';
import { hintsHold, lookupSnippets, NO_HINTS } from './relationshipCompletions';
import { resolvePosition } from './resolvePosition';
import { precedingStages } from './stageConstraints';
import { pushStageAwareStringSuggestions } from './stageStringCompletions';

export type { CompletionDatasets } from './completionDatasets';
export {
  ensureQueryGlobalProvider,
  type ProviderFn,
  queryEditorProviders
} from './completionRegistry';
export type { FieldPathInfo } from './fieldPaths';
export { collectAllFieldPaths, collectFieldPathsWithInfo } from './fieldPaths';

export function buildQueryCompletionProvider(data: CompletionDatasets): ProviderFn {
  const { dbSchemas, allCollectionNames } = data;
  const relationshipHints = data.relationshipHints ?? NO_HINTS;
  const { getFieldPaths, getEnumValues, getTypedFieldPaths, fieldTypeDoc } = datasetLookups(data);

  const providerFn: ProviderFn = (model, position) => {
    const lineContent = model.getLineContent(position.lineNumber);
    const textUntilPosition = lineContent.substring(0, position.column - 1);
    const fullText = model.getValue().substring(0, model.getOffsetAt(position));

    const cursorOffset = model.getOffsetAt(position);
    const analysis = analyzeQuery(fullText, cursorOffset, dbSchemas);

    // Skip MongoDB autocomplete when inside utility library calls
    if (analysis.insideLibraryCall) {
      return { suggestions: [] };
    }

    // One scan of the whole document: a line-local read misreads multi-line templates and regexes.
    const stringCtx = stringContextAt(fullText);
    if (stringCtx.openedOnEarlierLine || isInsideComment(fullText)) {
      return { suggestions: [] };
    }
    const suggestions: monaco.languages.CompletionItem[] = [];

    if (stringCtx.inString && isInCollectionCall(textUntilPosition)) {
      pushCollectionNames({ position, stringCtx }, allCollectionNames, dbSchemas, suggestions);
      return { suggestions };
    }

    const ctx = analysis.context;
    const operatorMatch = matchOperatorAtCursor(textUntilPosition);

    /** What is valid here, shared with the stage editor. */
    const resolved = resolvePosition(fullText, { kind: 'query-document', ctx });

    // Merged with the collection's schema fields for autocomplete.
    const priorStageExtraFields = priorStageFieldsOf(analysis, dbSchemas, getFieldPaths);
    const cursor: QueryCursor = {
      model,
      position,
      lineContent,
      textUntilPosition,
      fullText,
      ctx,
      stringCtx,
      operatorMatch,
      resolved
    };

    /** The map's `$lookup` snippets, where a `$lookup` is legal. */
    const mapLookupSnippets = () => {
      if (relationshipHints.length === 0 || resolved.kind !== 'pipeline-stage') return [];
      const lookupLegal = familiesFor(resolved).some((f) =>
        f.snippets.some((snippet) => snippet.operator === '$lookup')
      );
      if (!lookupLegal) return [];
      if (!hintsHold(precedingStages(fullText), resolved.stages?.enclosingOperators ?? [])) {
        return [];
      }
      return lookupSnippets(ctx.collectionName, relationshipHints);
    };
    // Inside a `$lookup` body: the chain's first entry is the stage itself, and anything past it
    // is a pipeline the stage sits in.
    const stringHints =
      relationshipHints.length > 0 &&
      stringCtx.inString &&
      hintsHold(precedingStages(fullText), enclosingOperatorChain(fullText).slice(1))
        ? relationshipHints
        : NO_HINTS;

    // ── 2b. distinct() field name suggestions ─────────────────
    if (ctx.type === 'fieldName' && stringCtx.inString) {
      pushDistinctFields(cursor, getFieldPaths(ctx.collectionName), suggestions);
      return { suggestions };
    }

    pushTypedOperators(cursor, mapLookupSnippets, suggestions);
    pushOperatorsAtBrace(cursor, mapLookupSnippets, suggestions);
    pushPredicateOperators(cursor, getTypedFieldPaths, suggestions);
    pushValueOperators(cursor, suggestions);
    pushDocumentKeys(cursor, suggestions);

    // Cursor methods after `).`; the range starts at the dot, since each snippet carries its own.
    const chainMatch = /\)\s*\.\s*([A-Za-z]*)$/.exec(textUntilPosition);
    if (!stringCtx.inString && chainMatch) {
      const typedMethod = (chainMatch[1] ?? '').toLowerCase();
      const dotColumn = textUntilPosition.lastIndexOf('.') + 1;
      const bRange = { startColumn: dotColumn, endColumn: position.column };
      const noExpand = { ...bRange, includesBraces: false };
      for (const method of CURSOR_METHODS) {
        if (typedMethod !== '' && !method.operator.toLowerCase().startsWith(typedMethod)) continue;
        suggestions.push(makeSnippetItem(method, position, bRange, noExpand, false, false));
      }
    }

    pushIdentifierSuggestions({ model, position, stringCtx, suggestions, rangeOnLine });

    const stageAwareSuggestions = pushStageAwareStringSuggestions({
      ctx,
      stringCtx,
      textUntilPosition,
      fullText,
      position,
      suggestions,
      dbSchemas,
      allCollectionNames,
      rangeOnLine,
      fieldTypeDoc,
      getFieldPaths,
      getTypedFieldPaths,
      priorStageExtraFields,
      relationshipHints: stringHints
    });

    pushVariables(cursor, analysis.userVariables, suggestions);
    pushOptionValues(cursor, suggestions);

    // In `fieldPathCompletions.ts`, split out at the 800-line cap. It owns the level rules and
    // the quoted-key fallback; the two guards it takes are what keep a fallback from burying a
    // gate that already answered. It returns `incomplete` for a filter key with nothing typed.
    const incomplete = pushFieldPathSuggestions({
      ctx,
      stringCtx,
      textUntilPosition,
      fullText,
      position,
      suggestions,
      resolved,
      stageAware: stageAwareSuggestions,
      rangeOnLine,
      fieldTypeDoc,
      getFieldPaths,
      priorStageExtraFields
    });

    const enumValues = getEnumValues(ctx.collectionName);
    if (enumValues.size > 0 && stringCtx.inString && !stageAwareSuggestions) {
      pushEnumValues(cursor, enumValues, analysis.operatorValueField, suggestions);
    }

    return { suggestions, incomplete };
  };

  return providerFn;
}
