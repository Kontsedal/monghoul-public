/**
 * The Monaco completion provider of one SQL editor. It
 * answers only for its own model, from the tab's source in `sqlEditorState.ts`, and the editor
 * disposes it when it goes. `toMonacoItems` is the pure mapping of the list to Monaco's items.
 */
import { lexSql } from '@shared/providers/sql/sqlTokens';
import type * as Monaco from 'monaco-editor';
import {
  completionSpan,
  MORE_NAMES_LABEL,
  quotedEntry,
  type SqlCompletionEntry,
  type SqlCompletionKind
} from './sqlCompletion';
import { sqlCompletion } from './sqlEditorState';
import { suggest } from './sqlSuggest';
import { valueColumn, valueContextAt, valueText } from './sqlValueContext';

/** Monaco's item kind for each entry kind, and its snippet rule. */
export type SqlItemKinds = Record<SqlCompletionKind, number> & { text: number; snippet: number };

/** The kinds Monaco draws beside each entry. */
const sqlItemKinds = (monaco: typeof Monaco): SqlItemKinds => ({
  column: monaco.languages.CompletionItemKind.Field,
  alias: monaco.languages.CompletionItemKind.Variable,
  cte: monaco.languages.CompletionItemKind.Struct,
  relation: monaco.languages.CompletionItemKind.Class,
  schema: monaco.languages.CompletionItemKind.Module,
  keyword: monaco.languages.CompletionItemKind.Keyword,
  function: monaco.languages.CompletionItemKind.Function,
  value: monaco.languages.CompletionItemKind.Value,
  join: monaco.languages.CompletionItemKind.Snippet,
  text: monaco.languages.CompletionItemKind.Text,
  snippet: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
});

/** The kinds a quoted span leaves out. */
const QUOTED_OUT = new Set<SqlCompletionKind>(['keyword', 'function', 'join', 'value']);

/** A range of one line, in Monaco's columns. */
interface LineRange {
  startLineNumber: number;
  endLineNumber: number;
  startColumn: number;
  endColumn: number;
}

/**
 * The Monaco items of a list. A quoted span leaves the keywords out and quotes each name, and
 * Monaco then filters by the quote and the name: `"name` for PostgreSQL, `` `name `` for
 * ClickHouse. A list that leaves names out says so last; taking that item keeps the typed
 * text.
 */
export function toMonacoItems(
  list: { entries: readonly SqlCompletionEntry[]; incomplete: boolean },
  options: {
    range: LineRange;
    /** The span starts at a typed quote. */
    quoted: boolean;
    quote: '"' | '`';
    /** The text of the span, for the "more names" item. */
    typed: string;
    kinds: SqlItemKinds;
  }
) {
  const { range, quoted, quote, typed, kinds } = options;
  // A quoted span is a name: no keyword, function or join snippet goes in it.
  const entries = quoted
    ? list.entries
        .filter((entry) => !QUOTED_OUT.has(entry.kind))
        .map((entry) => quotedEntry(entry, quote))
    : list.entries;
  const suggestions: Monaco.languages.CompletionItem[] = entries.map((entry, index) => ({
    // A column shows its type beside its name and its relation at the right.
    label: entry.description
      ? {
          label: entry.label,
          ...(entry.detail ? { detail: ` ${entry.detail}` } : {}),
          description: entry.description
        }
      : entry.label,
    kind: kinds[entry.kind],
    insertText: entry.insertText,
    ...(entry.snippet ? { insertTextRules: kinds.snippet } : {}),
    ...(entry.doc ? { documentation: entry.doc } : {}),
    range,
    // The list's own order, for entries Monaco scores the same.
    sortText: String(index).padStart(3, '0'),
    ...(quoted
      ? { filterText: `${quote}${entry.filterText ?? entry.label}` }
      : entry.filterText
        ? { filterText: entry.filterText }
        : {}),
    ...(entry.detail ? { detail: entry.detail } : {})
  }));
  if (list.incomplete) {
    suggestions.push({
      label: MORE_NAMES_LABEL,
      kind: kinds.text,
      insertText: typed,
      range,
      sortText: '999',
      filterText: typed,
      detail: 'Load more in the sidebar, or type more of the name'
    });
  }
  return { incomplete: list.incomplete, suggestions };
}

/** Register the provider of `editor`'s model, for the tab `tabId`. */
export function registerSqlCompletion(
  monaco: typeof Monaco,
  editor: Monaco.editor.IStandaloneCodeEditor,
  tabId: string
): Monaco.IDisposable {
  const kinds = sqlItemKinds(monaco);
  return monaco.languages.registerCompletionItemProvider('sql', {
    // `alias.` lists that relation's columns; `'` an enum's values.
    triggerCharacters: ['.', "'"],
    provideCompletionItems(model, position, context) {
      // A provider is per language: it answers for this editor's model only.
      if (model !== editor.getModel()) return { suggestions: [] };
      const word = model.getWordUntilPosition(position);
      const line = model.getLineContent(position.lineNumber);
      const source = sqlCompletion(tabId);
      const dialect = source.quote === '`' ? 'clickhouse' : 'postgresql';
      const text = model.getValue();
      const caret = model.getOffsetAt(position);
      // One lexing of the text a keystroke serves every reader below.
      const tokens = lexSql(text, dialect);
      // Inside a string compared with an enum column: its values, and nothing else.
      const value = valueContextAt(text, caret, dialect, tokens);
      if (value) {
        const column = valueColumn(text, caret, value, source, dialect, { tokens });
        const start = model.getPositionAt(value.innerStart);
        const end = model.getPositionAt(value.innerEnd);
        const valueRange = {
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column
        };
        const labels = column === 'loading' || column === null ? [] : (column.values ?? []);
        return {
          incomplete: column === 'loading',
          suggestions: labels.map((label, index) => ({
            label,
            kind: monaco.languages.CompletionItemKind.EnumMember,
            detail: 'enum',
            insertText: valueText(label, value, dialect),
            filterText: label,
            range: valueRange,
            // The enum's own order.
            sortText: String(index).padStart(3, '0')
          }))
        };
      }
      // A quote that opens no value string (a closing quote) lists nothing.
      if (context?.triggerCharacter === "'") return { suggestions: [] };
      // ClickHouse quotes a name with a backtick, PostgreSQL with `"`.
      const quote = source.quote ?? '"';
      const span = completionSpan(line, word, quote);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: span.startColumn,
        endColumn: span.endColumn
      };
      // The scope of the caret picks the entries.
      const list = suggest({
        text,
        offset: caret,
        wordStart: model.getOffsetAt({ lineNumber: position.lineNumber, column: span.startColumn }),
        word: word.word,
        source,
        tokens
      });
      return toMonacoItems(list, {
        range,
        quoted: span.quoted,
        quote,
        typed: line.slice(span.startColumn - 1, span.endColumn - 1),
        kinds
      });
    }
  });
}
