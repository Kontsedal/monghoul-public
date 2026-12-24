import { monaco } from '@renderer/editor/monacoSetup';
import { noteAutocompleteAccepted } from '@renderer/utils/telemetryRollup';

/**
 * Counting the completions people accept, the only measure of whether the autocomplete pays for
 * itself. Monaco's one acceptance signal is a `command` on the `CompletionItem`, run after
 * insertion.
 *
 * A list can hold a thousand items rebuilt per keystroke, so attaching costs a property write: one
 * frozen command object per kind, shared by every item, with the kind taken from Monaco's own
 * `CompletionItemKind`, so a new completion is counted with no change at its site. The rollup in
 * `utils/telemetryRollup.ts` keeps it from being one event per keystroke.
 */

const COMMAND_ID = 'monghoul.noteCompletionAccepted';

let registered = false;

/**
 * Monaco's kinds, folded into the seven this app reports.
 *
 * `Field` and `Property` are both a document field to a user, and `Function`, `Method` and
 * `Constructor` are all a call. The distinctions Monaco draws are about the language service;
 * the ones here are about what somebody was trying to write.
 */
function kindOf(kind: monaco.languages.CompletionItemKind | undefined): string {
  const K = monaco.languages.CompletionItemKind;
  switch (kind) {
    case K.Field:
    case K.Property:
      return 'field';
    case K.Function:
    case K.Method:
    case K.Constructor:
      return 'method';
    case K.Operator:
    case K.Keyword:
      return 'operator';
    case K.Module:
    case K.Class:
      return 'collection';
    case K.EnumMember:
    case K.Value:
    case K.Constant:
      return 'stage';
    case K.Snippet:
      return 'snippet';
    default:
      return 'other';
  }
}

/** One shared command per kind. Built lazily, then reused for the life of the process. */
const commands = new Map<string, monaco.languages.Command>();

function commandFor(kind: string): monaco.languages.Command {
  const existing = commands.get(kind);
  if (existing) return existing;
  const command: monaco.languages.Command = {
    id: COMMAND_ID,
    title: '',
    arguments: [kind]
  };
  Object.freeze(command);
  commands.set(kind, command);
  return command;
}

/**
 * Attach the acceptance command to every suggestion that does not already have one.
 *
 * An item with its OWN command keeps it. A few completions carry one to re-trigger the suggest
 * widget, and replacing it would break the behaviour to measure it — which is the wrong trade in
 * both directions.
 */
export function attachCompletionTelemetry<
  T extends { suggestions: monaco.languages.CompletionItem[] }
>(result: T): T {
  if (!registered) {
    monaco.editor.registerCommand(COMMAND_ID, (_accessor, kind: string) => {
      noteAutocompleteAccepted(kind);
    });
    registered = true;
  }

  for (const item of result.suggestions) {
    if (!item.command) item.command = commandFor(kindOf(item.kind));
  }
  return result;
}
