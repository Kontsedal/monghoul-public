import { monaco } from '@renderer/editor/monacoSetup';
import { SHELL_CONSTRUCTORS } from '../mongoSnippets';

/**
 * Completions for a bare IDENTIFIER — the ones that fire on a word rather than on `$`, a quote or
 * a brace: `ISODate`, `new Date`, and the shell value constructors.
 *
 * Split out of the query provider because it is the one phase that has nothing to do with
 * MongoDB's operator grammar: it reads a word and offers a value expression. Everything around it
 * branches on the query's structure; this does not.
 */

export interface IdentifierCompletionParams {
  model: {
    getWordUntilPosition(position: { lineNumber: number; column: number }): {
      word: string;
      startColumn: number;
      endColumn: number;
    };
  };
  position: { lineNumber: number; column: number };
  stringCtx: { inString: boolean };
  suggestions: monaco.languages.CompletionItem[];
  rangeOnLine: (pos: { lineNumber: number }, startCol: number, endCol: number) => monaco.IRange;
}

export function pushIdentifierSuggestions({
  model,
  position,
  stringCtx,
  suggestions,
  rangeOnLine
}: IdentifierCompletionParams): void {
  if (stringCtx.inString) return;

  const word = model.getWordUntilPosition(position);
  const typedWord = word.word.toLowerCase();
  const wordRange = rangeOnLine(position, word.startColumn, position.column);

  // ── ISODate / new Date, pre-filled with the current timestamp ──────────────
  // Only once the user has started the word, so the list is not led by a date on every keystroke.
  if (
    typedWord.length >= 1 &&
    ('isodate'.startsWith(typedWord) || 'date'.startsWith(typedWord) || 'new'.startsWith(typedWord))
  ) {
    const now = new Date().toISOString();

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

  // ── Shell value constructors — ObjectId, NumberDecimal, UUID, … ────────────
  // Two characters before they appear: one letter matches too much to be useful.
  if (typedWord.length >= 2) {
    for (const ctor of SHELL_CONSTRUCTORS) {
      if (!ctor.filterText.toLowerCase().startsWith(typedWord)) continue;
      suggestions.push({
        label: ctor.label,
        kind: monaco.languages.CompletionItemKind.Constructor,
        insertText: ctor.insertText,
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        range: wordRange,
        detail: ctor.detail,
        documentation: ctor.documentation
          ? ({
              value: `**${ctor.label}**\n\n${ctor.documentation}`
            } as monaco.IMarkdownString)
          : undefined,
        sortText: `0z_${ctor.label}`,
        filterText: ctor.filterText
      });
    }
  }
}
