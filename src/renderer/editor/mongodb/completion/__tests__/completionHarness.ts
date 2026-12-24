import { vi } from 'vitest';

/**
 * Drives the REAL completion providers against a stub Monaco model.
 *
 * A complete operator list is a different claim from an operator being OFFERED: the providers
 * route by context, so a family can be complete and still unreachable. These tests ask the
 * question the user asks: put the cursor here, what comes back?
 *
 * Monaco itself is stubbed rather than imported. The providers touch six model methods and two
 * enums, and loading the real `monaco-editor` into happy-dom for that costs seconds per file.
 */

/** Every `monaco.languages` member the two providers read at runtime. */
export const monacoStub = {
  languages: {
    CompletionItemKind: {
      Snippet: 27,
      Function: 1,
      Method: 0,
      Operator: 11,
      Variable: 4,
      Field: 3,
      Property: 9,
      Constant: 14,
      Constructor: 2,
      EnumMember: 16,
      Keyword: 17,
      Module: 8,
      Value: 12
    },
    CompletionItemInsertTextRule: { InsertAsSnippet: 4, KeepWhitespace: 1 },
    CompletionTriggerKind: { Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 },
    registerCompletionItemProvider: vi.fn(() => ({ dispose: vi.fn() }))
  }
};

export interface StubModel {
  getLineContent(lineNumber: number): string;
  getOffsetAt(position: { lineNumber: number; column: number }): number;
  getValue(): string;
  getValueInRange(range: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  }): string;
  getWordUntilPosition(position: { lineNumber: number; column: number }): {
    word: string;
    startColumn: number;
    endColumn: number;
  };
  uri: { toString(): string };
}

export interface Cursor {
  model: StubModel;
  position: { lineNumber: number; column: number };
}

/**
 * Builds a model and a position from code carrying a single `|` marker. The marker is removed
 * before the model sees it, so what the provider reads is exactly what the user would have typed,
 * including a trailing `{` or `$` with nothing after it.
 */
export function at(codeWithCursor: string, uri = 'inmemory://test/1'): Cursor {
  const offset = codeWithCursor.indexOf('|');
  if (offset === -1) throw new Error('completion probe is missing its | cursor marker');
  const code = codeWithCursor.slice(0, offset) + codeWithCursor.slice(offset + 1);

  const lines = code.split('\n');
  const before = code.slice(0, offset).split('\n');
  const lineNumber = before.length;
  const column = (before[before.length - 1]?.length ?? 0) + 1;

  const offsetAt = (pos: { lineNumber: number; column: number }): number => {
    let n = 0;
    for (let i = 0; i < pos.lineNumber - 1; i++) n += (lines[i]?.length ?? 0) + 1;
    return n + pos.column - 1;
  };

  const model: StubModel = {
    getLineContent: (n) => lines[n - 1] ?? '',
    getOffsetAt: offsetAt,
    getValue: () => code,
    getValueInRange: (range) =>
      code.slice(
        offsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }),
        offsetAt({ lineNumber: range.endLineNumber, column: range.endColumn })
      ),
    getWordUntilPosition: (pos) => {
      const line = lines[pos.lineNumber - 1] ?? '';
      const upto = line.slice(0, pos.column - 1);
      const word = /[A-Za-z_$][\w$]*$/.exec(upto)?.[0] ?? '';
      return {
        word,
        startColumn: pos.column - word.length,
        endColumn: pos.column
      };
    },
    uri: { toString: () => uri }
  };

  return { model, position: { lineNumber, column } };
}

/** Empty datasets: these tests are about operators, not about schema-derived suggestions. */
export const emptyDatasets = {
  dbSchemas: [],
  allCollectionNames: [],
  allFieldPaths: [],
  fieldPathsByCollection: new Map(),
  typedFieldsByCollection: new Map(),
  enumsByCollection: new Map(),
  allEnumValues: new Map()
};

/** The `filterText` of every suggestion, which is what Monaco matches the user's typing against. */
export const filterTexts = (suggestions: { filterText?: string; label: unknown }[]): Set<string> =>
  new Set(
    suggestions.map(
      (s) => s.filterText ?? (typeof s.label === 'string' ? s.label : String(s.label))
    )
  );

/** Reports what is MISSING, so a failure names the operators rather than a count. */
export const missingFrom = (expected: string[], offered: Set<string>): string[] =>
  expected.filter((name) => !offered.has(name));
