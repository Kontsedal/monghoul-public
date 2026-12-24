/**
 * The `uiState:*` events of the sidecar's stream: a window saved a setting that every window
 * holds, so each reads it again. Split out of `serverPush.controller.ts` at the file-size cap, on
 * the seam its switch has: these cases only invalidate the UI state reads.
 *
 * @returns whether the event was one of them.
 */

import { providerStateQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { getKeybindingOverridesQuery } from '@renderer/data/queries/uiState';
import type { TrpcClient } from '@renderer/platform/deps';

export function applyUiStateEvent(type: string, payload: unknown, trpc: TrpcClient): boolean {
  switch (type) {
    case 'uiState:keybindingOverrides':
      // A window changed a shortcut: every window reads the map again.
      void bindFor(trpc, getKeybindingOverridesQuery).invalidate();
      return true;
    case 'uiState:providerState': {
      // A window saved a connection's Explain choice: every window reads the connection's state
      // again, so its menu and its next Explain take the choice.
      const { connectionId } = payload as { connectionId: string };
      void bindFor(trpc, providerStateQuery).invalidate(connectionId);
      return true;
    }
    default:
      return false;
  }
}
