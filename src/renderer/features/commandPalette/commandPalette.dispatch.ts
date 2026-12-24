/** What a row of the palette does: run its command, or go to what it names. */

import type { CommandId } from '@renderer/keybindings/types';
import type { AppDeps } from '@renderer/platform/deps';
import { isLogCommand } from '@renderer/platform/logCommands';
import { notePaletteAction } from '@renderer/utils/telemetryRollup';
import { currentTabId } from '@renderer/workspace/currentTab';
import { runPaletteCommand } from './commandPalette.helpers';
import { makeNavigateEnv, navigateTo } from './commandPalette.navigate';
import { runLogCommand } from './commandPalette.operationLogCommands';
import type { PaletteActionId, PaletteCandidate } from './commandPalette.types';

type NavigateReads = Parameters<typeof makeNavigateEnv>[1];

export interface PaletteDispatchCollaborators
  extends Pick<NavigateReads, 'detachedTabId' | 'shell' | 'snippets'> {
  profiles: () => Parameters<typeof runLogCommand>[3];
  close: () => void;
}

export function createPaletteDispatch(deps: AppDeps, collaborators: PaletteDispatchCollaborators) {
  const { detachedTabId, shell, snippets, profiles, close } = collaborators;

  /** Commands run here through `runCommand`; they never reach App. */
  return function dispatch(result: PaletteCandidate, action: PaletteActionId): void {
    if (result.kind === 'command') {
      const { commandId } = result;
      close();
      // A log command opens the Logs window with the scope its row bound.
      if (isLogCommand(commandId)) {
        runLogCommand(deps, result, commandId, profiles());
        return;
      }
      runPaletteCommand(commandId, {
        runCommand: (id) => deps.keybindings.runCommand(id as CommandId),
        onUnavailable: () => deps.toast.info('That command is not available right now.'),
        // The command id, never what the user typed to find it. A search string is the user's
        // own vocabulary and can hold a collection name.
        onRan: notePaletteAction,
        targetHolds: () =>
          result.targetTabId === undefined ||
          currentTabId(shell(), detachedTabId) === result.targetTabId,
        onTargetChanged: () => deps.toast.info('The active tab changed. Open the palette again.')
      });
      return;
    }
    void navigateTo(
      makeNavigateEnv(deps, {
        detachedTabId,
        shell,
        snippets
      }),
      result,
      action
    );
    close();
  };
}
