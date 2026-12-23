import type { SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import { isPreviewableNode } from '@renderer/features/sidebar/sidebar.helpers';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { useCallback } from 'react';

/** The row a preview card is for, read from the DOM: under the mouse, or at the tree's cursor. */
export function useSidebarHover(api: SidebarApi) {
  // Hover extraction for the preview cards.
  const onTreeMouseOver = useCallback(
    (event: React.MouseEvent) => {
      const target = (event.target as HTMLElement).closest('[data-tree-id]') as HTMLElement | null;
      if (!target) {
        api.clearHover();
        return;
      }
      const itemId = target.getAttribute('data-tree-id');
      if (!itemId || !isPreviewableNode(itemId)) {
        api.clearHover();
        return;
      }
      // A thunk, not a rect: the card measures the row 600ms later.
      api.startHover(itemId, () => target.getBoundingClientRect());
    },
    [api]
  );

  /**
   * The hover card follows the keyboard cursor; the rect is read late, since the tree may scroll.
   */
  const onTreeKeyboardFocus = useCallback(
    (itemId: string | null) => {
      if (!itemId || !isPreviewableNode(itemId)) {
        api.clearHover();
        return;
      }
      api.startHover(itemId, () => {
        const row = document.querySelector(`[data-tree-id="${CSS.escape(itemId)}"]`);
        return row ? row.getBoundingClientRect() : new DOMRect();
      });
    },
    [api]
  );

  const onPinnedMouseOver = useCallback(
    (event: React.MouseEvent) => {
      const target = (event.target as HTMLElement).closest(
        '[data-pinned-collection]'
      ) as HTMLElement | null;
      if (!target) {
        api.clearHover();
        return;
      }
      const pinnedKey = target.getAttribute('data-pinned-collection');
      if (!pinnedKey) {
        api.clearHover();
        return;
      }
      const [connectionId, dbName, ...rest] = pinnedKey.split(':');
      const collectionName = rest.join(':');
      const itemId = encodeTreeId('collection', connectionId!, dbName!, collectionName);
      api.startHover(itemId, () => target.getBoundingClientRect());
    },
    [api]
  );

  return { onTreeMouseOver, onTreeKeyboardFocus, onPinnedMouseOver };
}
