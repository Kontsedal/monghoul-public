/**
 * The operators and stages the query editor offers: after a `$`, at an opening brace, and in a bare
 * value position. `positionFamilies.ts` says which families a position takes.
 */
import { monaco } from '@renderer/editor/monacoSetup';
import type { MongoSnippet } from '../../mongoSnippets';
import { calculateSnippetRange, findEnclosingOperator, quotedKeyRange } from '../completionHelpers';
import { makeSnippetItem, rangeOnLine } from '../completionItems';
import { type FieldPathInfo, getTypeAwareOperators } from '../fieldPaths';
import { STAGE_NAMES } from '../operatorContexts';
import { familiesFor, literalsFor, predicateOperators } from '../positionFamilies';
import type { QueryCursor, Suggestions } from './queryCursor';

/** Operators and stages after `$`. A quoted operator key fires inside a string. */
export function pushTypedOperators(
  { position, lineContent, ctx, stringCtx, operatorMatch, resolved }: QueryCursor,
  /** The map's `$lookup` snippets, where a `$lookup` is legal. */
  mapLookupSnippets: () => MongoSnippet[],
  suggestions: Suggestions
): void {
  const quotedOperatorKey = operatorMatch.hasOperator && operatorMatch.quoted && stringCtx.inString;
  if (operatorMatch.hasOperator && (!stringCtx.inString || quotedOperatorKey)) {
    const prefix = operatorMatch.partialOperator.toLowerCase();

    // Calculate snippet range — expands to include surrounding { }
    const snippetRange = quotedOperatorKey
      ? {
          ...quotedKeyRange(lineContent, position.column, operatorMatch.operatorStart),
          includesBraces: false
        }
      : calculateSnippetRange(lineContent, position.column, operatorMatch.operatorStart);
    const baseRange = quotedOperatorKey
      ? quotedKeyRange(lineContent, position.column, operatorMatch.operatorStart)
      : {
          startColumn: operatorMatch.operatorStart + 1,
          endColumn: position.column
        };

    for (const family of familiesFor(resolved)) {
      for (const op of family.snippets) {
        if (prefix !== '' && !op.operator.toLowerCase().includes(`$${prefix}`)) continue;
        suggestions.push(
          makeSnippetItem(
            op,
            position,
            baseRange,
            snippetRange,
            family.preselect ?? false,
            ctx.inObject
          )
        );
      }
    }
    for (const op of mapLookupSnippets()) {
      if (prefix !== '' && !op.operator.toLowerCase().includes(`$${prefix}`)) continue;
      suggestions.push(makeSnippetItem(op, position, baseRange, snippetRange, false, ctx.inObject));
    }
  }
}

/** The same families reached by `{` or `:`: the gates decide only whether to fire and the range. */
export function pushOperatorsAtBrace(
  {
    position,
    lineContent,
    textUntilPosition,
    fullText,
    stringCtx,
    operatorMatch,
    resolved
  }: QueryCursor,
  /** The map's `$lookup` snippets, where a `$lookup` is legal. */
  mapLookupSnippets: () => MongoSnippet[],
  suggestions: Suggestions
): void {
  const valueBraceGate = /:\s*\{\s*$/.test(textUntilPosition);
  if (
    !operatorMatch.hasOperator &&
    !stringCtx.inString &&
    /\{\s*$/.test(textUntilPosition) &&
    // `expression` only in a brace opened by a plain key; a `$` operator's brace holds its keys.
    (resolved.kind === 'pipeline-stage' ||
      resolved.kind === 'accumulator-slot' ||
      // An update document takes only update operators.
      resolved.kind === 'update-document' ||
      (resolved.kind === 'expression' &&
        valueBraceGate &&
        findEnclosingOperator(fullText) === null))
  ) {
    const sRange = calculateSnippetRange(lineContent, position.column, position.column - 1);
    const bRange = { startColumn: position.column, endColumn: position.column };
    for (const family of familiesFor(resolved)) {
      for (const op of family.snippets) {
        suggestions.push(makeSnippetItem(op, position, bRange, sRange, false, true));
      }
    }
    for (const op of mapLookupSnippets()) {
      suggestions.push(makeSnippetItem(op, position, bRange, sRange, false, true));
    }
  }
}

/** Type-aware ranking after `field: {`; an `$expr` position is not a query one. */
export function pushPredicateOperators(
  { position, textUntilPosition, ctx, stringCtx, operatorMatch, resolved }: QueryCursor,
  getTypedFieldPaths: (collectionName: string | null) => FieldPathInfo[],
  suggestions: Suggestions
): void {
  if (
    !operatorMatch.hasOperator &&
    !stringCtx.inString &&
    resolved.kind === 'query-predicate' &&
    /:\s*\{\s*$/.test(textUntilPosition)
  ) {
    const fkMatch = textUntilPosition.match(
      /(?:["']([^"']+)["']|([a-zA-Z_$][\w$.]*))\s*:\s*\{\s*$/
    );
    // The key must be a field, not a stage name.
    const fieldKey = fkMatch ? fkMatch[1] || fkMatch[2] || null : null;
    if (fieldKey !== null && !STAGE_NAMES.has(fieldKey)) {
      const fieldName = fieldKey;
      const typedFields = getTypedFieldPaths(ctx.collectionName);
      const fieldInfo = typedFields.find((f) => f.path === fieldName);
      const priorityOps = getTypeAwareOperators(fieldInfo);

      // The resolved set, so special filters offer their documented subset.
      for (const op of predicateOperators(resolved)) {
        const isPriority = priorityOps.size === 0 || priorityOps.has(op.operator);
        let insertText = op.insertText;
        // Strip outer braces since we're already inside { }
        if (/^\s*\{/.test(insertText)) {
          insertText = insertText.replace(/^\s*\{\s*/, '').replace(/\s*\}\s*$/, '');
        }
        suggestions.push({
          label: op.label,
          kind: monaco.languages.CompletionItemKind.Operator,
          insertText,
          detail:
            isPriority && fieldInfo ? `${op.detail} (${fieldInfo.types.join(' | ')})` : op.detail,
          documentation: op.documentation
            ? ({
                value: `**${op.label}**\n\n${op.documentation}`
              } as monaco.IMarkdownString)
            : undefined,
          sortText: isPriority ? `0_${op.sortText}` : `2_${op.sortText}`,
          filterText: op.operator,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range: rangeOnLine(position, position.column, position.column)
        });
      }
    }
  }
}

/**
 * The families in a bare value position, by the resolved kind; literals cover `no-operators` slots.
 */
export function pushValueOperators(
  { model, position, textUntilPosition, stringCtx, operatorMatch, resolved }: QueryCursor,
  suggestions: Suggestions
): void {
  const literals = literalsFor(resolved);
  if (
    !operatorMatch.hasOperator &&
    !stringCtx.inString &&
    /:\s*$/.test(textUntilPosition) &&
    (resolved.kind === 'expression' ||
      resolved.kind === 'query-predicate' ||
      resolved.kind === 'accumulator-slot' ||
      resolved.kind === 'projection' ||
      resolved.kind === 'index-key' ||
      resolved.kind === 'sort-direction' ||
      literals.length > 0)
  ) {
    const noExpand = {
      startColumn: position.column,
      endColumn: position.column,
      includesBraces: false
    };
    const bRange = { startColumn: position.column, endColumn: position.column };
    for (const family of familiesFor(resolved)) {
      for (const op of family.snippets) {
        suggestions.push(makeSnippetItem(op, position, bRange, noExpand, false, false));
      }
    }
    // The LITERAL values, which are the whole answer at a sort direction and half of it in a
    // projection. Only the stage editor had them, so `aggregate([{ $sort: { at: | } }])` offered
    // `$meta` alone here and `1`, `-1` and `$meta` there — the same position, two answers.
    const word = model.getWordUntilPosition(position);
    const literalRange = rangeOnLine(position, word.startColumn, position.column);
    for (const [i, literal] of literals.entries()) {
      suggestions.push({
        label: literal.label,
        kind: monaco.languages.CompletionItemKind.Value,
        insertText: literal.insertText,
        range: literalRange,
        detail: literal.detail,
        sortText: `0_${i}`
      });
    }
  }
}
