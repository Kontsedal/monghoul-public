/**
 * Attaching the acceptance command to a completion list.
 *
 * Two properties matter and neither is obvious from reading the function.
 *
 * A completion list can hold a thousand items and is rebuilt on keystrokes, so the command
 * objects have to be SHARED rather than allocated per item. The identity assertion below is what
 * pins that; it fails the moment somebody writes `{ id, title, arguments: [kind] }` inline.
 *
 * And an item carrying its own command keeps it. A few completions use one to re-trigger the
 * suggest widget, and overwriting that would break the behaviour in order to measure it.
 */
import type * as Monaco from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/utils/telemetryRollup', () => ({
  noteAutocompleteAccepted: () => {}
}));

// The VALUES come from a dynamic import so the mock above is installed first; the TYPES come
// from the static `import type`, which erases.
const monaco = await import('monaco-editor');
const { attachCompletionTelemetry } = await import(
  '@renderer/editor/mongodb/completion/completionTelemetry'
);

const K = monaco.languages.CompletionItemKind;

type Suggestion = Monaco.languages.CompletionItem;
type Kind = Monaco.languages.CompletionItemKind;

/**
 * A suggestion with only the fields this function reads. `range` and `insertText` are required by
 * `CompletionItem` and irrelevant here, so the cast is to the interface rather than through
 * `never`, which would hide real type errors.
 */
function item(kind: Kind, command?: Monaco.languages.Command): Suggestion {
  return {
    label: 'x',
    kind,
    insertText: 'x',
    range: undefined as unknown as Suggestion['range'],
    ...(command ? { command } : {})
  };
}

function kindsFor(kinds: Kind[]): string[] {
  const result = attachCompletionTelemetry({ suggestions: kinds.map((k) => item(k)) });
  return result.suggestions.map((s) => String(s.command?.arguments?.[0]));
}

describe('the kind a completion reports', () => {
  /**
   * Monaco's distinctions are about the language service. These are about what somebody was
   * trying to write, so `Field` and `Property` are both a document field, and `Function`,
   * `Method` and `Constructor` are all a call.
   */
  it('folds a field and a property together', () => {
    expect(kindsFor([K.Field, K.Property])).toEqual(['field', 'field']);
  });

  it('folds the three call kinds together', () => {
    expect(kindsFor([K.Function, K.Method, K.Constructor])).toEqual(['method', 'method', 'method']);
  });

  it('reports an operator and a snippet as themselves', () => {
    expect(kindsFor([K.Operator, K.Snippet])).toEqual(['operator', 'snippet']);
  });

  /** A kind nobody mapped must still be counted, under a name that says so. */
  it('reports an unmapped kind as other', () => {
    expect(kindsFor([K.Color])).toEqual(['other']);
  });
});

describe('the cost on the hot path', () => {
  /**
   * THE case this file exists for. One shared, frozen command per kind, so attaching is a
   * property write rather than an allocation. Inline object literals would pass every other
   * assertion here and fail this one.
   */
  it('shares one command object across every item of a kind', () => {
    const result = attachCompletionTelemetry({
      suggestions: [item(K.Field), item(K.Field), item(K.Field)]
    });

    const [a, b, c] = result.suggestions;
    expect(a?.command).toBe(b?.command);
    expect(b?.command).toBe(c?.command);
  });

  it('gives different kinds different commands', () => {
    const result = attachCompletionTelemetry({
      suggestions: [item(K.Field), item(K.Snippet)]
    });

    expect(result.suggestions[0]?.command).not.toBe(result.suggestions[1]?.command);
  });
});

describe('an item that already has a command', () => {
  it('keeps its own', () => {
    const own: Monaco.languages.Command = {
      id: 'editor.action.triggerSuggest',
      title: 're-trigger'
    };
    const result = attachCompletionTelemetry({ suggestions: [item(K.Field, own)] });

    expect(result.suggestions[0]?.command).toBe(own);
  });
});
