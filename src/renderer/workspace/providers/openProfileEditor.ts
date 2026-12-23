/**
 * Open a saved profile's connection editor from outside the sidebar (the Logs modal's "Open
 * connection settings"). It reads the safe view (`providerProfiles.get`: config and which secrets
 * exist, never a secret); a failed read or an uneditable provider says so and opens nothing, the
 * same check as the sidebar's `editConnection`. The editor opens over the caller's modal, which the
 * stack disposes and restores to its kept place afterwards (`coveredModalMemory.ts`).
 */
import type { AppDeps } from '@renderer/platform/deps';

/**
 * Whether the editor opened. A controller passes `modalsWhileLive(ctx)` as `modals`, so a window
 * that closed during the read opens nothing.
 */
export async function openProfileEditor(
  deps: Pick<AppDeps, 'trpc' | 'toast'> & { modals: Pick<AppDeps['modals'], 'openRegistry'> },
  connectionId: string
): Promise<boolean> {
  try {
    const profile = await deps.trpc.providerProfiles.get.query({ connectionId });
    // The engines whose connection form this build has.
    if (
      profile.availability !== 'available' ||
      (profile.providerId !== 'mongodb' &&
        profile.providerId !== 'postgresql' &&
        profile.providerId !== 'clickhouse' &&
        profile.providerId !== 'sqlite' &&
        profile.providerId !== 'redis')
    ) {
      throw new Error('This version of Monghoul cannot edit this connection.');
    }
    deps.modals.openRegistry('edit-connection', { mode: 'edit', profile });
    return true;
  } catch (error) {
    deps.toast.error('Could not open the connection', {
      detail: error instanceof Error ? error.message : String(error)
    });
    return false;
  }
}
