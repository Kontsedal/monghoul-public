import { monaco } from '@renderer/editor/monacoSetup';
import { analyzeStageBody } from '../parse';
import { isInsideComment, matchOperatorAtCursor, stringContextAt } from './completionHelpers';
import { takesDottedKeys } from './fieldPathCompletions';
import { resolvePosition } from './resolvePosition';
import {
  pushBodyKeys,
  pushConstructors,
  pushOperators,
  pushOperatorsAtBrace,
  pushValues
} from './stage/stageCodeCompletions';
import type { StageCursor, StageEditorContext, Suggestions } from './stage/stageCursor';
import {
  pushEnumValues,
  pushStringValues,
  pushVariables,
  rankLookupSlot
} from './stage/stageInStringCompletions';
import { pushStageFieldSuggestions } from './stageFieldCompletions';

/**
 * Completions inside one stage body: a single provider for every stage editor, routed by model
 * URI, since Monaco registers per language. The stage operator comes from `editorContextMap`.
 */

export const editorContextMap = new Map<string, StageEditorContext>();
let globalProviderDisposable: import('monaco-editor').IDisposable | null = null;

// Check whether the character before the current word is a boundary (space, bracket, etc.)
// so we suppress suggestions in the middle of continuous typing.
const BOUNDARY_CHARS = new Set([' ', '\t', '{', '(', '[', ',', ':', ';', '\n', '\r']);

function hasBoundaryBeforeWord(
  model: import('monaco-editor').editor.ITextModel,
  position: import('monaco-editor').Position
): boolean {
  const word = model.getWordUntilPosition(position);
  const charCol = word.startColumn - 1;
  if (charCol <= 0) return true; // start of line
  const charBefore = model.getValueInRange({
    startLineNumber: position.lineNumber,
    startColumn: charCol,
    endLineNumber: position.lineNumber,
    endColumn: charCol + 1
  });
  return BOUNDARY_CHARS.has(charBefore);
}

/**
 * The direction of `field` as the next key of a compound index whose first keys the `$sort` body
 * already names, or null.
 */
function compoundIndexHint({ ctx, fullText }: StageCursor, field: string): number | null {
  if (ctx.stageOperator !== '$sort' || !ctx.indexes) return null;
  // Extract already-typed keys from the body
  const existingKeys = fullText.match(/(?:["']?(\w[\w.]*?)["']?\s*:\s*-?1)/g);
  if (!existingKeys) return null;
  const typedFields = existingKeys.map((k) =>
    k
      .replace(/["']\s*:\s*-?1$/, '')
      .replace(/:\s*-?1$/, '')
      .trim()
  );
  for (const idx of ctx.indexes) {
    const idxKeys = Object.keys(idx.keys);
    // Check if typed fields match the beginning of this index
    const matches = typedFields.every((tf, i) => idxKeys[i] === tf);
    if (matches && idxKeys[typedFields.length] === field) {
      return idx.keys[field] ?? null; // Return the direction from the index
    }
  }
  return null;
}

export function ensureGlobalProvider() {
  if (globalProviderDisposable) return;

  globalProviderDisposable = monaco.languages.registerCompletionItemProvider('javascript', {
    triggerCharacters: ['"', "'", '$', ':', '{', '.'],
    provideCompletionItems: (model, position, context) => {
      // Suppress suggestions when typing continuously without a boundary before the word.
      if (
        context.triggerKind !== monaco.languages.CompletionTriggerKind.TriggerCharacter &&
        !hasBoundaryBeforeWord(model, position)
      ) {
        return { suggestions: [] };
      }

      const uri = model.uri.toString();
      const ctx = editorContextMap.get(uri);
      if (!ctx) return { suggestions: [] };

      const lineContent = model.getLineContent(position.lineNumber);
      const textUntilPosition = lineContent.substring(0, position.column - 1);
      const fullText = model.getValue().substring(0, model.getOffsetAt(position));

      // Single-pass AST analysis for library call detection, operator field, variables
      const stageAnalysis = analyzeStageBody(fullText, model.getOffsetAt(position));

      // Skip MongoDB autocomplete inside utility library calls (_, dayjs, luxon, faker)
      if (stageAnalysis.insideLibraryCall) {
        return { suggestions: [] };
      }

      // The same whole-document scan the query editor uses. Read line-locally, a stage body's
      // `{ note: \`one\n$\` }` reported "not a string" and opened the full operator list inside
      // one, and the apostrophe in `{ a: /it's/, b: { $ } }` reported one that was not there and
      // returned nothing at all.
      const stringCtx = stringContextAt(fullText);
      if (stringCtx.openedOnEarlierLine || isInsideComment(fullText)) {
        return { suggestions: [] };
      }
      const op = ctx.stageOperator;
      /** The query editor's call, with the stage operator as the unwritten root. */
      const resolved = resolvePosition(fullText, { kind: 'stage-body', stageOperator: op });
      const cursor: StageCursor = {
        model,
        position,
        lineContent,
        textUntilPosition,
        fullText,
        ctx,
        stageAnalysis,
        stringCtx,
        operatorMatch: matchOperatorAtCursor(textUntilPosition),
        resolved,
        isValuePosition: /:\s*$/.test(textUntilPosition) && !/:\s*\{\s*$/.test(textUntilPosition)
      };
      const suggestions: Suggestions = [];
      pushOperators(cursor, suggestions);
      pushOperatorsAtBrace(cursor, suggestions);
      pushBodyKeys(cursor, suggestions);
      pushValues(cursor, suggestions);
      pushConstructors(cursor, suggestions);
      pushVariables(cursor, suggestions);
      const collectionSlotAnswered = pushStringValues(cursor, suggestions);

      const boostSort = op === '$sort' || op === '$match';
      /** Set when a filter key's list grows on the next key. See `keyFieldPaths`. */
      const incomplete = pushStageFieldSuggestions(suggestions, {
        paths: ctx.fieldPaths,
        op,
        position,
        fullText,
        textUntilPosition,
        stringCtx,
        resolved,
        // The same filter-key rule the query editor applies, from the same function.
        dottedKeys: takesDottedKeys(resolved),
        isValuePosition: cursor.isValuePosition,
        collectionSlotAnswered,
        isIndexed: (field) => boostSort && ctx.indexedFields?.has(field),
        getCompoundIndexHint: (field) => compoundIndexHint(cursor, field)
      });
      pushEnumValues(cursor, suggestions);
      rankLookupSlot(cursor, suggestions);
      return { suggestions, incomplete };
    }
  });
}
