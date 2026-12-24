/**
 * What a MongoDB value edit covers in each view: the element
 * the anchored editor's layer measures, found by the edit's path in the view's scroll container.
 */
import { attrValue } from '@renderer/results/grid/anchoredEditor/layerShapes';

/**
 * The table: a nested value edited from the expanded object's panel covers its node's row in the
 * panel open under its document (`data-expanded-for`, `data-node-path`); any other edit, and a node
 * whose panel is closed, covers the cell that carries the edit outline.
 */
export function findEditedTableCell(scroller: HTMLElement | null, path: string): Element | null {
  const nested = path.match(/^doc\[(\d+)\]\.(.+[.[].*)$/);
  const node = nested
    ? scroller?.querySelector(
        `[data-expanded-for="${nested[1]}"] [data-node-path="${attrValue(nested[2]!)}"]`
      )
    : null;
  return node ?? scroller?.querySelector('[role="rowgroup"] .tv-cell--editing') ?? null;
}

/** The tree: the value column (`data-tree-value`) of the row at the edit's path. */
export function findEditedTreeValue(scroller: HTMLElement | null, path: string): Element | null {
  return scroller?.querySelector(`[data-path="${attrValue(path)}"] [data-tree-value]`) ?? null;
}
