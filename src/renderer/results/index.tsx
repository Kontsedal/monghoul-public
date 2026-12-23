/**
 * The ResultViewer mount point. It attaches to the query member's `ctx.child`, so a cross-panel
 * move remounts this view onto the same child and keeps the view, focused cell, scroll, page size
 * and preview drawer. The record and the fullscreen state arrive as handed-down signals; only
 * `tabFullscreenTarget` (a DOM element) and `isSmall` are React props. `api` is always present:
 * `QueryTab.view` renders this only once the record has loaded.
 */
import { ReferenceLinksProvider } from './components/references/referencePeek';
import { useResultViewerBridge } from './resultViewer.bridge';
import { ResultViewerView } from './resultViewer.view';
import type { ResultViewerProps } from './resultViewer.view.types';

export const ResultViewer = ({ api, tabFullscreenTarget, isSmall }: ResultViewerProps) => {
  const controller = useResultViewerBridge(api, { tabFullscreenTarget, isSmall });
  return (
    <ReferenceLinksProvider links={api.referenceLinks}>
      <ResultViewerView controller={controller} />
    </ReferenceLinksProvider>
  );
};
