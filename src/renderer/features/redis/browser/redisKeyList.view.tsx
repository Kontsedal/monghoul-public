/**
 * The key list: a virtualized list that draws
 * each row in view with the tree's own row component, from the sidebar's row data
 * (`sidebarRowOf`), so a key reads as a row of the connection tree. The container is the
 * tree's: one tab stop, `role="tree"`, and the cursor as `aria-activedescendant`.
 *
 * A key's menu holds Copy Name, Copy Name as Base64 and Pin, then Set TTL and Rename, and Delete
 * in a last section of its own, as the inspector's menu orders them. F2 renames the cursor key
 * and Delete deletes it. A write action opens the key first, then its form or its confirm.
 */

import { Menu, type MenuSection } from '@renderer/components/menu';
import { TreeItemComponent } from '@renderer/components/tree/treeItem';
import { keyMenuRows } from '@renderer/features/redis/browser/redisBrowser.menu';
import {
  itemPositions,
  KEY_LIST_ID,
  keyRowId,
  sidebarRowOf
} from '@renderer/features/redis/browser/redisBrowser.rows';
import {
  READ_ONLY_EDIT_TEXT,
  UNKNOWN_WRITE_EDIT_TEXT
} from '@renderer/features/redis/inspector/redisInspector.editRules';
import { toTreeNodes } from '@renderer/features/sidebar/rows/sidebarTreeNodes';
import { statusRowId } from '@renderer/features/sidebar/utils/statusRowIds';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RedisBrowserBridge } from './redisBrowser.bridge';

const ROW_PX = 26;

/**
 * The key menu's sections for one key. A key of a selection of two or more takes
 * the bulk rows in place of its own Set TTL and Delete; Rename stays for the one key. Delete Keys
 * Matching Pattern takes the filter bar's pattern and type.
 */
function keyMenuSections(c: RedisBrowserBridge, base64: string, close: () => void): MenuSection[] {
  const run = (then: () => void) => () => {
    close();
    then();
  };
  // The tab's write is known before the key is read; the rest is checked once it is.
  const off =
    c.write === 'allowed'
      ? null
      : c.write === 'read-only'
        ? READ_ONLY_EDIT_TEXT
        : UNKNOWN_WRITE_EDIT_TEXT;
  const offOf = (action: string) =>
    off === null ? {} : { disabled: true, disabledReason: `${action} is off. ${off}` };
  const copy = keyMenuRows(c.keyActions.isPinned(base64)).map((row) => ({
    id: row.id,
    label: row.label,
    ...(row.featureId ? { featureId: row.featureId } : {}),
    onClick: run(() => {
      if (row.id === 'copy-name') c.keyActions.copyName(base64);
      else if (row.id === 'copy-base64') c.keyActions.copyBase64(base64);
      else c.keyActions.togglePin(base64);
    })
  }));
  const many =
    c.selectedKeys.length > 1 && c.selectedKeys.includes(base64) ? c.selectedKeys.length : 0;
  const manyText = many.toLocaleString('en-US');
  return [
    { id: 'copy', items: copy },
    {
      id: 'list',
      items: [
        {
          id: 'select-all',
          label: 'Select All Loaded Keys',
          shortcut: 'Ctrl+A',
          onClick: run(() => c.selection.selectAll())
        }
      ]
    },
    {
      id: 'key',
      items: [
        many > 0
          ? {
              id: 'ttl',
              label: `Set TTL on ${manyText} Keys…`,
              ...offOf('Set TTL'),
              onClick: run(() => c.bulk.openTtl())
            }
          : {
              id: 'ttl',
              label: 'Set TTL…',
              ...offOf('Set TTL'),
              onClick: run(() => c.keyRequests.request(base64, 'ttl'))
            },
        {
          id: 'rename',
          label: 'Rename…',
          shortcut: 'F2',
          ...offOf('Rename'),
          onClick: run(() => c.keyRequests.request(base64, 'rename'))
        }
      ]
    },
    {
      id: 'danger',
      items: [
        many > 0
          ? {
              id: 'delete',
              label: `Delete ${manyText} Keys…`,
              shortcut: 'Del',
              danger: true,
              ...offOf('Delete'),
              onClick: run(() => void c.bulk.deleteSelected())
            }
          : {
              id: 'delete',
              label: 'Delete…',
              shortcut: 'Del',
              danger: true,
              ...offOf('Delete'),
              onClick: run(() => c.keyRequests.request(base64, 'delete'))
            },
        {
          id: 'delete-pattern',
          label: 'Delete Keys Matching Pattern…',
          featureId: 'ctx.redis.deleteMatching',
          danger: true,
          ...offOf('Delete Keys Matching Pattern'),
          onClick: run(() => void c.bulk.deletePattern())
        }
      ]
    }
  ];
}

export function RedisKeyList({
  c,
  onOpenKey
}: {
  c: RedisBrowserBridge;
  /**
   * A click or Enter opened a key. A tab that shows one pane turns to the details then, also for
   * the key that is open already, which starts no read while it has staged changes.
   */
  onOpenKey?(): void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  /** The key menu: the key's base64 and where it opened. A group has none. */
  const [menu, setMenu] = useState<{ base64: string; x: number; y: number } | null>(null);
  const rowIdPrefix = useId();
  const virtualizer = useVirtualizer({
    count: c.items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 12
  });

  // The cursor stays on screen as the keys move it.
  // The keys in view are the ones whose facts are read.
  const virtualItems = virtualizer.getVirtualItems();
  const inView = virtualItems
    .map((virtual) => c.items[virtual.index])
    .flatMap((item) => (item?.kind === 'key' ? [item.base64] : []));
  const inViewKey = inView.join(',');
  const { showKeys } = c;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `inViewKey` is the trigger; `inView` is a new array each render, and tracking it would report the same keys on every render.
  useEffect(() => {
    showKeys(inView);
  }, [inViewKey, showKeys]);

  const cursorIndex = c.items.findIndex((item) => item.id === c.cursorId);
  // A screen reader hears the cursor only on a drawn row; the scroll below draws it.
  const cursorDrawn = virtualItems.some((virtual) => virtual.index === cursorIndex);
  const positions = useMemo(() => itemPositions(c.items), [c.items]);
  const selectedId = c.inspector ? keyRowId(c.inspector.base64) : null;
  useEffect(() => {
    if (cursorIndex >= 0) virtualizer.scrollToIndex(cursorIndex, { align: 'auto' });
  }, [cursorIndex, virtualizer]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      const { key } = event;
      const mod = event.ctrlKey || event.metaKey;
      if (
        key === 'ArrowUp' ||
        key === 'ArrowDown' ||
        key === 'Home' ||
        key === 'End' ||
        key === 'ArrowRight' ||
        key === 'ArrowLeft'
      ) {
        event.preventDefault();
        // Shift with Up, Down, Home or End selects from the anchor to the new row.
        const extend = event.shiftKey && key !== 'ArrowRight' && key !== 'ArrowLeft';
        c.moveCursor(key, extend);
      } else if (key === ' ' && c.cursorId) {
        // Space adds the cursor key to the selection, or takes it out.
        event.preventDefault();
        c.selectKey(c.cursorId, 'toggle');
      } else if ((key === 'a' || key === 'A') && mod) {
        event.preventDefault();
        c.selection.selectAll();
      } else if (key === 'Escape' && c.selectedKeys.length > 1) {
        // Escape clears a selection of two or more keys; else it keeps its other uses.
        event.preventDefault();
        event.stopPropagation();
        c.selection.clear();
      } else if (key === 'F5') {
        // F5 reads the facts of the rows in view again.
        event.preventDefault();
        c.refreshFacts();
      } else if (key === 'Enter' && c.cursorId === statusRowId(KEY_LIST_ID)) {
        event.preventDefault();
        c.runLine();
      } else if (key === 'Enter' && c.cursorId) {
        // Enter opens a key in the inspector, or a group, as a click does.
        event.preventDefault();
        c.select(c.cursorId);
        if (c.items.find((item) => item.id === c.cursorId)?.kind === 'key') onOpenKey?.();
      } else if (key === 'Delete' && c.selectedKeys.length > 1) {
        // Delete with two or more keys selected asks for the bulk delete.
        event.preventDefault();
        void c.bulk.deleteSelected();
      } else if (key === 'F2' || key === 'Delete') {
        // F2 renames the cursor key and Delete deletes it, after the key opens.
        const here = c.items.find((item) => item.id === c.cursorId);
        if (here?.kind !== 'key') return;
        event.preventDefault();
        c.keyRequests.request(here.base64, key === 'F2' ? 'rename' : 'delete');
      } else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
        // The menu key opens the cursor key's menu under its row.
        const here = c.items.find((item) => item.id === c.cursorId);
        if (here?.kind !== 'key') return;
        event.preventDefault();
        const rect = document.getElementById(`${rowIdPrefix}-${here.id}`)?.getBoundingClientRect();
        setMenu({ base64: here.base64, x: rect?.left ?? 0, y: rect?.bottom ?? 0 });
      }
    },
    [c, rowIdPrefix, onOpenKey]
  );

  return (
    <div
      ref={scrollRef}
      className="flex-1 min-h-0 overflow-auto px-1 py-1"
      data-testid="redis-key-list"
    >
      <div
        role="tree"
        tabIndex={0}
        aria-multiselectable={true}
        aria-label={`Keys of db${c.database}`}
        aria-activedescendant={
          c.cursorId && cursorDrawn ? `${rowIdPrefix}-${c.cursorId}` : undefined
        }
        onKeyDown={onKeyDown}
        className="relative w-full text-sm"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualItems.map((virtual) => {
          const item = c.items[virtual.index];
          if (!item) return null;
          const [node] = toTreeNodes([
            sidebarRowOf(item, c.textOf, c.color, c.factOf, c.separator)
          ]);
          if (!node) return null;
          return (
            <div
              key={item.id}
              className="absolute left-0 right-0"
              style={{ top: virtual.start, height: virtual.size }}
            >
              <TreeItemComponent
                node={node}
                level={item.kind === 'status' ? 0 : item.depth}
                rowIdPrefix={rowIdPrefix}
                expandedIds={c.openGroups as Set<string>}
                onToggle={c.toggleGroup}
                // A click opens a key in the inspector, or a group, as on a row of the tree. Ctrl
                // or Cmd adds the key to the selection, and Shift selects a range.
                onClick={(event, id) => {
                  const mode = event.shiftKey
                    ? 'range'
                    : event.ctrlKey || event.metaKey
                      ? 'toggle'
                      : null;
                  if (mode && item.kind === 'key') c.selectKey(id, mode);
                  else {
                    c.select(id);
                    if (item.kind === 'key') onOpenKey?.();
                  }
                }}
                onContextMenu={(event, id) => {
                  event.preventDefault();
                  if (item.kind !== 'key') return;
                  c.setCursor(id);
                  // A key outside the selection becomes the selection, as in a file list.
                  if (!c.selectedKeys.includes(item.base64)) c.selectKey(id, 'only');
                  setMenu({ base64: item.base64, x: event.clientX, y: event.clientY });
                }}
                keyboardFocusedId={c.cursorId}
                // A key row's selection comes from the set, also for one key or none.
                {...(item.kind === 'key' ? { selected: c.selectedIds.has(item.id) } : {})}
                activeItemId={selectedId}
                setSize={positions.get(item.id)?.size}
                posInSet={positions.get(item.id)?.pos}
                styleOptions={{ stickyHeaders: false }}
              />
            </div>
          );
        })}
      </div>
      {/* The scan's progress and its end, heard as they change. */}
      <p className="sr-only" aria-live="polite">
        {c.line.text}
      </p>
      <Menu
        open={menu !== null}
        position={menu ? { x: menu.x, y: menu.y } : null}
        onClose={() => setMenu(null)}
        sections={menu ? keyMenuSections(c, menu.base64, () => setMenu(null)) : []}
      />
    </div>
  );
}
