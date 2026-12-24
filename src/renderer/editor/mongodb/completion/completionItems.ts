import { monaco } from '@renderer/editor/monacoSetup';
import type { MongoSnippet } from '../mongoSnippets';

/**
 * Turning a `MongoSnippet` into something Monaco will render.
 *
 * Split out of `queryCompletions.ts` because it is the one part of that file with no opinion
 * about WHERE the cursor is: give it a snippet and two ranges and it produces an item. The
 * routing decisions — which family belongs at this position — are the rest of that file, and
 * keeping the two apart is what stops a change to one from having to be read as a change to the
 * other.
 */

/** A single-line Monaco range. */
export const rangeOnLine = (
  pos: { lineNumber: number },
  startColumn: number,
  endColumn: number
): monaco.IRange => ({
  startLineNumber: pos.lineNumber,
  endLineNumber: pos.lineNumber,
  startColumn,
  endColumn
});

const kindOf = (snippet: MongoSnippet): monaco.languages.CompletionItemKind => {
  if (snippet.kind === 'stage') return monaco.languages.CompletionItemKind.Snippet;
  if (snippet.kind === 'accumulator') return monaco.languages.CompletionItemKind.Function;
  if (snippet.kind === 'expression') return monaco.languages.CompletionItemKind.Method;
  return monaco.languages.CompletionItemKind.Operator;
};

/**
 * Converts a MongoSnippet into a Monaco CompletionItem.
 *
 * Brace handling (only applies when the snippet text starts with `{`):
 *  1. `snippetRange.includesBraces` — `{` and `}` on the **same line** as `$`.
 *     Expand the replacement range to cover them; insert the full snippet.
 *  2. `insideBrace` — the `{` is on a **previous line** (detected from context).
 *     Strip both outer `{ }` so the user's existing braces are reused.
 *  3. Neither — no enclosing brace. Insert the full snippet as-is.
 */
export const makeSnippetItem = (
  snippet: MongoSnippet,
  position: { lineNumber: number; column: number },
  baseRange: { startColumn: number; endColumn: number },
  snippetRange: { startColumn: number; endColumn: number; includesBraces: boolean },
  preselect: boolean,
  insideBrace: boolean
): monaco.languages.CompletionItem => {
  let insertText = snippet.insertText;
  let range = baseRange;

  if (snippetRange.includesBraces) {
    range = snippetRange;
  } else if (insideBrace && /^\s*\{/.test(insertText)) {
    insertText = insertText.replace(/^\s*\{\s*/, '').replace(/\s*\}\s*$/, '');
  }

  return {
    label: snippet.label,
    kind: kindOf(snippet),
    insertText,
    detail: snippet.detail,
    documentation:
      snippet.documentation && snippet.label !== snippet.documentation
        ? ({
            value: `**${snippet.label}**\n\n${snippet.documentation}`
          } as monaco.IMarkdownString)
        : undefined,
    sortText: snippet.sortText,
    filterText: snippet.operator,
    insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
    preselect,
    range: rangeOnLine(position, range.startColumn, range.endColumn)
  };
};
