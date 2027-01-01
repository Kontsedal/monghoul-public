/**
 * The Sidebar's "No Connections Yet" panel. `onAddConnection` is a pushed command, because
 * `useSession` reads props once. The preferences live in `appMenuDrawer.controller.ts`.
 */
import { defineController, signal } from '@kontsedal/olas-core';

export const noConnectionsController = defineController(() => {
  const onAddConnectionCommand = signal<(() => void) | null>(null);

  function onAddConnection(): void {
    onAddConnectionCommand.value?.();
  }

  return {
    onAddConnection,
    onAddConnectionCommand
  };
});
