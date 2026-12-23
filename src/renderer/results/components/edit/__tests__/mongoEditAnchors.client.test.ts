import {
  findEditedTableCell,
  findEditedTreeValue
} from '@renderer/results/components/edit/mongoEditAnchors';
import { describe, expect, it } from 'vitest';

/**
 * What a MongoDB edit covers: the table's cell or the node's row in the open panel, and the tree
 * row's value column.
 */

function tableDom(): HTMLElement {
  const scroller = document.createElement('div');
  scroller.innerHTML = `
    <div role="rowgroup">
      <div class="tv-cell tv-cell--editing" data-column="shipping" id="cell"></div>
      <div data-expanded-for="3">
        <div data-node-path="shipping.city" id="node"></div>
      </div>
    </div>`;
  return scroller;
}

describe('findEditedTableCell', () => {
  it('a top-level value covers its cell', () => {
    expect(findEditedTableCell(tableDom(), 'doc[3].shipping')?.id).toBe('cell');
  });

  it("a nested value covers its node in its document's open panel", () => {
    expect(findEditedTableCell(tableDom(), 'doc[3].shipping.city')?.id).toBe('node');
  });

  it("a node whose panel is closed, or another document's, covers the cell", () => {
    expect(findEditedTableCell(tableDom(), 'doc[2].shipping.city')?.id).toBe('cell');
    expect(findEditedTableCell(tableDom(), 'doc[3].shipping.zip')?.id).toBe('cell');
    expect(findEditedTableCell(null, 'doc[3].shipping')).toBeNull();
  });
});

describe('findEditedTreeValue', () => {
  it('covers the value column of the row at the path', () => {
    const scroller = document.createElement('div');
    scroller.innerHTML = `
      <div data-path="doc[1].name"><div>key</div><div data-tree-value id="value"></div></div>`;
    expect(findEditedTreeValue(scroller, 'doc[1].name')?.id).toBe('value');
    expect(findEditedTreeValue(scroller, 'doc[1].other')).toBeNull();
  });
});
