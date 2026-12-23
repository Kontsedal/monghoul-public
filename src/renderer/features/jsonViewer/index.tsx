import { useValue } from '@kontsedal/olas-react';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import type { TabRecordApi } from '@renderer/workspace/tabs/tabRecordController';
import { useEffect } from 'react';
import { JSONViewerView } from './jsonViewer.view';

interface JSONViewerProps {
  tabId: string;
  isActive?: boolean;
}

/**
 * `JSONViewer` reads its body (`content`/`language`) from `tabGetQuery` through the
 * shared `tabRecordController`. It attaches to the collection-owned member
 * via `useTabMember<TabRecordApi>(tabId)` rather than constructing the controller itself.
 * `MonacoViewer` stays view-side (editor carve-out).
 * `initialActive` is seeded by the collection factory from the shell; `setActive` latches
 * later activations here (never un-set).
 */
function JSONViewer({ tabId, isActive }: JSONViewerProps) {
  const api = useTabMember<TabRecordApi>(tabId);
  if (api === null) return null;
  return <JSONViewerBound api={api} isActive={isActive} />;
}

/** Split out so the hooks below are never called conditionally. */
function JSONViewerBound({ api, isActive }: { api: TabRecordApi; isActive?: boolean }) {
  useEffect(() => {
    if (isActive) api.setActive(true);
  }, [api, isActive]);
  const tab = useValue(api.tab);
  /*
   * A slow or failed `tab.get` must not fall back to `content = ''`: an empty Monaco editor is
   * indistinguishable from a document with nothing in it, with no message and no retry.
   * `ClusterMonitor` and `UserManagement` render all three states off this same shape.
   */
  const isLoading = useValue(api.isLoading);
  const isError = useValue(api.isError);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center bg-background-secondary">
        <Loader size="small" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="h-full p-4 bg-background-secondary">
        <AlertBox variant="error" title="Couldn't load this document">
          The tab's contents could not be read. Closing and reopening it will try again.
        </AlertBox>
      </div>
    );
  }

  const content = tab?.type === 'json-viewer' ? tab.content : '';
  const language = tab?.type === 'json-viewer' ? tab.language : undefined;
  return <JSONViewerView content={content} language={language} />;
}

export default JSONViewer;
