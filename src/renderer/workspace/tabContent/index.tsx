import { ErrorBoundary } from '@renderer/components/errorBoundary';
import { Loader } from '@renderer/primitives/feedback/loader';
import { surfaceViewFor } from '@renderer/workspace/surfaces/surfacePresentation';
import type { TabStripItem } from '@shared/types';
import { Suspense } from 'react';

const TabFallback = () => (
  <div className="flex items-center justify-center h-full">
    <Loader size="small" />
  </div>
);

interface TabContentProps {
  /**
   * Identity-only strip entry (`TabMeta & { id }`). Every view takes `tabId` and reads its own
   * body from `tabGetQuery`, `JSONViewer` included.
   */
  tab: TabStripItem;
  isActive?: boolean;
}

/**
 * The body of one tab.
 *
 * - The view of a tab comes from the presentation registry, by the tab's surface ID (its type).
 *   A type this build does not know shows "Unknown tab type", and the tab can still be closed.
 * - Every view is passed ONLY tabId (+ isActive) and fetches its own body from
 *   `tabGetQuery`. No prop data, no fallbacks.
 * - A view that throws shows the crash screen in its own tab, and the other tabs keep working.
 * - View components are lazy-loaded to avoid pulling Monaco into the critical path.
 */
export const TabContent = ({ tab, isActive }: TabContentProps) => {
  const View = surfaceViewFor(tab.type);
  if (!View) return <div className="p-4 text-foreground-tertiary">Unknown tab type</div>;
  return (
    <ErrorBoundary>
      <Suspense fallback={<TabFallback />}>
        <View tabId={tab.id} isActive={isActive} />
      </Suspense>
    </ErrorBoundary>
  );
};
