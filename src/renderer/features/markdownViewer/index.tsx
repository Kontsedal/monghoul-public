import { useValue } from '@kontsedal/olas-react';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Loader } from '@renderer/primitives/feedback/loader';
import type { TabRecordApi } from '@renderer/workspace/tabs/tabRecordController';
import { useEffect } from 'react';
import { MarkdownViewerView } from './markdownViewer.view';
import {
  type MarkdownViewerProps,
  useMarkdownViewerController
} from './useMarkdownViewerController';

/**
 * `MarkdownViewer` attaches to the collection-owned member via `useTabMember<TabRecordApi>(tabId)`
 * instead of constructing the `tabRecordController` itself. It reads the record through that
 * member: `use(api.tab)` subscribes and passes it down as `tab`. `initialActive` is seeded by the
 * collection factory from the shell; `setActive` latches later activations here (never un-set).
 */
export function MarkdownViewer({ tabId, isActive }: MarkdownViewerProps) {
  const api = useTabMember<TabRecordApi>(tabId);
  if (api === null) return null;
  return <MarkdownViewerBound api={api} tabId={tabId} isActive={isActive} />;
}

/** Split out so the hooks below are never called conditionally. */
function MarkdownViewerBound({
  api,
  tabId,
  isActive
}: {
  api: TabRecordApi;
  tabId: string;
  isActive?: boolean;
}) {
  useEffect(() => {
    if (isActive) api.setActive(true);
  }, [api, isActive]);
  const tab = useValue(api.tab);
  const isLoading = useValue(api.isLoading);
  const isError = useValue(api.isError);
  const controller = useMarkdownViewerController({
    tabId,
    isActive,
    tab,
    saveContent: api.saveContent,
    latestContent: api.latestContent,
    flushContent: api.flushContent
  });

  /**
   * Cmd/Ctrl+Shift+S — the same hotkey a query tab answers, routed to the same pair of handlers the
   * view's own favorite buttons call. It is wired here rather than in the controller because the
   * controller is a plain hook rendered by tests without an olas root, and `useAppEvents` reads the
   * root. The save-vs-update branch matches `queryToolbar.controller.ts`.
   */
  const events = useAppEvents();
  const { favoriteId, handleSaveFavorite, handleUpdateFavorite } = controller;
  useEffect(
    () =>
      events.saveFavoriteHotkey.on(({ tabId: evTabId }) => {
        if (evTabId !== tabId) return;
        if (favoriteId) void handleUpdateFavorite();
        else void handleSaveFavorite();
      }),
    [events, tabId, favoriteId, handleSaveFavorite, handleUpdateFavorite]
  );

  /*
   * `MarkdownViewerView` returns `null` when it has no tab, so a slow or failed `tab.get` would
   * paint an entirely blank panel, not even the toolbar. The hooks above run first and
   * unconditionally, so this branch cannot change their order.
   */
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

  return <MarkdownViewerView controller={controller} />;
}

export default MarkdownViewer;
