import { useQuery, useValue } from '@kontsedal/olas-react';
import { useUiReads } from '@renderer/hooks/useUiReads';
import { trpcClient } from '@renderer/platform/client';
import {
  LAST_SEEN_VERSION_KEY,
  type ReleaseNote,
  showPostUpdateNotes
} from '@renderer/platform/releaseNotes';
import { updaterService } from '@renderer/platform/services/platform';
import { checkForUpdates, installPendingUpdate, updaterState } from '@renderer/platform/updater';
import { useEffect, useRef } from 'react';

interface UpdateInfo {
  version: string;
  body: string | null;
  installing: boolean;
  error: string | null;
}

/**
 * The banner's view of the update state, plus the five-second background check that fills it.
 *
 * The state itself lives in `platform/updater.ts` and is shared with the App Menu drawer's "Check for
 * Updates" button — see that module for why a second copy here would disagree with it.
 *
 * - Checks 5s after mount, so it does not compete with startup.
 * - Respects the auto-update toggle in uiState. The toggle gates the BACKGROUND check only; the
 *   drawer's button is a deliberate act and always checks.
 */
export function useAutoUpdater() {
  const checkedRef = useRef(false);
  // Off the root's `ui` subscriptions, shared by the main and detached roots.
  const { data: autoUpdateEnabled } = useQuery(useUiReads().autoUpdateEnabled);

  const available = useValue(updaterState.availableUpdate);
  const installing = useValue(updaterState.installing);
  const installError = useValue(updaterState.installError);

  useEffect(() => {
    if (checkedRef.current) return;
    // Wait for the setting to load
    if (autoUpdateEnabled === undefined) return;
    if (!autoUpdateEnabled) return;
    checkedRef.current = true;

    const timer = setTimeout(() => {
      void checkForUpdates({ updater: updaterService });
    }, 5000);

    return () => clearTimeout(timer);
  }, [autoUpdateEnabled]);

  const updateInfo: UpdateInfo | null = available
    ? { version: available.version, body: available.body, installing, error: installError }
    : null;

  return {
    updateInfo,
    installUpdate: () => installPendingUpdate({ updater: updaterService })
  };
}

/**
 * On the first launch after an update, opens the notes of every release since the version that
 * ran before. The rules are in `platform/releaseNotes.ts`. The last-seen version lives in the
 * sidecar's key-value store (SQLite) rather than localStorage, so it survives Windows installer
 * updates that clear WebView2 storage.
 *
 * `open` must reject when the note did not open: the version is then not recorded, and the next
 * launch tries again.
 */
export function usePostUpdateChangelog(open: (note: ReleaseNote) => Promise<void>) {
  const firedRef = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (firedRef.current) return;
    firedRef.current = true;

    void showPostUpdateNotes({
      getVersion: async () => {
        const { getVersion } = await import('@tauri-apps/api/app');
        return getVersion();
      },
      readLastSeen: () => trpcClient.system.kvGet.query({ key: LAST_SEEN_VERSION_KEY }),
      recordSeen: async (version) => {
        await trpcClient.system.kvSet.mutate({ key: LAST_SEEN_VERSION_KEY, value: version });
      },
      listReleases: (from) => trpcClient.system.releasesSince.query({ from }),
      open: (note) => openRef.current(note)
    });
  }, []);
}
