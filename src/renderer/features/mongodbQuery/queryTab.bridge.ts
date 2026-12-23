/**
 * Unwraps `queryTabController`'s signals into the plain-value `QueryTabController`, pushes
 * `isActive` in, and owns what is React's. Every read is olas-owned; `autoRunOnOpen` comes off the
 * api.
 *
 * - The auto-run kick stays behind a React ref: a StrictMode construct, dispose, construct would
 *   consume the `consumeFreshTab` token on the doomed instance, and `run()` there rejects `Mutation
 *   disposed`.
 * - `useContainerWidth(600)` and the overlay portal target are DOM, folded into the controller
 *   object.
 *
 * The value pushes are layout effects because they feed render-time computeds. `setIsActive` also
 * latches the subscription's `enabled` gate: a passive push would flash "Tab not found" on first
 * show.
 *
 * `QueryTabView` is memoised and gets one controller object, so every value must be in the
 * `useMemo` array; `queryTab.bridge.client.test.tsx` fails when one is dropped. Six move alone:
 * `editorMode`, `isError`, `schemaBanner`, `resultFullscreen`, `dbSchemas` and `overlayEl`.
 */
import { useValue } from '@kontsedal/olas-react';
import type { QueryTabApi } from '@renderer/features/mongodbQuery/queryTab.controller';
import type { QueryTabController } from '@renderer/features/mongodbQuery/queryTab.types';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { consumeFreshTab, freshTabsVersion, subscribeFreshTabs } from '@renderer/utils/freshTabs';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';

/**
 * The width below which a query tab shows a SUMMARY instead of its contents.
 *
 * The sidebar does the same under 120px (`features/sidebar/index.tsx`). Below this width the editor
 * wraps one token per line and the result grid shows a key column with no room for a value. 260px
 * is where the editor stops breaking mid-token; between 260 and 600 the compact mode handles it.
 */
const TOO_NARROW_FOR_CONTENT = 260;

export function useQueryTabBridge(
  api: QueryTabApi,
  { tabId, isActive }: { tabId: string; isActive?: boolean }
): QueryTabController {
  const isLoading = useValue(api.isLoading);
  const isError = useValue(api.isError);
  const record = useValue(api.queryTab);
  const code = useValue(api.code);
  const editorMode = useValue(api.editorMode);
  /** The aggregation-builder child — `null` while the code editor is showing. */
  const aggregationBuilderApi = useValue(api.aggregationBuilder);
  const dbSchemas = useValue(api.dbSchemas);
  const relationshipHints = useValue(api.relationshipHints);
  const schemaBanner = useValue(api.schemaBanner);
  const resultFullscreen = useValue(api.resultFullscreen);
  const savedSplitSize = useValue(api.savedSplitSize);
  // `resultTabData` is handed down to the ResultViewer child directly; the view attaches to it
  // via `api.resultViewer`.

  // The one thing this bridge needs off the connection tree — `autoRunOnOpen`, for the
  // React-side one-shot kick below — comes off the api as a narrow boolean.
  const autoRunOnOpen = useValue(api.autoRunOnOpen);

  // DOM: the responsive width and the tab-fullscreen portal target.
  /*
   * Two tiers off one measurement. `isResultSmall` (600) is the compact mode.
   * `isTooNarrowForContent` is the floor where no layout is left: the editor wraps one token per
   * line and the grid shows a key column with no value.
   */
  const {
    isSmall: isResultSmall,
    width: executorWidth,
    containerRef: executorRef
  } = useContainerWidth(600);
  const isTooNarrowForContent = executorWidth > 0 && executorWidth < TOO_NARROW_FOR_CONTENT;
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null);
  const overlayRef = useCallback((node: HTMLDivElement | null) => {
    setOverlayEl(node);
  }, []);

  // `setIsActive` also latches the controller's `hasBeenActive` gate, so it must be a LAYOUT
  // push: the first-show latch has to flip the subscription's `enabled` before paint.
  useLayoutEffect(() => {
    api.setIsActive(isActive ?? false);
  }, [api, isActive]);

  const autoRunFiredRef = useRef(false);
  // A mark that comes after the mount is read when it comes, as a SQL draft's.
  const freshMarks = useSyncExternalStore(subscribeFreshTabs, freshTabsVersion);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `freshMarks` is a TRIGGER the body does not name: a mark set after the mount re-runs the check.
  useEffect(() => {
    if (autoRunFiredRef.current) return;
    if (!isActive || !record || !autoRunOnOpen) return;
    if (!record.code?.trim()) return;
    if (!consumeFreshTab(tabId)) return;
    autoRunFiredRef.current = true;
    api.autoRun();
  }, [isActive, record, autoRunOnOpen, tabId, api, freshMarks]);

  return useMemo<QueryTabController>(
    () => ({
      isLoading,
      isError,
      queryTab: record,
      code,
      editorMode,
      aggregationBuilderApi,
      onEditorModeChange: (mode: 'code' | 'builder') => api.onEditorModeChange(mode),
      onCodeChange: (newCode: string) => api.onCodeChange(newCode),
      onCopyQuery: () => void api.copyQuery(),
      onCollectionsDetected: (names: string[]) => api.onCollectionsDetected(names),
      dbSchemas,
      relationshipHints,
      schemaBanner,
      resultFullscreen,
      isResultSmall,
      isTooNarrowForContent,
      executorRef,
      overlayEl,
      overlayRef,
      savedSplitSize,
      onLayoutChange: (layout) => api.onLayoutChange(layout),
      // The ResultViewer child (a stable api reference) — the view attaches its ResultViewer VIEW
      // to it. `resultTabData` / `onResultFullscreenChange` are handed down to that child
      // directly, so they are not in this contract.
      resultViewer: api.resultViewer
    }),
    [
      api,
      isLoading,
      isError,
      record,
      code,
      editorMode,
      aggregationBuilderApi,
      dbSchemas,
      relationshipHints,
      schemaBanner,
      resultFullscreen,
      savedSplitSize,
      isResultSmall,
      isTooNarrowForContent,
      executorRef,
      overlayEl,
      overlayRef
    ]
  );
}
