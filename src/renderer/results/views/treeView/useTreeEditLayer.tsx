/**
 * The MongoDB tree's side of an open edit (the anchored editor): the way back to a hidden edit,
 * the focus back to the tree when the edit closes, and the anchored editor's layer.
 */
import { findEditedTreeValue } from '@renderer/results/components/edit/mongoEditAnchors';
import {
  type MongoEditApi,
  MongoEditLayer
} from '@renderer/results/components/edit/mongoEditLayer';
import { useMongoEditReveal } from '@renderer/results/components/edit/useMongoEditReveal';
import { useEditFocusReturn } from '@renderer/results/grid/anchoredEditor/useEditFocusReturn';
import type { TreeViewController } from '@renderer/results/views/treeView/treeView.types';
import type { Virtualizer } from '@tanstack/react-virtual';
import type React from 'react';
import { type RefObject, useRef } from 'react';

export function useTreeEditLayer({
  editLayer,
  isSmall,
  controller,
  virtualizer,
  containerRef,
  parentRef,
  setFocusedIndex
}: {
  editLayer: MongoEditApi | undefined;
  isSmall: boolean;
  controller: Pick<
    TreeViewController,
    'editingPath' | 'flatRows' | 'currentPage' | 'pageSize' | 'onPageChange'
  >;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  containerRef: RefObject<HTMLDivElement | null>;
  parentRef: RefObject<HTMLDivElement | null>;
  setFocusedIndex: React.Dispatch<React.SetStateAction<number>>;
}): React.ReactNode {
  const { editingPath, flatRows, currentPage, pageSize, onPageChange } = controller;
  const layerHostRef = useRef<HTMLDivElement>(null);
  // A key in the hidden layer brings the edited row back, on its page.
  const revealEdit = useMongoEditReveal({
    editingPath,
    indexOf: (path) => flatRows.findIndex((r) => r.path === path),
    rows: flatRows,
    virtualizer,
    scrollerRef: parentRef,
    findAnchor: findEditedTreeValue,
    currentPage,
    pageSize,
    onPageChange
  });
  // Enter and Escape in the field give the focus back to the tree, on the edited row.
  useEditFocusReturn(editingPath, (closed) => {
    const tree = containerRef.current;
    if (!tree) return;
    tree.focus({ preventScroll: true });
    const index = flatRows.findIndex((r) => r.path === closed);
    if (index >= 0) setFocusedIndex(index);
  });
  if (!editLayer) return null;
  return (
    <div
      ref={layerHostRef}
      data-edit-layer
      className="absolute inset-0 overflow-hidden pointer-events-none z-[12]"
    >
      <MongoEditLayer
        edit={editLayer}
        hostRef={layerHostRef}
        scrollerRef={parentRef}
        findAnchor={findEditedTreeValue}
        isSmall={isSmall}
        onReveal={revealEdit}
        alignNumbers={false}
      />
    </div>
  );
}
