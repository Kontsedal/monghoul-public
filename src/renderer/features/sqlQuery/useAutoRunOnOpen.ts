import { consumeFreshTab, freshTabsVersion, subscribeFreshTabs } from '@renderer/utils/freshTabs';
import { useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * The run on open of a SQL draft this window just opened from the tree or a favorite, as
 * a MongoDB tab's (`queryTab.bridge.ts`): once, when the tab shows with text, never for a tab
 * restored at start or created by an assistant (no fresh mark). A draft a detached window's
 * palette opened is marked here by the `workspace:tab-added` push. The fresh mark is
 * spent last, so a
 * check that fails first keeps it for the next render. The sidecar runs only a read. A mark that
 * comes after the view mounted is read when it comes, so it never waits for a
 * later mount, such as a drag to another panel.
 */
export function useAutoRunOnOpen(
  draft: { id: string; unavailable?: unknown; request: { text: string } } | null | undefined,
  isActive: boolean | undefined,
  autoRun: () => void
): void {
  const firedRef = useRef(false);
  const marks = useSyncExternalStore(subscribeFreshTabs, freshTabsVersion);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `marks` is a TRIGGER the body does not name: a mark set after the mount re-runs the check.
  useEffect(() => {
    if (firedRef.current) return;
    if (!isActive || !draft || draft.unavailable) return;
    if (!draft.request.text.trim()) return;
    if (!consumeFreshTab(draft.id)) return;
    firedRef.current = true;
    autoRun();
  }, [isActive, draft, autoRun, marks]);
}
