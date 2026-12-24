/**
 * Opens a new Redis console of a database, as
 * `openRedisBrowser.ts` opens the key browser. Each call adds a tab: a console holds text, and a
 * user may want more than one. The sidecar adds the tab and puts it in front.
 */
import type { AppDeps } from '@renderer/platform/deps';

export async function openRedisConsole(
  deps: Pick<AppDeps, 'trpc' | 'toast'>,
  target: {
    connectionId: string;
    database: number;
    /** A text, a title and a favorite link for the new console; it runs nothing. */
    text?: string;
    title?: string;
    favoriteId?: string;
  }
): Promise<string | null> {
  try {
    const { tab } = await deps.trpc.redisTabs.openConsole.mutate(target);
    return tab.id;
  } catch (error) {
    deps.toast.error('Could not open the command console', {
      detail: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}
