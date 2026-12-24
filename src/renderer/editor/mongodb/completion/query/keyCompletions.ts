/** The keys the query editor offers in an options document and in an operator's body. */
import { monaco } from '@renderer/editor/monacoSetup';
import { operatorFields, operatorFieldsAt } from '../../operatorSchemas';
import { findEnclosingOperator, isAtKeyPosition, operatorKeyPath } from '../completionHelpers';
import { rangeOnLine } from '../completionItems';
import type { QueryCursor, Suggestions } from './queryCursor';

export function pushDocumentKeys(
  { model, position, fullText, ctx, stringCtx, operatorMatch, resolved }: QueryCursor,
  suggestions: Suggestions
): void {
  /** An operator prefix narrows both key branches below to `$` keys. */
  const typingOperatorPrefix = operatorMatch.hasOperator && !stringCtx.inString;

  // The keys of a method's options document, from `shared/providers/mongodb/mongoDriverOptions.ts`.
  if (!stringCtx.inString && resolved.optionKeys && isAtKeyPosition(fullText)) {
    const word = model.getWordUntilPosition(position);
    const keyRange = rangeOnLine(position, word.startColumn, position.column);
    // No driver option is `$`-prefixed, so typing `$` empties the list, as in the branch below.
    const optionKeys = typingOperatorPrefix
      ? resolved.optionKeys.filter((o) => o.name.startsWith('$'))
      : resolved.optionKeys;
    for (const option of optionKeys) {
      suggestions.push({
        label: option.name,
        kind: monaco.languages.CompletionItemKind.Property,
        insertText: `${option.name}: `,
        detail: option.detail,
        documentation: {
          value: `**${ctx.method ?? 'options'}.${option.name}**\n\n${option.documentation}`
        } as monaco.IMarkdownString,
        sortText: `0_${option.name}`,
        filterText: option.name,
        range: keyRange
      });
    }
  }

  // The keys of the enclosing operator's body, which the TS worker cannot offer. Narrowed to `$`
  // keys while an operator prefix is typed.
  if (
    (!operatorMatch.hasOperator || typingOperatorPrefix) &&
    !stringCtx.inString &&
    isAtKeyPosition(fullText)
  ) {
    const enclosing = findEnclosingOperator(fullText);
    // A body one or more levels down — `$switch.branches[]`, `$fill.output.<field>` — is
    // resolved by the key path from the nearest operator, since `enclosing` is null there.
    const nested = operatorKeyPath(fullText);
    const allFields = enclosing
      ? operatorFields(enclosing)
      : operatorFieldsAt(nested.operator, nested.path);
    const fields = typingOperatorPrefix
      ? allFields.filter((f) => f.name.startsWith('$'))
      : allFields;
    const word = model.getWordUntilPosition(position);
    const keyRange = rangeOnLine(position, word.startColumn, position.column);
    for (const field of fields) {
      suggestions.push({
        label: field.name,
        kind: monaco.languages.CompletionItemKind.Property,
        insertText: `${field.name}: `,
        detail: field.required ? `${field.detail} · required` : field.detail,
        documentation: {
          value: `**${enclosing ?? nested.operator}.${field.name}**

${field.documentation}`
        } as monaco.IMarkdownString,
        // Required keys first — a missing one is an error, an omitted optional one is not.
        sortText: `0${field.required ? 'a' : 'b'}_${field.name}`,
        filterText: field.name,
        range: keyRange
      });
    }
  }
}
