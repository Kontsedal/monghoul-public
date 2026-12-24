/** What a stage editor offers outside a string: operators, body keys, literals and constructors. */
import { monaco } from '@renderer/editor/monacoSetup';
import { SHELL_CONSTRUCTORS } from '../../mongoSnippets';
import { operatorFieldsAt } from '../../operatorSchemas';
import {
  calculateSnippetRange,
  isAtKeyPosition,
  operatorKeyPath,
  quotedKeyRange
} from '../completionHelpers';
import { makeSnippetItem, rangeOnLine } from '../completionItems';
import { familiesFor, literalsFor } from '../positionFamilies';
import type { StageCursor, Suggestions } from './stageCursor';

/** The operators, for a typed `$` prefix. */
export function pushOperators(
  { position, lineContent, fullText, stringCtx, operatorMatch, resolved }: StageCursor,
  suggestions: Suggestions
): void {
  // A QUOTED operator key is legal MongoDB, so it fires from inside its string.
  const quotedOperatorKey = operatorMatch.hasOperator && operatorMatch.quoted && stringCtx.inString;
  if (operatorMatch.hasOperator && (!stringCtx.inString || quotedOperatorKey)) {
    const prefix = operatorMatch.partialOperator.toLowerCase();
    const quoted = quotedKeyRange(lineContent, position.column, operatorMatch.operatorStart);
    const snippetRange = quotedOperatorKey
      ? { ...quoted, includesBraces: false }
      : calculateSnippetRange(lineContent, position.column, operatorMatch.operatorStart);
    const baseRange = quotedOperatorKey
      ? quoted
      : {
          startColumn: operatorMatch.operatorStart + 1,
          endColumn: position.column
        };
    const inObject = /\{[^}]*$/.test(fullText);

    // The families come from the resolver the query editor asks too, so the two editors
    // cannot drift.
    for (const family of familiesFor(resolved)) {
      for (const o of family.snippets) {
        if (prefix !== '' && !o.operator.toLowerCase().includes(`$${prefix}`)) continue;
        suggestions.push(makeSnippetItem(o, position, baseRange, snippetRange, false, inObject));
      }
    }
  }
}

/** The operators as whole `{ $op: ... }` objects, at a `{` with nothing after it. */
export function pushOperatorsAtBrace(
  { position, lineContent, textUntilPosition, stringCtx, operatorMatch, resolved }: StageCursor,
  suggestions: Suggestions
): void {
  // The same families reached by `{`. A bare `{` in a stage body is a key position, so
  // predicates and expressions need the `key: {` form.
  const braceKindNeedsValuePosition =
    resolved.kind === 'query-predicate' || resolved.kind === 'expression';
  const bracePattern = braceKindNeedsValuePosition ? /:\s*\{\s*$/ : /(?:\{|:\s*\{)\s*$/;
  if (
    !operatorMatch.hasOperator &&
    !stringCtx.inString &&
    bracePattern.test(textUntilPosition) &&
    (resolved.kind === 'accumulator-slot' ||
      resolved.kind === 'pipeline-stage' ||
      braceKindNeedsValuePosition)
  ) {
    const sRange = calculateSnippetRange(lineContent, position.column, position.column - 1);
    const bRange = { startColumn: position.column, endColumn: position.column };
    for (const family of familiesFor(resolved)) {
      for (const o of family.snippets) {
        suggestions.push(makeSnippetItem(o, position, bRange, sRange, false, true));
      }
    }
  }
}

/** The keys of the enclosing operator's body, or of the stage's own. */
export function pushBodyKeys(
  { model, position, fullText, ctx, stringCtx, operatorMatch }: StageCursor,
  suggestions: Suggestions
): void {
  // The keys of the enclosing operator, which TypeScript cannot offer here, narrowed while an
  // operator prefix is typed, as in the query editor.
  const typingOperatorPrefix = operatorMatch.hasOperator && !stringCtx.inString;
  if (!stringCtx.inString && isAtKeyPosition(fullText)) {
    // Reaching the outermost brace without an operator means a path from the stage's own body.
    const nested = operatorKeyPath(fullText);
    const enclosing = nested.operator ?? ctx.stageOperator;
    const allFields = operatorFieldsAt(enclosing, nested.path);
    const fields = typingOperatorPrefix
      ? allFields.filter((f) => f.name.startsWith('$'))
      : allFields;
    const word = model.getWordUntilPosition(position);
    const keyRange = rangeOnLine(position, word.startColumn, position.column);

    // A `$match` body's keys are field names; `$` reaches the operators.
    for (const field of fields) {
      suggestions.push({
        label: field.name,
        kind: monaco.languages.CompletionItemKind.Property,
        insertText: `${field.name}: `,
        detail: field.required ? `${field.detail} · required` : field.detail,
        documentation: {
          value: `**${enclosing}.${field.name}**

${field.documentation}`
        } as monaco.IMarkdownString,
        sortText: `0${field.required ? 'a' : 'b'}_${field.name}`,
        filterText: field.name,
        range: keyRange
      });
    }
  }
}

/** The literals and the expressions at a bare value position. */
export function pushValues(
  { model, position, stringCtx, operatorMatch, resolved, isValuePosition }: StageCursor,
  suggestions: Suggestions
): void {
  if (!operatorMatch.hasOperator && !stringCtx.inString && isValuePosition) {
    /** Literals from the query editor's table, not by key name. */
    const word = model.getWordUntilPosition(position);
    const wordRange = rangeOnLine(position, word.startColumn, position.column);
    const literals = literalsFor(resolved);
    for (const [i, literal] of literals.entries()) {
      suggestions.push({
        label: literal.label,
        kind: monaco.languages.CompletionItemKind.Value,
        insertText: literal.insertText,
        range: wordRange,
        detail: literal.detail,
        sortText: `0_${i}`
      });
    }

    // Families at a bare value position come from the resolver.
    {
      const noExpand = {
        startColumn: position.column,
        endColumn: position.column,
        includesBraces: false
      };
      const bRange = { startColumn: position.column, endColumn: position.column };
      for (const family of familiesFor(resolved)) {
        for (const o of family.snippets) {
          suggestions.push(makeSnippetItem(o, position, bRange, noExpand, false, false));
        }
      }
    }
  }
}

/** `ISODate`, `new Date` and the shell's constructors, once their first letters are typed. */
export function pushConstructors(
  { model, position, stringCtx }: StageCursor,
  suggestions: Suggestions
): void {
  // ── ISODate / new Date helpers ──
  if (!stringCtx.inString) {
    const word = model.getWordUntilPosition(position);
    const typedWord = word.word.toLowerCase();
    if (
      typedWord.length >= 1 &&
      ('isodate'.startsWith(typedWord) ||
        'date'.startsWith(typedWord) ||
        'new'.startsWith(typedWord))
    ) {
      const now = new Date().toISOString();
      const wordRange = rangeOnLine(position, word.startColumn, position.column);

      if ('isodate'.startsWith(typedWord)) {
        suggestions.push({
          label: 'ISODate',
          kind: monaco.languages.CompletionItemKind.Function,
          insertText: `ISODate("\${1:${now}}")`,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range: wordRange,
          detail: 'ISODate with current timestamp',
          documentation: 'Inserts ISODate() with the current date/time',
          sortText: '0_ISODate',
          filterText: 'ISODate'
        });
      }

      if ('date'.startsWith(typedWord) || 'new'.startsWith(typedWord)) {
        suggestions.push({
          label: 'new Date',
          kind: monaco.languages.CompletionItemKind.Function,
          insertText: `new Date("\${1:${now}}")`,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range: wordRange,
          detail: 'new Date with current timestamp',
          documentation: 'Inserts new Date() with the current date/time',
          sortText: '0_newDate',
          filterText: 'newDate Date'
        });
      }
    }

    // ── Shell constructor suggestions ──
    if (typedWord.length >= 2) {
      const ctorRange = rangeOnLine(position, word.startColumn, position.column);
      for (const ctor of SHELL_CONSTRUCTORS) {
        if (!ctor.filterText.toLowerCase().startsWith(typedWord)) continue;
        suggestions.push({
          label: ctor.label,
          kind: monaco.languages.CompletionItemKind.Constructor,
          insertText: ctor.insertText,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range: ctorRange,
          detail: ctor.detail,
          documentation: ctor.documentation,
          sortText: `0z_${ctor.label}`,
          filterText: ctor.filterText
        });
      }
    }
  }
}
