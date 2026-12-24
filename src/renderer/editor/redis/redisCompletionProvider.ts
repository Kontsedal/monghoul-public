/**
 * The Monaco completion provider of one Redis console editor. It answers only for its own model,
 * and the editor disposes it when it goes. The
 * list comes from the console controller (`consoleSuggestions`): a line's first word and a
 * container's second. Inside a quote it answers nothing.
 */
import type { ConsoleSuggestion } from '@renderer/features/redis/console/redisConsole.completion';
import type * as Monaco from 'monaco-editor';
import { REDIS_LANGUAGE_ID } from './redisLanguage';

/** Whether the text before the caret ends inside a quote, as redis-cli reads quotes. */
export function insideQuote(linePrefix: string): boolean {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < linePrefix.length; i++) {
    const char = linePrefix[i];
    if (quote === null) {
      if (char === '"' || char === "'") quote = char;
    } else if (char === '\\') {
      i++;
    } else if (char === quote) {
      quote = null;
    }
  }
  return quote !== null;
}

export function registerRedisCompletion(
  monaco: typeof Monaco,
  editor: Monaco.editor.IStandaloneCodeEditor,
  suggestions: (linePrefix: string) => ConsoleSuggestion[]
): Monaco.IDisposable {
  return monaco.languages.registerCompletionItemProvider(REDIS_LANGUAGE_ID, {
    // A space after a container's word lists its subcommands.
    triggerCharacters: [' '],
    provideCompletionItems(model, position) {
      // A provider is per language: it answers for this editor's model only.
      if (model !== editor.getModel()) return { suggestions: [] };
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      if (insideQuote(linePrefix)) return { suggestions: [] };
      // The typed word runs back to the last space, so `MALLOC-` is replaced whole.
      const typed = /\S*$/.exec(linePrefix)?.[0] ?? '';
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: position.column - typed.length,
        endColumn: position.column
      };
      return {
        suggestions: suggestions(linePrefix).map((item, index) => ({
          label: item.label,
          kind:
            item.detail === 'not run'
              ? monaco.languages.CompletionItemKind.Text
              : monaco.languages.CompletionItemKind.Function,
          detail: item.detail,
          ...(item.documentation ? { documentation: item.documentation } : {}),
          insertText: item.label,
          range,
          sortText: String(index).padStart(4, '0')
        }))
      };
    }
  });
}
