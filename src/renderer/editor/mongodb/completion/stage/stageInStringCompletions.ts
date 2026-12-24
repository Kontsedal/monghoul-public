/** What a stage editor offers inside a string: `$$` variables, closed sets of values and names. */
import { monaco } from '@renderer/editor/monacoSetup';
import { nameInString } from '@shared/snippetPlaceholder';
import { type StringValueSuggestion, SYSTEM_VARIABLES } from '../../mongoSnippets';
import { extractUserVariables } from '../../parse/variableExtractor';
import {
  detectLookupFromCollection,
  detectPropertyKey,
  enclosingKeyChain
} from '../completionHelpers';
import { rangeOnLine } from '../completionItems';
import { rankLookupSuggestions } from '../relationshipCompletions';
import { isCollectionNameKey } from '../stageStringCompletions';
import { enumFieldAt, stringValuesForKey } from '../stringValueContexts';
import type { StageCursor, Suggestions } from './stageCursor';

/** The `$$` variables: the server's own, and those the stage body defines. */
export function pushVariables(
  { position, fullText, ctx, stageAnalysis, stringCtx }: StageCursor,
  suggestions: Suggestions
): void {
  if (stringCtx.inString) {
    const typed = stringCtx.content;
    if (typed.startsWith('$$')) {
      const replaceStart = stringCtx.stringStart + 2;
      const search = typed.slice(2).toLowerCase();

      // System variables
      for (const sysVar of SYSTEM_VARIABLES) {
        if (search !== '' && !sysVar.name.toLowerCase().includes(`$$${search}`)) continue;
        suggestions.push({
          label: sysVar.name,
          kind: monaco.languages.CompletionItemKind.Constant,
          insertText: sysVar.name,
          range: rangeOnLine(position, replaceStart, position.column),
          detail: sysVar.detail,
          documentation: sysVar.documentation,
          sortText: `0_sysvar_${sysVar.name}`,
          filterText: sysVar.name
        });
      }

      // User-defined variables from current stage body. A `$lookup` editor holds the stage's
      // own body, with no `$lookup` key around it, so its `let` names are read under one.
      const userVars =
        ctx.stageOperator === '$lookup'
          ? extractUserVariables(`{ $lookup: ${fullText}`)
          : stageAnalysis.userVariables;
      for (const uvar of userVars) {
        if (search !== '' && !uvar.name.toLowerCase().includes(`$$${search}`)) continue;
        suggestions.push({
          label: uvar.name,
          kind: monaco.languages.CompletionItemKind.Variable,
          insertText: uvar.name,
          range: rangeOnLine(position, replaceStart, position.column),
          detail: uvar.detail,
          sortText: `0_uservar_${uvar.name}`,
          filterText: uvar.name
        });
      }
    }
  }
}

/**
 * The closed value sets of the property key before the string, and the collection names in a slot
 * that names a collection.
 *
 * @returns true when a collection slot gave its own answer, so no field path belongs after it.
 */
export function pushStringValues(
  { position, fullText, ctx, stringCtx, resolved }: StageCursor,
  suggestions: Suggestions
): boolean {
  let answered = false;
  // ── Context-aware string value suggestions ──
  // Detect property key to offer specific value suggestions
  if (stringCtx.inString && !stringCtx.content.startsWith('$')) {
    const propKey = detectPropertyKey(fullText, stringCtx.stringStartOffset);
    const typed = stringCtx.content;
    const replaceStart = stringCtx.stringStart + 2;
    const rRange = rangeOnLine(position, replaceStart, position.column);

    const addStringSuggestions = (items: StringValueSuggestion[], label: string) => {
      for (const item of items) {
        if (typed !== '' && !item.value.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: item.value,
          kind: monaco.languages.CompletionItemKind.EnumMember,
          insertText: item.value,
          range: rRange,
          detail: `${label}: ${item.detail}`,
          sortText: `0_val_${item.value}`,
          filterText: item.value
        });
      }
    };

    // Closed value sets, with the stage appended to the chain since nothing writes it.
    for (const { items, label } of stringValuesForKey(
      propKey,
      [...enclosingKeyChain(fullText), ctx.stageOperator],
      // A query predicate's keys are application field names, not option names.
      resolved.kind !== 'query-predicate'
    )) {
      addStringSuggestions(items, label);
    }

    // Collection names for $merge, $out, $lookup, $unionWith — and only for those. Keyed on
    // the spelling alone, a `$project` field called `from` was offered the collection list.
    // The operator is the stage's, since the body being edited is the stage's own.
    if (propKey && isCollectionNameKey(propKey, ctx.stageOperator) && ctx.collectionNames) {
      // It ANSWERED, so the generic field list must not append the schema on top of it: a
      // `$lookup`'s `from` offers the collections, not every field of this one after them.
      answered = true;
      for (const name of ctx.collectionNames) {
        if (typed !== '' && !name.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: name,
          kind: monaco.languages.CompletionItemKind.Module,
          insertText: nameInString(name),
          range: rRange,
          detail: 'Collection',
          sortText: `0_coll_${name}`,
          filterText: name
        });
      }
    }
  }
  return answered;
}

/**
 * The known values of an enum field, for a direct value (`status: "pen`) and in an operator
 * (`status: { $in: ["pen`, `$eq: "pen`, `$nin: ["`, `$all: ["`, etc.).
 */
export function pushEnumValues(
  { position, fullText, ctx, stageAnalysis, stringCtx }: StageCursor,
  suggestions: Suggestions
): void {
  if (ctx.enumValues.size > 0 && stringCtx.inString) {
    const typed = stringCtx.content;
    const replaceStart = stringCtx.stringStart + 2;

    // The same function the query editor asks: see `enumFieldAt`.
    const fieldName = enumFieldAt(
      fullText,
      stringCtx.stringStartOffset,
      stageAnalysis.operatorValueField
    );
    if (fieldName) {
      const values = ctx.enumValues.get(fieldName);
      if (values) {
        for (const val of values) {
          if (typed !== '' && !val.toLowerCase().includes(typed.toLowerCase())) continue;
          suggestions.push({
            label: val,
            kind: monaco.languages.CompletionItemKind.EnumMember,
            insertText: val,
            range: rangeOnLine(position, replaceStart, position.column),
            detail: `Enum value for ${fieldName}`,
            sortText: `0_enum_${val}`,
            filterText: val
          });
        }
      }
    }
  }
}

/**
 * The Database Map's order over the `$lookup` slots, once every branch has added its items. A body
 * with no hints keeps the list it built, unchanged.
 */
export function rankLookupSlot(
  { fullText, ctx, stringCtx }: StageCursor,
  suggestions: Suggestions
): void {
  if (ctx.stageOperator === '$lookup' && stringCtx.inString && ctx.relationshipHints?.length) {
    const slot = detectPropertyKey(fullText, stringCtx.stringStartOffset);
    if (slot === 'from' || slot === 'localField' || slot === 'foreignField') {
      rankLookupSuggestions(suggestions, {
        slot,
        source: ctx.collectionName ?? null,
        from: slot === 'from' ? null : detectLookupFromCollection(fullText),
        hints: ctx.relationshipHints
      });
    }
  }
}
