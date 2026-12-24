import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The completion provider lexes the draft's text once a keystroke: the value context, the scope,
 * the operand and its column all read the same tokens. A body's own text (a CTE's outputs) is a
 * slice and lexes on its own.
 */

const lexed = vi.hoisted(() => ({ texts: [] as string[] }));

vi.mock('@shared/providers/sql/sqlTokens', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/providers/sql/sqlTokens')>();
  return {
    ...actual,
    lexSql: (text: string, dialect?: Parameters<typeof actual.lexSql>[1]) => {
      lexed.texts.push(text);
      return actual.lexSql(text, dialect);
    }
  };
});

import { KEYWORD_ENTRIES, type SqlCompletionSource } from '@renderer/editor/sql/sqlCompletion';
import { registerSqlCompletion } from '@renderer/editor/sql/sqlCompletionProvider';
import { clearSqlEditorStateForTests, setSqlCompletion } from '@renderer/editor/sql/sqlEditorState';

type Provider = {
  provideCompletionItems(
    model: unknown,
    position: { lineNumber: number; column: number },
    context?: { triggerCharacter?: string }
  ): { suggestions: Array<{ label: unknown }> };
};

/** The provider of one editor on the one-line `text`, asked at the `|`. */
function ask(text: string): { labels: unknown[]; lexings: number } {
  const offset = text.indexOf('|');
  const clean = text.slice(0, offset) + text.slice(offset + 1);
  let provider: Provider | undefined;
  const model = {
    getValue: () => clean,
    getLineContent: () => clean,
    getOffsetAt: (position: { column: number }) => position.column - 1,
    getPositionAt: (at: number) => ({ lineNumber: 1, column: at + 1 }),
    getWordUntilPosition: (position: { column: number }) => {
      const word = /[A-Za-z0-9_$]*$/.exec(clean.slice(0, position.column - 1))?.[0] ?? '';
      return { word, startColumn: position.column - word.length, endColumn: position.column };
    }
  };
  const monaco = {
    languages: {
      CompletionItemKind: new Proxy({}, { get: () => 1 }),
      CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      registerCompletionItemProvider: (_language: string, value: Provider) => {
        provider = value;
        return { dispose: () => {} };
      }
    }
  };
  const editor = { getModel: () => model };
  registerSqlCompletion(monaco as never, editor as never, 't1');
  lexed.texts.length = 0;
  const list = (provider as Provider).provideCompletionItems(model, {
    lineNumber: 1,
    column: offset + 1
  });
  return {
    labels: list.suggestions.map((item) => item.label),
    lexings: lexed.texts.filter((lexedText) => lexedText === clean).length
  };
}

const source: SqlCompletionSource = {
  entries: [...KEYWORD_ENTRIES],
  incomplete: false,
  columnsOf: (ref) =>
    ref.name === 'orders'
      ? [
          { name: 'id', type: 'integer' },
          { name: 'status', type: 'order_status', values: ['pending', 'delivered'] },
          { name: 'active', type: 'boolean' }
        ]
      : [],
  load: () => {}
};

beforeEach(() => {
  clearSqlEditorStateForTests();
  setSqlCompletion('t1', source);
});

describe('the completion lexes the text once a keystroke', () => {
  it('after a comparison, in a string and in a select list', () => {
    const operand = ask('SELECT * FROM orders WHERE active = |');
    expect(operand.lexings).toBe(1);
    expect(operand.labels).toContain('true');
    const inString = ask("SELECT * FROM orders WHERE status = 'p|'");
    expect(inString.lexings).toBe(1);
    expect(inString.labels).toEqual(['pending', 'delivered']);
    expect(ask('SELECT | FROM orders').lexings).toBe(1);
  });
});
