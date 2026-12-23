import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockToast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
vi.mock('@renderer/components/toast', () => ({
  useToast: () => mockToast
}));

const {
  mockAddFavoriteMutateAsync,
  mockSyncFavoriteMutateAsync,
  mockRemoveFavoriteMutateAsync,
  mockUpdateTitleMutate,
  mockSetContentMutate
} = vi.hoisted(() => ({
  mockAddFavoriteMutateAsync: vi.fn().mockResolvedValue({ id: 'fav-1', name: 'Fav' }),
  mockSyncFavoriteMutateAsync: vi.fn().mockResolvedValue({}),
  mockRemoveFavoriteMutateAsync: vi.fn().mockResolvedValue({ tabIds: [] }),
  mockUpdateTitleMutate: vi.fn().mockResolvedValue({}),
  mockSetContentMutate: vi.fn().mockResolvedValue({})
}));

/**
 * The three favourites writes are shared module functions (`data/writes/favorites.ts`) that take
 * a tRPC client. This hook is React, so it passes the **vanilla** one, which these spies stand in
 * for.
 */
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    favoriteQueries: {
      addFromTab: { mutate: mockAddFavoriteMutateAsync },
      syncFromTab: { mutate: mockSyncFavoriteMutateAsync },
      remove: { mutate: mockRemoveFavoriteMutateAsync }
    },
    // The autosave is a direct vanilla call.
    tab: {
      updateTitle: { mutate: mockUpdateTitleMutate },
      setContent: { mutate: mockSetContentMutate }
    }
  }
}));

const mockTabData = {
  id: 'tab-1',
  type: 'markdown' as const,
  title: 'My Doc',
  content: '# Hello World',
  sourceLabel: 'Test Source',
  favoriteId: undefined as string | undefined
};

// The record is subscribed by `tabRecordController` (tested in `tabRecordController.client.test.ts`).
// This hook receives it as `tab`, so the tab is passed straight in, with no query to mock.
import {
  type MarkdownViewerControllerArgs,
  useMarkdownViewerController
} from '@renderer/features/markdownViewer/useMarkdownViewerController';

/** The record controller's `saveContent`: the window's save lane. */
const mockSaveContent = vi.fn();
const mockFlushContent = vi.fn(async () => {});

const defaultProps: MarkdownViewerControllerArgs = {
  tabId: 'tab-1',
  isActive: true,
  tab: mockTabData as never,
  saveContent: mockSaveContent,
  latestContent: () => undefined,
  flushContent: mockFlushContent
};

function renderController(props: Partial<MarkdownViewerControllerArgs> = {}) {
  return renderHook(() => useMarkdownViewerController({ ...defaultProps, ...props }));
}

describe('useMarkdownViewerController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('initial state', () => {
    it('starts in preview mode', () => {
      const { result } = renderController();
      expect(result.current.mode).toBe('preview');
      expect(result.current.showPreview).toBe(true);
      expect(result.current.showEditor).toBe(false);
    });

    /**
     * "New Markdown Tab" creates a tab with no content, and preview mode would render nothing for
     * it.
     */
    it('opens an empty note in the editor and puts the caret in it', () => {
      const { result } = renderController({ tab: { ...mockTabData, content: '' } as never });
      expect(result.current.mode).toBe('edit');
      expect(result.current.showEditor).toBe(true);
      expect(result.current.showPreview).toBe(false);

      const focus = vi.fn();
      act(() => result.current.handleEditorMount({ focus } as never));
      expect(focus).toHaveBeenCalledOnce();

      // Only the FIRST mount of the seeded editor claims focus (Monaco remounts on recovery).
      const second = vi.fn();
      act(() => result.current.handleEditorMount({ focus: second } as never));
      expect(second).not.toHaveBeenCalled();
    });

    it('treats a whitespace-only note as empty, and leaves a written one in preview', () => {
      const blank = renderController({ tab: { ...mockTabData, content: '   ' } as never });
      expect(blank.result.current.mode).toBe('edit');

      const written = renderController();
      expect(written.result.current.mode).toBe('preview');
      const focus = vi.fn();
      act(() => written.result.current.handleEditorMount({ focus } as never));
      expect(focus).not.toHaveBeenCalled();
    });

    it('does not take the caret when the empty note is on a background tab', () => {
      const { result } = renderController({
        isActive: false,
        tab: { ...mockTabData, content: '' } as never
      });
      expect(result.current.mode).toBe('edit');

      const focus = vi.fn();
      act(() => result.current.handleEditorMount({ focus } as never));
      expect(focus).not.toHaveBeenCalled();
    });

    it('waits for the record before deciding the mode', () => {
      // The record is an olas subscription, so it lands a frame or more after mount. Deciding
      // at mount would read `content: ''` for every tab and open the changelog in Monaco.
      const { result, rerender } = renderHook(
        ({ tab }: { tab: MarkdownViewerControllerArgs['tab'] }) =>
          useMarkdownViewerController({ ...defaultProps, tab }),
        { initialProps: { tab: undefined } }
      );
      expect(result.current.mode).toBe('preview');

      rerender({ tab: mockTabData as never });
      expect(result.current.mode).toBe('preview');
    });

    it('uses server content as display content initially', () => {
      const { result } = renderController();
      expect(result.current.displayContent).toBe('# Hello World');
      expect(result.current.serverContent).toBe('# Hello World');
    });

    it('exposes tab metadata', () => {
      const { result } = renderController();
      expect(result.current.tab).toBe(mockTabData);
      expect(result.current.sourceLabel).toBe('Test Source');
      expect(result.current.favoriteId).toBeUndefined();
    });

    it('provides monaco editor options', () => {
      const { result } = renderController();
      expect(result.current.monacoEditorOptions.wordWrap).toBe('on');
      expect(result.current.monacoEditorOptions.fontSize).toBe(14);
    });

    // The once-shown latch and the no-detach pin live in `tabRecordController.client.test.ts`.
  });

  describe('mode switching', () => {
    it('switches to edit mode', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('edit'));

      expect(result.current.mode).toBe('edit');
      expect(result.current.showEditor).toBe(true);
      expect(result.current.showPreview).toBe(false);
    });

    it('switches to split mode', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('split'));

      expect(result.current.mode).toBe('split');
      expect(result.current.showEditor).toBe(true);
      expect(result.current.showPreview).toBe(true);
    });

    it('switches back to preview mode', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('edit'));
      act(() => result.current.handleModeChange('preview'));

      expect(result.current.mode).toBe('preview');
      expect(result.current.showEditor).toBe(false);
      expect(result.current.showPreview).toBe(true);
    });

    it('sets localContent to displayContent when entering edit mode', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('edit'));

      expect(result.current.displayContent).toBe('# Hello World');
    });

    it('an edit is with the save lane before a switch away from edit mode', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('edit'));
      act(() => result.current.handleContentChange('# Updated'));

      act(() => result.current.handleModeChange('preview'));

      // The edit reached the save lane when it was typed; the switch has nothing left to send.
      expect(mockSaveContent).toHaveBeenLastCalledWith('# Updated');
    });

    it('an edit is with the save lane before a switch away from split mode', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('split'));
      act(() => result.current.handleContentChange('# Split edit'));
      act(() => result.current.handleModeChange('preview'));

      expect(mockSaveContent).toHaveBeenLastCalledWith('# Split edit');
    });
  });

  describe('content changes', () => {
    it('updates displayContent immediately on change', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('edit'));
      act(() => result.current.handleContentChange('# New content'));

      expect(result.current.displayContent).toBe('# New content');
    });

    it('hands every change to the save lane at once, with no timer', () => {
      const { result } = renderController();

      act(() => result.current.handleModeChange('edit'));
      act(() => result.current.handleContentChange('# A'));
      act(() => result.current.handleContentChange('# AB'));

      // The lane coalesces; the hook keeps no timer, so an unmount drops nothing.
      expect(mockSaveContent.mock.calls).toEqual([['# A'], ['# AB']]);
      expect(mockSetContentMutate).not.toHaveBeenCalled();
    });
  });

  describe('keyboard shortcuts', () => {
    it('Ctrl+E switches to edit mode', () => {
      const { result } = renderController({ isActive: true });

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true }));
      });

      expect(result.current.mode).toBe('edit');
    });

    it('Ctrl+P switches to preview mode', () => {
      const { result } = renderController({ isActive: true });

      act(() => result.current.handleModeChange('edit'));
      expect(result.current.mode).toBe('edit');

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', ctrlKey: true }));
      });

      expect(result.current.mode).toBe('preview');
    });

    it('Meta+E switches to edit mode (Mac)', () => {
      const { result } = renderController({ isActive: true });

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', metaKey: true }));
      });

      expect(result.current.mode).toBe('edit');
    });

    it('does not respond to shortcuts when tab is not active', () => {
      const { result } = renderController({ isActive: false });

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true }));
      });

      expect(result.current.mode).toBe('preview');
    });

    it('ignores keys without Ctrl/Meta modifier', () => {
      const { result } = renderController({ isActive: true });

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }));
      });

      expect(result.current.mode).toBe('preview');
    });

    it('matches the physical key, so CapsLock and a non-Latin layout still work', () => {
      const { result } = renderController({ isActive: true });

      // `key` is the character produced; under CapsLock that is `'E'`, and on a Cyrillic
      // layout the same physical key types `'у'`. `code` is the key itself.
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'KeyE', key: 'у', ctrlKey: true })
        );
      });

      expect(result.current.mode).toBe('edit');
    });

    it('stays out of the way while the user is typing', () => {
      const { result } = renderController({ isActive: true });
      const input = document.createElement('input');
      document.body.appendChild(input);

      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'KeyE', ctrlKey: true, bubbles: true })
        );
      });

      expect(result.current.mode).toBe('preview');
      input.remove();
    });
  });

  describe('tab switching', () => {
    it('resets local content when tabId changes', () => {
      const { result, rerender } = renderHook(
        (props: MarkdownViewerControllerArgs) => useMarkdownViewerController(props),
        { initialProps: { ...defaultProps } }
      );

      act(() => result.current.handleModeChange('edit'));
      act(() => result.current.handleContentChange('# Edited'));
      expect(result.current.displayContent).toBe('# Edited');

      // Switch tab (a new record arrives with the new id)
      rerender({ ...defaultProps, tabId: 'tab-2' });

      // Local content resets and falls back to server content
      expect(result.current.displayContent).toBe('# Hello World');
    });

    it('a remount starts from the text the lane holds, not the record that lags it', () => {
      const { result } = renderController({ latestContent: () => '# typed before the remount' });
      expect(result.current.displayContent).toBe('# typed before the remount');
    });

    it('an edit made before a tab switch is already with the save lane', () => {
      const { result, rerender } = renderHook(
        (props: MarkdownViewerControllerArgs) => useMarkdownViewerController(props),
        { initialProps: { ...defaultProps } }
      );

      act(() => result.current.handleModeChange('edit'));
      act(() => result.current.handleContentChange('# Before the switch'));
      rerender({ ...defaultProps, tabId: 'tab-2' });

      // Nothing waited on a timer, so the switch could drop nothing.
      expect(mockSaveContent).toHaveBeenLastCalledWith('# Before the switch');
      act(() => vi.advanceTimersByTime(1000));
      expect(mockSetContentMutate).not.toHaveBeenCalled();
    });
  });

  describe('favorites', () => {
    it('saves favorite and shows success toast', async () => {
      const { result } = renderController();

      await act(async () => {
        await result.current.handleSaveFavorite();
      });

      expect(mockAddFavoriteMutateAsync).toHaveBeenCalledWith({
        tabId: 'tab-1',
        name: 'My Doc'
      });
      expect(mockToast.success).toHaveBeenCalledWith('Saved to favorites');
    });

    it('a favorite save or update waits for the content lane, and stops when it did not save', async () => {
      mockFlushContent.mockRejectedValueOnce(new Error('The text could not be saved'));
      mockFlushContent.mockRejectedValueOnce(new Error('The text could not be saved'));
      const { result } = renderController({
        tab: { ...mockTabData, favoriteId: 'fav-1' } as never
      });

      await act(async () => {
        await result.current.handleSaveFavorite();
        await result.current.handleUpdateFavorite();
      });

      expect(mockToast.error).toHaveBeenCalledWith('The favorite was not saved', {
        detail: 'The text could not be saved'
      });
      expect(mockToast.error).toHaveBeenCalledWith('The favorite was not updated', {
        detail: 'The text could not be saved'
      });
      expect(mockAddFavoriteMutateAsync).not.toHaveBeenCalled();
      expect(mockSyncFavoriteMutateAsync).not.toHaveBeenCalled();
      expect(mockToast.success).not.toHaveBeenCalled();
    });

    it('a favorite save writes only after the content lane answers', async () => {
      let land: () => void = () => {};
      mockFlushContent.mockImplementationOnce(() => new Promise<void>((r) => (land = r)));
      const { result } = renderController();
      let saving: Promise<void> = Promise.resolve();
      act(() => {
        saving = result.current.handleSaveFavorite();
      });
      await act(async () => {});
      expect(mockAddFavoriteMutateAsync).not.toHaveBeenCalled();
      await act(async () => {
        land();
        await saving;
      });
      expect(mockAddFavoriteMutateAsync).toHaveBeenCalledTimes(1);
    });

    it('shows error toast when saving empty content as favorite', async () => {
      const { result } = renderController({ tab: { ...mockTabData, content: '' } as never });

      await act(async () => {
        await result.current.handleSaveFavorite();
      });

      expect(mockAddFavoriteMutateAsync).not.toHaveBeenCalled();
      expect(mockToast.error).toHaveBeenCalledWith('Cannot save empty markdown as favorite');
    });

    it('shows error toast when saving whitespace-only content as favorite', async () => {
      const { result } = renderController({
        tab: { ...mockTabData, content: '   \n  \t  ' } as never
      });

      await act(async () => {
        await result.current.handleSaveFavorite();
      });

      expect(mockAddFavoriteMutateAsync).not.toHaveBeenCalled();
      expect(mockToast.error).toHaveBeenCalledWith('Cannot save empty markdown as favorite');
    });

    it('updates existing favorite and shows success toast', async () => {
      const { result } = renderController({
        tab: { ...mockTabData, favoriteId: 'fav-1' } as never
      });

      await act(async () => {
        await result.current.handleUpdateFavorite();
      });

      expect(mockSyncFavoriteMutateAsync).toHaveBeenCalledWith({
        favoriteId: 'fav-1',
        tabId: 'tab-1'
      });
      expect(mockToast.success).toHaveBeenCalledWith('Favorite updated');
    });

    it('does not update favorite when no favoriteId', async () => {
      const { result } = renderController();

      await act(async () => {
        await result.current.handleUpdateFavorite();
      });

      expect(mockSyncFavoriteMutateAsync).not.toHaveBeenCalled();
    });

    it('removes favorite when favoriteId exists', async () => {
      const { result } = renderController({
        tab: { ...mockTabData, favoriteId: 'fav-1' } as never
      });

      await act(async () => {
        await result.current.handleUnfavorite();
      });

      expect(mockRemoveFavoriteMutateAsync).toHaveBeenCalledWith({
        id: 'fav-1'
      });
    });

    it('does not remove favorite when no favoriteId', async () => {
      const { result } = renderController();

      await act(async () => {
        await result.current.handleUnfavorite();
      });

      expect(mockRemoveFavoriteMutateAsync).not.toHaveBeenCalled();
    });

    it('exposes mutation pending states', () => {
      const { result } = renderController();
      expect(result.current.removeFavoriteMutationIsPending).toBe(false);
      expect(result.current.syncFromTabMutationIsPending).toBe(false);
    });
  });

  describe('editor mount', () => {
    it('stores editor ref on mount', () => {
      const { result } = renderController();
      const fakeEditor = { id: 'mock-editor' } as any;

      act(() => result.current.handleEditorMount(fakeEditor));

      expect(result.current.editorRef.current).toBe(fakeEditor);
    });
  });

  describe('non-markdown tab data', () => {
    it('returns empty serverContent when tab is not markdown type', () => {
      const { result } = renderController({
        tab: { id: 'tab-1', type: 'query', content: 'db.col.find()' } as never
      });

      expect(result.current.serverContent).toBe('');
      expect(result.current.sourceLabel).toBeUndefined();
      expect(result.current.favoriteId).toBeUndefined();
    });
  });
});
