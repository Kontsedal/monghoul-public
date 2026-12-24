import { useToast } from '@renderer/components/toast';
import {
  addFavoriteFromTab,
  removeFavorite,
  syncFavoriteFromTab
} from '@renderer/data/writes/favorites';
import { trpcClient } from '@renderer/platform/client';
import type { Tab } from '@shared/types';
import type { editor as MonacoEditorNS } from 'monaco-editor';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type ViewMode = 'preview' | 'edit' | 'split';

export interface MarkdownViewerProps {
  tabId: string;
  isActive?: boolean;
}

/**
 * This hook stays React: its favourites, save and keyboard logic is not controller work, so it
 * cannot subscribe `tab.get` itself: `createQuery` is the only olas subscribe path. The record is
 * subscribed by the `tabRecordController` mounted in `index.tsx` and passed in here as `tab`, and
 * the once-shown gate lives in that controller.
 */
export interface MarkdownViewerControllerArgs extends MarkdownViewerProps {
  tab: Tab | undefined;
  /**
   * Save the text through the window's save lane (the record controller's `saveContent`). The
   * lane coalesces edits and outlives this hook, so no timer is needed and an unmount drops
   * nothing.
   */
  saveContent: (content: string) => void;
  /**
   * The last text this window submitted for the tab (the record controller's `latestContent`). A
   * remount starts from it, because the record lags the save lane.
   */
  latestContent: () => string | undefined;
  /**
   * Wait for the tab's save lane (the record controller's `flushContent`); rejects when a save
   * failed. The favorite save and update wait for it, because they take the stored content.
   */
  flushContent: () => Promise<void>;
}

export function useMarkdownViewerController({
  tabId,
  isActive,
  tab,
  saveContent,
  latestContent,
  flushContent
}: MarkdownViewerControllerArgs) {
  const [mode, setMode] = useState<ViewMode>('preview');
  const [localContent, setLocalContent] = useState<string | null>(() => latestContent() ?? null);
  const editorRef = useRef<MonacoEditorNS.IStandaloneCodeEditor | null>(null);
  /** Which tab id the view mode was seeded for; see the effect below. */
  const seededForRef = useRef<string | null>(null);
  /** Set by that seed; consumed by the first editor mount. */
  const focusOnMountRef = useRef(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  const toast = useToast();

  const serverContent = tab?.type === 'markdown' ? tab.content : '';
  const sourceLabel = tab?.type === 'markdown' ? tab.sourceLabel : undefined;
  const favoriteId = tab?.type === 'markdown' ? tab.favoriteId : undefined;
  const displayContent = localContent ?? serverContent;

  // On a tab change, start from the text the save lane holds, else from the record. The state's
  // initializer does the same, so the first frame does not show the older record.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tabId` is the TRIGGER, not a value the body reads — it is what "when the tab changes" means. Dropping it as unused would leave the reset running once and never again, carrying one tab's unsaved draft into the next.
  useEffect(() => {
    setLocalContent(latestContent() ?? null);
  }, [tabId, latestContent]);

  /**
   * An empty markdown tab opens in the editor with the caret in it; a tab with content (release
   * notes, a favourite) opens in preview. A seed from an effect, not `useState`'s initialiser,
   * because `tab` arrives after mount and would read `content: ''` for every tab. The ref records
   * which tab was decided for, so the choice is made once per document and again if `tabId`
   * changes; the `tab.id !== tabId` guard keeps the old record from deciding.
   */
  useEffect(() => {
    if (tab === undefined || tab.id !== tabId || seededForRef.current === tabId) return;
    seededForRef.current = tabId;
    if (tab.type === 'markdown' && tab.content.trim() === '') {
      focusOnMountRef.current = true;
      setMode('edit');
    }
  }, [tab, tabId]);

  /**
   * The three favourites writes are shared module functions (`data/writes/favorites.ts`) — the
   * same implementation `QueryToolbar` and the `Sidebar` call, with the cache effects in one
   * place. This hook is React, so it passes the **vanilla** client where those controllers pass
   * `ctx.deps.trpc`, and it owns the two pending flags itself.
   */
  const [isSavingFavorite, setIsSavingFavorite] = useState(false);
  const [isRemovingFavorite, setIsRemovingFavorite] = useState(false);
  const [isSyncingFavorite, setIsSyncingFavorite] = useState(false);

  /** Wait for the content lane; a failed save stops the favorite with `failure`. */
  const contentSaved = useCallback(
    async (failure: string): Promise<boolean> => {
      try {
        await flushContent();
        return true;
      } catch (error) {
        toast.error(failure, { detail: error instanceof Error ? error.message : String(error) });
        return false;
      }
    },
    [flushContent, toast]
  );

  const handleSaveFavorite = useCallback(async () => {
    if (!displayContent.trim()) {
      toast.error('Cannot save empty markdown as favorite');
      return;
    }
    if (isSavingFavorite) return;
    setIsSavingFavorite(true);
    try {
      if (!(await contentSaved('The favorite was not saved'))) return;
      await addFavoriteFromTab(trpcClient, { tabId, name: tab?.title || 'Markdown' });
    } finally {
      setIsSavingFavorite(false);
    }
    toast.success('Saved to favorites');
  }, [tabId, tab?.title, displayContent, isSavingFavorite, toast, contentSaved]);

  const handleUpdateFavorite = useCallback(async () => {
    if (favoriteId) {
      setIsSyncingFavorite(true);
      try {
        if (!(await contentSaved('The favorite was not updated'))) return;
        await syncFavoriteFromTab(trpcClient, { favoriteId, tabId });
      } finally {
        setIsSyncingFavorite(false);
      }
      toast.success('Favorite updated');
    }
  }, [tabId, favoriteId, toast, contentSaved]);

  const handleUnfavorite = useCallback(async () => {
    if (favoriteId) {
      setIsRemovingFavorite(true);
      try {
        await removeFavorite(trpcClient, { id: favoriteId });
      } finally {
        setIsRemovingFavorite(false);
      }
    }
  }, [favoriteId]);

  const handleContentChange = useCallback(
    (value: string) => {
      setLocalContent(value);
      saveContent(value);
    },
    [saveContent]
  );

  const handleModeChange = useCallback(
    (newMode: ViewMode) => {
      if (newMode === 'edit' || newMode === 'split') {
        setLocalContent(displayContent);
      }
      setMode(newMode);
    },
    [displayContent]
  );

  // Keyboard shortcuts: Ctrl+E → edit, Ctrl+P → preview
  useEffect(() => {
    if (!isActive) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;

      // Not while the user is typing. The note itself is a Monaco editor and the tab bar has
      // plain inputs; matching on `window` regardless would jump the mode out from under the
      // caret on Ctrl+E mid-word.
      const target = e.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName.toLowerCase();
        if (
          target.closest('.monaco-editor') ||
          tag === 'input' ||
          tag === 'textarea' ||
          target.isContentEditable
        ) {
          return;
        }
      }

      // `code`, not `key`: `key` is the character produced, so the shortcut would die under
      // CapsLock (`'E'`) and on any non-Latin layout, where the same physical key types
      // something else.
      if (e.code === 'KeyE') {
        e.preventDefault();
        handleModeChange('edit');
      } else if (e.code === 'KeyP') {
        e.preventDefault();
        handleModeChange('preview');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, handleModeChange]);

  const handleEditorMount = useCallback((editor: MonacoEditorNS.IStandaloneCodeEditor) => {
    editorRef.current = editor;
    // Only for the seeded empty note above, and only while this tab is the one on screen —
    // a background tab must not take the caret off whatever the user is typing in.
    if (focusOnMountRef.current) {
      focusOnMountRef.current = false;
      if (isActiveRef.current) editor.focus();
    }
  }, []);

  const monacoEditorOptions = useMemo(
    () => ({
      wordWrap: 'on' as const,
      lineNumbers: 'on' as const,
      fontSize: 14,
      lineHeight: 1.6,
      padding: { top: 16, bottom: 16 },
      renderWhitespace: 'none' as const,
      quickSuggestions: false,
      suggestOnTriggerCharacters: false
    }),
    []
  );

  const showEditor = mode === 'edit' || mode === 'split';
  const showPreview = mode === 'preview' || mode === 'split';

  /** A preview image from the internet, read by the sidecar on the user's Load. */
  const loadRemoteImage = useCallback(
    (url: string) => trpcClient.system.remoteImage.mutate({ url }),
    []
  );

  return {
    loadRemoteImage,
    tab,
    mode,
    displayContent,
    serverContent,
    sourceLabel,
    favoriteId,
    showEditor,
    showPreview,
    editorRef,
    monacoEditorOptions,
    handleContentChange,
    handleModeChange,
    handleEditorMount,
    handleSaveFavorite,
    handleUpdateFavorite,
    handleUnfavorite,
    removeFavoriteMutationIsPending: isRemovingFavorite,
    syncFromTabMutationIsPending: isSyncingFavorite
  };
}
