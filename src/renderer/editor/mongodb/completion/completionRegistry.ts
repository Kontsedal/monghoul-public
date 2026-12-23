import { monaco } from '@renderer/editor/monacoSetup';
import { attachCompletionTelemetry } from './completionTelemetry';

/**
 * One Monaco completion provider for every `QueryEditor` on screen, routed by model URI.
 *
 * Monaco registers providers per LANGUAGE, not per editor, so N editors registering their own
 * would each answer for all of them. Registering once and looking the editor up by the model the
 * request came from is what keeps a suggestion scoped to the tab that asked.
 */
// ── Singleton completion provider for all QueryEditor instances ────────────
// Instead of registering one provider per editor (10 tabs = 10 providers, 9 bail out),
// register a SINGLE global provider and dispatch to the correct editor by model URI.

export type ProviderFn = (
  model: import('monaco-editor').editor.ITextModel,
  position: import('monaco-editor').Position
) => { suggestions: monaco.languages.CompletionItem[]; incomplete?: boolean };

export const queryEditorProviders = new Map<string, ProviderFn>();
let queryGlobalProviderDisposable: monaco.IDisposable | null = null;

// The button mirrors the `editor.format` command, so the hint is BUILT from that command's
// default chord rather than typed out: `formatChord` folds `mod` to Ctrl off macOS, where the
// hardcoded `⌘S` named a key Windows and Linux users do not have. Read once — a rebind in the
// hotkeys modal is not reflected here, because this file also renders in Storybook, outside
// any `KeybindingProvider`.

// Check whether the character before the current word is a boundary (space, bracket, etc.)
// so we suppress suggestions in the middle of continuous typing. `{` is deliberately
// excluded so completions don't fire until the user adds whitespace after it.
const BOUNDARY_CHARS = new Set([' ', '\t', '(', '[', ',', ':', ';', '\n', '\r']);

function hasBoundaryBeforeWord(
  model: import('monaco-editor').editor.ITextModel,
  position: import('monaco-editor').Position
): boolean {
  const word = model.getWordUntilPosition(position);
  const charCol = word.startColumn - 1; // column before the word start
  if (charCol <= 0) return true; // start of line
  const charBefore = model.getValueInRange({
    startLineNumber: position.lineNumber,
    startColumn: charCol,
    endLineNumber: position.lineNumber,
    endColumn: charCol + 1
  });
  return BOUNDARY_CHARS.has(charBefore);
}

export function ensureQueryGlobalProvider() {
  if (queryGlobalProviderDisposable) return;
  queryGlobalProviderDisposable = monaco.languages.registerCompletionItemProvider('typescript', {
    triggerCharacters: ['"', "'", '(', '$', ':', '.'],
    provideCompletionItems: (model, position, context) => {
      // Suppress suggestions when typing continuously without a boundary before the word.
      // Always allow trigger-character and explicit (Ctrl+Space) invocations.
      if (
        context.triggerKind !== monaco.languages.CompletionTriggerKind.TriggerCharacter &&
        !hasBoundaryBeforeWord(model, position)
      ) {
        return { suggestions: [] };
      }
      const fn = queryEditorProviders.get(model.uri.toString());
      // One place, so no item builder has to know telemetry exists. See the module header for
      // why this is cheap on a list that rebuilds per keystroke.
      return attachCompletionTelemetry(fn ? fn(model, position) : { suggestions: [] });
    }
  });
}

// Schema-driven type generation lives in ./schemaTypes.ts. The cache there is shared across all
// QueryEditor instances via module-level state.
