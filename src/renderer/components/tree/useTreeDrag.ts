/** A drag over the tree: which row or seam it marks, and what the drop commits. */
import {
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  PointerSensor,
  useSensor,
  useSensors
} from '@dnd-kit/core';
import { type DropVerdict, type DropZone, TREE_ROOT_DROP_ID } from '@renderer/components/dndShared';
import { useCallback, useMemo, useRef, useState } from 'react';
import { computeTreeDropZone } from './treeDnd';
import type { TreeNode } from './treeItem';

/** The callbacks are the ones of `TreeProps`, which says what each one means. */
export interface TreeDragOptions {
  nodes: TreeNode[];
  overrideDropZone: ((activeId: string, overId: string) => DropVerdict) | undefined;
  onRootReorder: ((orderedIds: string[]) => void) | undefined;
  onRootDragEnd: ((activeId: string, overId: string, zone?: DropZone) => void) | undefined;
}

export function useTreeDrag({
  nodes,
  overrideDropZone,
  onRootReorder,
  onRootDragEnd
}: TreeDragOptions) {
  const sortSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [dropLineInfo, setDropLineInfo] = useState<{
    id: string;
    position: 'before' | 'after';
  } | null>(null);
  const lastZoneRef = useRef<DropZone | 'none'>('on');

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(event.active.id as string);
    // Reset here: the release reads the zone off the ref, and a stale `'none'` would swallow the
    // next drop.
    lastZoneRef.current = 'on';
  }, []);

  const handleDragOver = useCallback(
    (event: DragOverEvent) => {
      const overId = (event.over?.id as string) ?? null;
      const activeId = event.active.id as string;
      if (!overId || overId === activeId) {
        setDragOverId(null);
        setDropLineInfo(null);
        return;
      }

      const overriddenZone = overrideDropZone?.(activeId, overId);
      // Refused: the row is not a destination, so nothing marks it as one and the drop below
      // has nothing to act on.
      if (overriddenZone === 'none') {
        lastZoneRef.current = 'none';
        setDragOverId(null);
        setDropLineInfo(null);
        return;
      }
      let zone: DropZone;
      if (overriddenZone) {
        zone = overriddenZone;
      } else {
        // Only sidebar folders (folder: prefix) get the "always on" drop behavior.
        // db: and connection: are tree nodes with children but not drop-into folders —
        // their copy-on-drop is handled by overrideDropZone from the Connections section.
        const isFolder = overId.startsWith('folder:');
        const isDraggingFolder = activeId.startsWith('folder:');
        zone = computeTreeDropZone(event, isFolder, isDraggingFolder);
      }

      lastZoneRef.current = zone;
      if (zone === 'on') {
        setDragOverId(overId);
        setDropLineInfo(null);
      } else {
        setDragOverId(null);
        setDropLineInfo({ id: overId, position: zone });
      }
    },
    [overrideDropZone]
  );

  const handleSortEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      const zone = lastZoneRef.current;
      setDragOverId(null);
      setActiveDragId(null);
      setDropLineInfo(null);
      if (!over || active.id === over.id) return;
      // The last row the pointer was over refused the drop. Nothing was drawn over it, so
      // nothing may happen on it either.
      if (zone === 'none') return;

      if (onRootDragEnd) {
        onRootDragEnd(active.id as string, over.id as string, zone);
        return;
      }

      if (!onRootReorder) return;
      const ids = nodes.map((n) => n.id);
      const oldIndex = ids.indexOf(active.id as string);
      const newIndex = ids.indexOf(over.id as string);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = [...ids];
      const [moved] = reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, moved!);
      onRootReorder(reordered);
    },
    [nodes, onRootReorder, onRootDragEnd]
  );

  /** Only for a drag that could land at root level. */
  const showRootDrop = useMemo(() => {
    if (!activeDragId) return false;
    if (nodes.some((n) => n.id === activeDragId)) return false;
    return overrideDropZone?.(activeDragId, TREE_ROOT_DROP_ID) !== 'none';
  }, [activeDragId, nodes, overrideDropZone]);

  return {
    sortSensors,
    activeDragId,
    dragOverId,
    dropLineInfo,
    showRootDrop,
    handleDragStart,
    handleDragOver,
    handleSortEnd
  };
}
