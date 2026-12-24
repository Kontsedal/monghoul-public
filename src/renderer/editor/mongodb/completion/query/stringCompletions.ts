/** What the query editor offers inside a string: names, `$$` variables and closed sets of values. */
import { monaco } from '@renderer/editor/monacoSetup';
import { nameInString } from '@shared/snippetPlaceholder';
import { type StringValueSuggestion, SYSTEM_VARIABLES } from '../../mongoSnippets';
import type { ExtractedVariable } from '../../parse/types';
import type { DbSchema } from '../../types';
import { detectPropertyKey, enclosingKeyChain } from '../completionHelpers';
import { rangeOnLine } from '../completionItems';
import { enumFieldAt, stringValuesForKey } from '../stringValueContexts';
import type { QueryCursor, Suggestions } from './queryCursor';

/** The collections, in the name of a `db.collection()` call. */
export function pushCollectionNames(
  { position, stringCtx }: Pick<QueryCursor, 'position' | 'stringCtx'>,
  allCollectionNames: string[],
  dbSchemas: DbSchema[],
  suggestions: Suggestions
): void {
  const typed = stringCtx.content;
  const replaceStart = stringCtx.stringStart + 2; // 1-based, after quote
  for (const name of allCollectionNames) {
    if (typed !== '' && !name.toLowerCase().includes(typed.toLowerCase())) continue;
    const schema = dbSchemas.find((s) => s.collectionName === name)?.schema;
    const fieldCount = schema?.fields?.length ?? 0;
    suggestions.push({
      label: name,
      kind: monaco.languages.CompletionItemKind.Variable,
      insertText: nameInString(name),
      range: rangeOnLine(position, replaceStart, position.column),
      detail: 'Collection name',
      documentation:
        fieldCount > 0
          ? ({
              value: `**${name}**\n\n${fieldCount} top-level fields: ${schema!.fields
                .slice(0, 8)
                .map((f) => `\`${f.name}\``)
                .join(', ')}${fieldCount > 8 ? ', ...' : ''}`
            } as monaco.IMarkdownString)
          : undefined,
      sortText: `0_${name}`,
      filterText: name
    });
  }
}

/** The field names of a `distinct()` call. */
export function pushDistinctFields(
  { position, stringCtx }: Pick<QueryCursor, 'position' | 'stringCtx'>,
  fields: string[],
  suggestions: Suggestions
): void {
  const typed = stringCtx.content;
  const replaceStart = stringCtx.stringStart + 2;
  for (const path of fields) {
    if (typed !== '' && !path.toLowerCase().includes(typed.toLowerCase())) continue;
    suggestions.push({
      label: path,
      kind: monaco.languages.CompletionItemKind.Field,
      insertText: nameInString(path),
      range: rangeOnLine(position, replaceStart, position.column),
      detail: path.includes('.') ? 'Nested field' : 'Field',
      sortText: path.includes('.') ? `1_${path}` : `0_${path}`,
      filterText: path
    });
  }
}

/** The `$$` variables: the server's own, and those the query defines around the cursor. */
export function pushVariables(
  { position, stringCtx }: Pick<QueryCursor, 'position' | 'stringCtx'>,
  userVars: ExtractedVariable[],
  suggestions: Suggestions
): void {
  if (stringCtx.inString) {
    const typed$$ = stringCtx.content;
    if (typed$$.startsWith('$$')) {
      const replaceStart$$ = stringCtx.stringStart + 2;
      const search$$ = typed$$.slice(2).toLowerCase();

      for (const sysVar of SYSTEM_VARIABLES) {
        if (search$$ !== '' && !sysVar.name.toLowerCase().includes(`$$${search$$}`)) continue;
        suggestions.push({
          label: sysVar.name,
          kind: monaco.languages.CompletionItemKind.Constant,
          insertText: sysVar.name,
          range: rangeOnLine(position, replaceStart$$, position.column),
          detail: sysVar.detail,
          documentation: sysVar.documentation
            ? ({
                value: `**${sysVar.name}**\n\n${sysVar.documentation}`
              } as monaco.IMarkdownString)
            : undefined,
          sortText: `0_sysvar_${sysVar.name}`,
          filterText: sysVar.name
        });
      }

      for (const uvar of userVars) {
        if (search$$ !== '' && !uvar.name.toLowerCase().includes(`$$${search$$}`)) continue;
        suggestions.push({
          label: uvar.name,
          kind: monaco.languages.CompletionItemKind.Variable,
          insertText: uvar.name,
          range: rangeOnLine(position, replaceStart$$, position.column),
          detail: uvar.detail,
          sortText: `0_uservar_${uvar.name}`,
          filterText: uvar.name
        });
      }
    }
  }
}

/** The closed set of strings an option or an operator's key takes. */
export function pushOptionValues(
  { fullText, position, stringCtx, resolved }: QueryCursor,
  suggestions: Suggestions
): void {
  if (stringCtx.inString && !stringCtx.content.startsWith('$')) {
    const propKey = detectPropertyKey(fullText, stringCtx.stringStartOffset);
    const typedVal = stringCtx.content;
    const valReplaceStart = stringCtx.stringStart + 2;
    const valRange = rangeOnLine(position, valReplaceStart, position.column);

    const addValSuggestions = (items: StringValueSuggestion[], label: string) => {
      for (const item of items) {
        if (typedVal !== '' && !item.value.toLowerCase().includes(typedVal.toLowerCase())) continue;
        suggestions.push({
          label: item.value,
          kind: monaco.languages.CompletionItemKind.EnumMember,
          insertText: item.value,
          range: valRange,
          detail: `${label}: ${item.detail}`,
          sortText: `0_val_${item.value}`,
          filterText: item.value
        });
      }
    };

    for (const { items, label } of stringValuesForKey(
      propKey,
      enclosingKeyChain(fullText),
      // A query predicate's keys are application field names, not option names.
      resolved.kind !== 'query-predicate'
    )) {
      addValSuggestions(items, label);
    }
  }
}

/** Enum values inside a string, directly or under `$in`, `$eq` and the like. */
export function pushEnumValues(
  { fullText, position, stringCtx }: QueryCursor,
  enumValues: Map<string, string[]>,
  /** The field above the operator the cursor is in, or null. */
  operatorValueField: string | null,
  suggestions: Suggestions
): void {
  const typed = stringCtx.content;
  const replaceStart = stringCtx.stringStart + 2;

  // The field is the key before the string, or the field above a `$eq` / `$in` key. One
  // function for both editors: see `enumFieldAt`.
  const fieldName = enumFieldAt(fullText, stringCtx.stringStartOffset, operatorValueField);
  if (fieldName) {
    const values = enumValues.get(fieldName);
    if (values) {
      for (const val of values) {
        if (typed !== '' && !val.toLowerCase().includes(typed.toLowerCase())) continue;
        suggestions.push({
          label: val,
          kind: monaco.languages.CompletionItemKind.EnumMember,
          insertText: val,
          range: rangeOnLine(position, replaceStart, position.column),
          detail: `Enum value for ${fieldName}`,
          documentation: {
            value: `Known value for \`${fieldName}\`\n\n${values.length} values: ${values
              .slice(0, 15)
              .map((v) => `\`${v}\``)
              .join(', ')}${values.length > 15 ? ', ...' : ''}`
          } as monaco.IMarkdownString,
          sortText: `0_enum_${val}`,
          filterText: val
        });
      }
    }
  }
}
