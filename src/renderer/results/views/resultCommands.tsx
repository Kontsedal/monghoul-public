/**
 * The five `result.*` commands for the palette.
 *
 * The table and the tree match these chords in their own key handlers, because the dispatcher
 * holds one handler per command and split view puts two views on screen: the focused view has to
 * be the one that acts. The palette runs a command by its ID, so it needs a handler too: the
 * table or tree of the window's current tab also registers the five. Its handler declines a key
 * press, which then reaches the focused view's own key handler, and runs the command when the
 * palette or a menu runs it (`runEvent.ts`).
 */
import { isRunEvent } from '@renderer/keybindings/runEvent';
import type { CommandId } from '@renderer/keybindings/types';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import { createContext, useContext, useEffect, useRef } from 'react';

export const RESULT_COMMAND_IDS = [
  'result.search',
  'result.copy',
  'result.selectAll',
  'result.editDocument',
  'result.togglePreview'
] as const satisfies readonly CommandId[];

export type ResultCommandId = (typeof RESULT_COMMAND_IDS)[number];

/** True inside the result viewer of the window's current tab. */
export const CurrentResultViewer = createContext(false);

/**
 * Register the five commands while this view is in the current tab's result viewer. `run`
 * answers whether the command did something; `false` makes the palette say it is not available.
 */
export function useResultCommands(run: (id: ResultCommandId) => boolean): void {
  const enabled = useContext(CurrentResultViewer);
  const { registerCommand } = useKeybindings();
  const ref = useRef(run);
  ref.current = run;
  useEffect(() => {
    if (!enabled) return;
    const unregister = RESULT_COMMAND_IDS.map((id) =>
      registerCommand(id, (e) => (isRunEvent(e) ? ref.current(id) : false))
    );
    return () => {
      for (const off of unregister) off();
    };
  }, [enabled, registerCommand]);
}
