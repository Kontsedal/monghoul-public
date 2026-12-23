/**
 * The Sidebar's "No Connections Yet" panel and its one preference: the privacy choice belongs on
 * the first screen; the others live in `appMenuDrawer.controller.ts`. The value is `override ??
 * server ?? default` (`false` while loading), so no seeding effect is needed, and the write
 * invalidates nothing because the optimistic override is the panel's truth. `onAddConnection` is a
 * pushed command, because `useSession` reads props once.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { getTelemetryEnabledQuery } from '@renderer/data/queries/uiState';

export const noConnectionsController = defineController((ctx) => {
  const telemetrySub = createQuery(ctx, getTelemetryEnabledQuery, { key: () => [] });
  const localTelemetry = signal<boolean | null>(null);
  const telemetryEnabled = computed(() => localTelemetry.value ?? telemetrySub.data.value ?? false);

  /** Reads the *current* coalesced value rather than a captured seed. */
  function onToggleTelemetry(): void {
    const next = !telemetryEnabled.value;
    localTelemetry.set(next);
    void ctx.deps.trpc.uiState.setTelemetryEnabled.mutate({ enabled: next }).catch(() => {});
  }

  const onAddConnectionCommand = signal<(() => void) | null>(null);

  function onAddConnection(): void {
    onAddConnectionCommand.value?.();
  }

  return {
    telemetryEnabled,
    onToggleTelemetry,
    onAddConnection,
    onAddConnectionCommand
  };
});
