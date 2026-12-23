import {
  insideQuote,
  registerRedisCompletion
} from '@renderer/editor/redis/redisCompletionProvider';
import { REDIS_LANGUAGE_ID, registerRedisLanguage } from '@renderer/editor/redis/redisLanguage';
import { consoleSuggestions } from '@renderer/features/redis/console/redisConsole.completion';
import { describe, expect, it, vi } from 'vitest';

/**
 * The Redis console editor's language and completion provider: one language registration per
 * Monaco, a provider that answers its own model only, the command names at a line's start and
 * after a container, and nothing inside a quote.
 */

function fakeMonaco() {
  const languages: { id: string }[] = [];
  const providers: Array<{ language: string; provider: any; disposed: boolean }> = [];
  const tokenProviders: string[] = [];
  const monaco = {
    languages: {
      getLanguages: () => languages,
      register: (language: { id: string }) => languages.push(language),
      setMonarchTokensProvider: (id: string) => tokenProviders.push(id),
      registerCompletionItemProvider: (language: string, provider: unknown) => {
        const entry = { language, provider, disposed: false };
        providers.push(entry);
        return { dispose: () => (entry.disposed = true) };
      },
      CompletionItemKind: { Function: 1, Text: 18 }
    }
  };
  return { monaco: monaco as never, providers, tokenProviders, languages };
}

function fakeEditor(line: string) {
  const model = {
    getLineContent: () => line,
    getWordUntilPosition: (position: { column: number }) => {
      const before = line.slice(0, position.column - 1);
      const word = /[A-Za-z0-9_|.-]*$/.exec(before)?.[0] ?? '';
      return { word, startColumn: position.column - word.length, endColumn: position.column };
    }
  };
  return { editor: { getModel: () => model } as never, model };
}

const ask = (provider: any, model: unknown, line: string) =>
  provider.provideCompletionItems(model, { lineNumber: 1, column: line.length + 1 }).suggestions;

describe('the Redis language', () => {
  it('registers once a Monaco, with its tokenizer', () => {
    const { monaco, tokenProviders, languages } = fakeMonaco();
    registerRedisLanguage(monaco);
    registerRedisLanguage(monaco);
    expect(languages).toEqual([{ id: REDIS_LANGUAGE_ID }]);
    expect(tokenProviders).toEqual([REDIS_LANGUAGE_ID]);
  });
});

describe('insideQuote', () => {
  it('reads double and single quotes and a backslash escape', () => {
    expect(insideQuote('GET "a')).toBe(true);
    expect(insideQuote('GET "a" ')).toBe(false);
    expect(insideQuote('GET "a\\"b')).toBe(true);
    expect(insideQuote("GET 'x")).toBe(true);
    expect(insideQuote("GET 'x' HG")).toBe(false);
    expect(insideQuote('HGET')).toBe(false);
  });
});

describe('the completion provider', () => {
  it('lists command names at the start of a line, with the class and a range over the word', () => {
    const { monaco, providers } = fakeMonaco();
    const { editor, model } = fakeEditor('HGET');
    registerRedisCompletion(monaco, editor, consoleSuggestions);
    const [entry] = providers;
    expect(entry?.language).toBe(REDIS_LANGUAGE_ID);
    expect(entry?.provider.triggerCharacters).toEqual([' ']);
    const items = ask(entry?.provider, model, 'HGET');
    const all = items.find((item: { label: string }) => item.label === 'HGETALL');
    expect(all).toMatchObject({
      kind: 1,
      detail: 'read',
      insertText: 'HGETALL',
      range: { startColumn: 1, endColumn: 5 }
    });
  });

  it('replaces the whole typed word, a dash in it too', () => {
    const { monaco, providers } = fakeMonaco();
    // Monaco's own word stops at a dash; the provider reads back to the last space.
    const line = 'MEMORY MALLOC-';
    const model = {
      getLineContent: () => line,
      getWordUntilPosition: () => ({
        word: '',
        startColumn: line.length + 1,
        endColumn: line.length + 1
      })
    };
    registerRedisCompletion(monaco, { getModel: () => model } as never, consoleSuggestions);
    const items = ask(providers[0]?.provider, model, line);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.range).toMatchObject({ startColumn: 8, endColumn: 15 });
  });

  it("gives a refused name its reason, a container's subcommands after a space, and nothing in a quote", () => {
    const { monaco, providers } = fakeMonaco();
    const keysLine = fakeEditor('KEY');
    registerRedisCompletion(monaco, keysLine.editor, consoleSuggestions);
    const keys = ask(providers[0]?.provider, keysLine.model, 'KEY').find(
      (item: { label: string }) => item.label === 'KEYS'
    );
    expect([keys?.kind, keys?.detail, typeof keys?.documentation]).toEqual([
      18,
      'not run',
      'string'
    ]);
    const config = fakeEditor('CONFIG ');
    registerRedisCompletion(monaco, config.editor, consoleSuggestions);
    expect(
      ask(providers[1]?.provider, config.model, 'CONFIG ').map(
        (item: { label: string }) => item.label
      )
    ).toContain('GET');
    const quoted = fakeEditor('GET "HG');
    registerRedisCompletion(monaco, quoted.editor, consoleSuggestions);
    expect(ask(providers[2]?.provider, quoted.model, 'GET "HG')).toEqual([]);
  });

  it('asks for no list inside a quote', () => {
    const { monaco, providers } = fakeMonaco();
    const quoted = fakeEditor('SET "a b');
    const suggestions = vi.fn(() => [{ label: 'X', detail: 'read' }]);
    registerRedisCompletion(monaco, quoted.editor, suggestions);
    expect(ask(providers[0]?.provider, quoted.model, 'SET "a b')).toEqual([]);
    expect(suggestions).not.toHaveBeenCalled();
  });

  it("answers another editor's model with nothing, and goes with its dispose", () => {
    const { monaco, providers } = fakeMonaco();
    const { editor } = fakeEditor('HGET');
    const suggestions = vi.fn(consoleSuggestions);
    const handle = registerRedisCompletion(monaco, editor, suggestions);
    const other = fakeEditor('HGET').model;
    expect(ask(providers[0]?.provider, other, 'HGET')).toEqual([]);
    expect(suggestions).not.toHaveBeenCalled();
    handle.dispose();
    expect(providers[0]?.disposed).toBe(true);
  });
});
