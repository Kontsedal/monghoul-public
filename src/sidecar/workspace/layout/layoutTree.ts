import type { LayoutNode, SplitPlacement } from '@shared/types';

/**
 * The layout is a tree of splits with panels at the leaves. These four functions are the whole
 * algebra over it: ask whether a panel is in it, add one, take one out, resize a row. They are
 * pure (no repository, no events, no `await`), so the tree arithmetic is testable on its own.
 */

/** Does the layout tree reference this panel? The split guard's predicate. */
export function layoutContainsPanel(node: LayoutNode, panelId: string): boolean {
  if (node.type === 'panel') return node.panelId === panelId;
  return node.children.some((child) => layoutContainsPanel(child, panelId));
}

/**
 * Replace `targetPanelId`'s leaf with a split holding it and `newPanelId`, evenly sized.
 *
 * A target that is not in the tree returns the tree unchanged, which is why callers check with
 * `layoutContainsPanel` FIRST: a silent no-op here would leave a panel row that no layout
 * references.
 */
export function insertSplit(
  node: LayoutNode,
  targetPanelId: string,
  newPanelId: string,
  direction: 'horizontal' | 'vertical',
  placement: SplitPlacement = 'after'
): LayoutNode {
  if (node.type === 'panel') {
    if (node.panelId !== targetPanelId) return node;
    const newNode: LayoutNode = { type: 'panel', panelId: newPanelId };
    return {
      type: 'split',
      direction,
      children: placement === 'before' ? [newNode, node] : [node, newNode],
      sizes: [50, 50]
    };
  }

  return {
    ...node,
    children: node.children.map((child) =>
      insertSplit(child, targetPanelId, newPanelId, direction, placement)
    )
  };
}

/**
 * Drop a panel's leaf, redistributing its size across its siblings in proportion and collapsing a
 * split left with a single child into that child.
 */
export function withoutPanel(node: LayoutNode, panelId: string): LayoutNode {
  if (node.type === 'panel') return node;

  const newChildren = node.children
    .filter((child) => !(child.type === 'panel' && child.panelId === panelId))
    .map((child) => withoutPanel(child, panelId));

  if (newChildren.length === 1) return newChildren[0]!;

  const totalOriginalSize = node.sizes.reduce((sum, s) => sum + s, 0);
  const removedIndices = node.children
    .map((child, i) => (child.type === 'panel' && child.panelId === panelId ? i : -1))
    .filter((i) => i >= 0);
  const remainingIndices = node.sizes.map((_, i) => i).filter((i) => !removedIndices.includes(i));
  const remainingSizeTotal = remainingIndices.reduce((sum, i) => sum + node.sizes[i]!, 0);
  const newSizes = remainingIndices.map(
    (i) => (node.sizes[i]! / remainingSizeTotal) * totalOriginalSize
  );

  return { ...node, children: newChildren, sizes: newSizes };
}

/**
 * Resize the split whose panel children are exactly `panelIds`, in order. **Mutates `node`** —
 * callers pass a copy.
 *
 * @returns whether such a split was found. It is false when the named panels are not siblings, so
 * a caller must not report a resize that did not happen.
 */
export function applySizes(node: LayoutNode, panelIds: string[], sizes: number[]): boolean {
  if (node.type === 'panel') return false;

  const childPanelIds = node.children
    .filter((c): c is { type: 'panel'; panelId: string } => c.type === 'panel')
    .map((c) => c.panelId);

  if (
    childPanelIds.length === panelIds.length &&
    childPanelIds.every((id, i) => id === panelIds[i])
  ) {
    node.sizes = sizes;
    return true;
  }

  return node.children.some((child) => applySizes(child, panelIds, sizes));
}
