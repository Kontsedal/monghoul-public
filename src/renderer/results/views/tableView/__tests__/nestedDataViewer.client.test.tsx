import {
  type ReferenceLinks,
  ReferenceLinksContext
} from '@renderer/results/components/references/referenceLinks';
import {
  NestedDataViewer,
  segmentsKey,
  TreeNode
} from '@renderer/results/views/tableView/nestedDataViewer';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { fakeResultActions } from '@tests/helpers/client/fakeResultActions';
import { describe, expect, it, vi } from 'vitest';

describe('TreeNode', () => {
  it('renders a leaf as "name: value"', () => {
    const { container } = render(<TreeNode name="age" value={30} level={0} />);
    expect(screen.getByText('age:')).toBeInTheDocument();
    expect(container.textContent).toContain('30');
  });

  it('expands a complex node on click to reveal children', () => {
    // level > 1 starts collapsed
    render(<TreeNode name="obj" value={{ inner: 1 }} level={2} />);
    expect(screen.queryByText('inner:')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('obj:'));
    expect(screen.getByText('inner:')).toBeInTheDocument();
  });

  it('fires onEditValue when a leaf is double-clicked', () => {
    const onEditValue = vi.fn();
    render(<TreeNode name="age" value={30} level={0} onEditValue={onEditValue} />);
    fireEvent.doubleClick(screen.getByText('age:'));
    expect(onEditValue).toHaveBeenCalledWith('age', 30);
  });
});

describe('NestedDataViewer', () => {
  it('renders the field as the root of the tree', () => {
    render(<NestedDataViewer value={{ inner: 1 }} field="root" />);
    // level-0 root is expanded → its child is visible
    expect(screen.getByText('root:')).toBeInTheDocument();
    expect(screen.getByText('inner:')).toBeInTheDocument();
  });

  it('fires onClose when the close button is clicked', () => {
    const onClose = vi.fn();
    render(<NestedDataViewer value={{ inner: 1 }} field="root" onClose={onClose} />);
    fireEvent.click(screen.getByTitle('Close preview'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/**
 * `TreeNode` renders one row of a nested value and computes the **path** to it, which is the
 * string every action in the menu below is aimed at: edit that field, filter on it, unset it,
 * copy it. A wrong path does not fail. It edits a field that is not the one under the cursor, or
 * writes `$unset` against a key that does not exist.
 *
 * Two handlers matter for reasons that are not obvious from the code: the hover reports the path
 * so the breadcrumb can follow the pointer down a deep document, and the right-click
 * `stopPropagation`s because the table ROW underneath has its own context menu. Without it a
 * right-click inside the expanded viewer opens two.
 */
describe('TreeNode — the path it computes', () => {
  it('joins a child onto its parent with a dot', () => {
    const onBreadcrumbChange = vi.fn();
    render(
      <TreeNode
        name="address"
        value={{ city: 'Berlin' }}
        level={0}
        onBreadcrumbChange={onBreadcrumbChange}
      />
    );

    fireEvent.mouseEnter(screen.getByText('city:'));

    expect(onBreadcrumbChange).toHaveBeenCalledWith('address.city');
  });

  it('indexes an array child by position rather than by key', () => {
    // `[0]` rather than `0`, so the path is valid where it is used — a dotted `tags.0` is a
    // different thing to Mongo than `tags[0]` is to the editor this path is handed to.
    const onBreadcrumbChange = vi.fn();
    render(
      <TreeNode name="tags" value={['a', 'b']} level={0} onBreadcrumbChange={onBreadcrumbChange} />
    );

    fireEvent.mouseEnter(screen.getByText('[1]:'));

    expect(onBreadcrumbChange).toHaveBeenCalledWith('tags.[1]');
  });

  it('reports its own name at the root, with nothing to prefix', () => {
    const onBreadcrumbChange = vi.fn();
    render(<TreeNode name="age" value={30} level={0} onBreadcrumbChange={onBreadcrumbChange} />);

    fireEvent.mouseEnter(screen.getByText('age:'));

    expect(onBreadcrumbChange).toHaveBeenCalledWith('age');
  });

  it('carries the path three levels down', () => {
    const onBreadcrumbChange = vi.fn();
    render(
      <TreeNode
        name="a"
        value={{ b: { c: 1 } }}
        level={0}
        onBreadcrumbChange={onBreadcrumbChange}
      />
    );
    // Levels 0 and 1 start expanded (`level <= 1`), so `c` is already on screen — clicking `b:`
    // here would collapse it instead of opening it.
    fireEvent.mouseEnter(screen.getByText('c:'));

    expect(onBreadcrumbChange).toHaveBeenCalledWith('a.b.c');
  });
});

describe('TreeNode — right-clicking a row', () => {
  it('forwards the path and the value', () => {
    const onNodeContextMenu = vi.fn();
    render(
      <TreeNode
        name="address"
        value={{ city: 'Berlin' }}
        level={0}
        onNodeContextMenu={onNodeContextMenu}
      />
    );

    fireEvent.contextMenu(screen.getByText('city:'));

    expect(onNodeContextMenu).toHaveBeenCalledWith(expect.anything(), 'address.city', 'Berlin');
  });

  it('suppresses the browser menu and the row underneath', () => {
    // Both calls. The expanded viewer sits inside a table row that has its own context menu, so
    // without `stopPropagation` a right-click here opens the row's menu as well as this one.
    const outer = vi.fn();
    const { container } = render(
      <div onContextMenu={outer}>
        <TreeNode name="age" value={30} level={0} onNodeContextMenu={vi.fn()} />
      </div>
    );

    const notCancelled = fireEvent.contextMenu(within(container).getByText('age:'));

    expect(notCancelled).toBe(false);
    expect(outer).not.toHaveBeenCalled();
  });

  it('still suppresses them with no handler to forward to', () => {
    // `onNodeContextMenu?.(…)` is optional, but the preventDefault above it is not — a row with
    // no menu of its own must not fall through to the browser's.
    render(<TreeNode name="age" value={30} level={0} />);

    expect(fireEvent.contextMenu(screen.getByText('age:'))).toBe(false);
  });
});

describe('TreeNode — editing and expanding', () => {
  it('does not offer to edit a complex value on a double click', () => {
    // A double click edits a LEAF. An object has no single value to type into, so the gesture
    // has to do nothing rather than open an editor on `[object Object]`.
    const onEditValue = vi.fn();
    render(
      <TreeNode name="address" value={{ city: 'Berlin' }} level={0} onEditValue={onEditValue} />
    );

    fireEvent.doubleClick(screen.getByText('address:'));

    expect(onEditValue).not.toHaveBeenCalled();
  });

  it('treats an Extended JSON wrapper as a leaf, not as an object', () => {
    // `{ $oid: … }` is an object in JavaScript and a scalar to a user. Without the
    // `isExtendedJSONType` check it would render as an expandable node with a `$oid` child, and
    // double-clicking it would do nothing.
    const onEditValue = vi.fn();
    render(
      <TreeNode
        name="_id"
        value={{ $oid: '507f1f77bcf86cd799439011' }}
        level={0}
        onEditValue={onEditValue}
      />
    );

    fireEvent.doubleClick(screen.getByText('_id:'));

    expect(onEditValue).toHaveBeenCalledWith('_id', { $oid: '507f1f77bcf86cd799439011' });
    expect(screen.queryByText('$oid:')).not.toBeInTheDocument();
  });

  it('is a real button when the row does something', () => {
    // A `<button>` is reachable and activatable from the keyboard, so expanding a nested object is
    // not mouse-only.
    render(<TreeNode name="obj" value={{ inner: 1 }} level={2} />);

    expect(screen.getByRole('button', { name: /obj:/ })).toBeInTheDocument();
  });

  it('is not a button when the row does nothing', () => {
    // A leaf with no `onEditValue` has no action, and a focusable control that does nothing is
    // worse than plain text — it is a tab stop that leads nowhere.
    render(<TreeNode name="age" value={30} level={0} />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('caps a large array and reveals the rest on request', () => {
    // 50 at a time. A document holding a few thousand array entries would otherwise render them
    // all into the expanded panel at once.
    render(<TreeNode name="items" value={Array.from({ length: 60 }, (_, i) => i)} level={0} />);
    expect(screen.getByText('[49]:')).toBeInTheDocument();
    expect(screen.queryByText('[50]:')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /more of/i }));

    expect(screen.getByText('[50]:')).toBeInTheDocument();
  });

  it('does not offer Show more when everything already fits', () => {
    render(<TreeNode name="items" value={[1, 2, 3]} level={0} />);

    expect(screen.queryByRole('button', { name: /more of/i })).not.toBeInTheDocument();
  });
});

/**
 * The menu `NestedDataViewer` builds for a right-clicked field runs the result actions
 * (`resultViewer.actions.ts`): the viewer captures the target (its row, its field) and draws the
 * rows the actions give it. The rules behind each row are the actions' own cases; these pin what
 * the viewer hands them: the path, the key, the row and the document.
 *
 * **How the viewer is wired, which the paths depend on.** `TableView` expands one CELL: `field` is
 * that column's name, `value` is the cell's value, and `document` is the whole row. So the root
 * node is named after the column and every path below it reads `column.child`. An `address` cell
 * holding `{ city }` produces `address.city`, which is exactly the path a Mongo update needs.
 */
const ADDRESS = { city: 'Berlin', zip: '10115' };
const DOC = { _id: { $oid: '507f1f77bcf86cd799439011' }, name: 'Ada', address: ADDRESS };
const DOC_WITHOUT_ID = { name: 'Ada', address: ADDRESS };

function openOn(
  rowLabel: string,
  options: {
    document?: Record<string, unknown>;
    rowIndex?: number;
    fake?: Parameters<typeof fakeResultActions>[0];
  } = {}
) {
  const document = 'document' in options ? options.document : DOC;
  const rowIndex = 'rowIndex' in options ? options.rowIndex : 2;
  // The result holds the document at its position, so the dispatch finds it there.
  const value: unknown[] = [];
  if (document && rowIndex !== undefined) value[rowIndex] = document;
  const fake = fakeResultActions({ value, ...options.fake });
  const view = render(
    <NestedDataViewer
      value={ADDRESS}
      field="address"
      {...(document ? { document } : {})}
      {...(rowIndex !== undefined ? { rowIndex } : {})}
      resultActions={fake.actions}
      resultGeneration="op-1"
    />
  );
  fireEvent.contextMenu(screen.getByText(rowLabel));
  return { ...fake, view };
}

const items = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((el) => el.textContent);
const item = (label: string) => within(screen.getByRole('menu')).getByText(label);
const clickItem = (label: string) => fireEvent.click(item(label));
const openSubmenu = () => {
  fireEvent.mouseEnter(item('Unset Field'));
  return screen.getAllByRole('menu')[1]!;
};

describe('NestedDataViewer — what the menu offers', () => {
  it('offers Edit Value for a leaf of a row', () => {
    openOn('city:');
    expect(items(screen.getByRole('menu'))).toContain('Edit Value');
  });

  it("shows Edit Value disabled with the editor's reason", () => {
    openOn('city:', { fake: { editRefusal: () => 'This result cannot be edited' } });
    const row = item('Edit Value').closest('[role="menuitem"]')!;
    expect(row).toHaveAttribute('aria-disabled', 'true');
  });

  it('offers Edit Field in New Tab for a complex value instead of Edit Value', () => {
    openOn('address:');
    expect(items(screen.getByRole('menu'))).toContain('Edit Field in New Tab');
    expect(items(screen.getByRole('menu'))).not.toContain('Edit Value');
  });

  it('offers both unset scopes as a submenu', () => {
    openOn('city:');
    expect(items(openSubmenu())).toEqual(['This Document', 'All Documents']);
  });

  it("offers the row's rows only once the row index is known", () => {
    openOn('city:');
    expect(items(screen.getByRole('menu'))).toContain('Clone Document');

    cleanup();
    openOn('city:', { rowIndex: undefined });
    const menu = items(screen.getByRole('menu'));
    expect(menu).not.toContain('Clone Document');
    expect(menu).not.toContain('Edit Value');
    expect(menu).toEqual(['Copy Value', 'Copy Key', 'Copy Path']);
  });

  it('allows clone and insert without an _id; edit and delete show the reason', () => {
    openOn('city:', { document: DOC_WITHOUT_ID });
    for (const label of ['Clone Document', 'Insert Document']) {
      expect(item(label).closest('[role="menuitem"]')).not.toHaveAttribute('aria-disabled', 'true');
    }
    for (const label of ['Edit Document', 'Delete Document']) {
      expect(item(label).closest('[role="menuitem"]')).toHaveAttribute('aria-disabled', 'true');
    }
  });

  it('a result that is not stored documents shows no write rows', () => {
    openOn('city:', { fake: { offersWrites: false } });
    expect(items(screen.getByRole('menu'))).toEqual([
      'Filter by This Value',
      'Copy Value',
      'Copy Key',
      'Copy Path',
      'Copy Document'
    ]);
  });

  it('offers Copy Document only when there is a document behind the value', () => {
    openOn('city:');
    expect(items(screen.getByRole('menu'))).toContain('Copy Document');
    cleanup();
    openOn('city:', { document: undefined, rowIndex: undefined });
    expect(items(screen.getByRole('menu'))).not.toContain('Copy Document');
  });

  it('closes an open menu when a new result lands', () => {
    const { view, actions } = openOn('city:');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    view.rerender(
      <NestedDataViewer
        value={ADDRESS}
        field="address"
        document={DOC}
        rowIndex={2}
        resultActions={actions}
        resultGeneration="op-2"
      />
    );
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('NestedDataViewer — what the menu items do', () => {
  it('prefixes the edit path with the row, so the write knows which document', () => {
    const { handlers } = openOn('city:');
    clickItem('Edit Value');
    expect(handlers.handleValueEdit).toHaveBeenCalledWith('doc[2].address.city', 'Berlin');
  });

  it('hands filtering the raw path, not the prefixed one', () => {
    const { handlers } = openOn('city:');
    clickItem('Filter by This Value');
    expect(handlers.handleFilterByValue).toHaveBeenCalledWith('address.city', 'Berlin');
  });

  it('unsets one document by document and path', () => {
    const { handlers } = openOn('city:');
    fireEvent.click(within(openSubmenu()).getByText('This Document'));
    expect(handlers.handleUnsetField).toHaveBeenCalledWith(DOC, 'address.city');
  });

  it('unsets across all documents by path alone', () => {
    const { handlers } = openOn('city:');
    fireEvent.click(within(openSubmenu()).getByText('All Documents'));
    expect(handlers.handleUnsetFieldAll).toHaveBeenCalledWith('address.city');
  });

  it('hands a complex value to the field editor unchanged', () => {
    const { handlers } = openOn('address:');
    clickItem('Edit Field in New Tab');
    expect(handlers.handleEditField).toHaveBeenCalledWith(DOC, 'address', ADDRESS);
  });

  it('passes the row index and the whole document to each document action', () => {
    const { handlers } = openOn('city:');
    clickItem('Clone Document');
    expect(handlers.handleCloneDocument).toHaveBeenCalledWith(2, DOC);
    fireEvent.contextMenu(screen.getByText('city:'));
    clickItem('Delete Document');
    expect(handlers.handleDeleteDocument).toHaveBeenCalledWith(2, DOC);
    fireEvent.contextMenu(screen.getByText('city:'));
    clickItem('Insert Document');
    expect(handlers.handleInsertDocument).toHaveBeenCalledWith(2, DOC);
    fireEvent.contextMenu(screen.getByText('city:'));
    clickItem('Edit Document');
    expect(handlers.handleEditDocument).toHaveBeenCalledWith(2, DOC);
  });
});

describe('NestedDataViewer — the copy items', () => {
  it('copies a scalar as its raw value, not as JSON', () => {
    const { copies } = openOn('city:');
    clickItem('Copy Value');
    expect(copies).toEqual([{ text: 'Berlin', success: 'Value copied to clipboard' }]);
  });

  it('copies an object as indented Extended JSON', () => {
    const { copies } = openOn('address:');
    clickItem('Copy Value');
    expect(copies[0]!.text).toBe(JSON.stringify(ADDRESS, null, 2));
  });

  it('copies just the key of a nested field, and a top-level key unchanged', () => {
    const { copies } = openOn('city:');
    clickItem('Copy Key');
    fireEvent.contextMenu(screen.getByText('address:'));
    clickItem('Copy Key');
    expect(copies.map((copy) => copy.text)).toEqual(['city', 'address']);
  });

  it('copies the full dotted path', () => {
    const { copies } = openOn('city:');
    clickItem('Copy Path');
    expect(copies).toEqual([{ text: 'address.city', success: 'Path copied to clipboard' }]);
  });

  it('copies the whole document as indented JSON, not the cell', () => {
    const { copies } = openOn('city:');
    clickItem('Copy Document');
    expect(copies[0]!.text).toBe(JSON.stringify(DOC, null, 2));
  });
});

describe('NestedDataViewer — the breadcrumb', () => {
  const ADDRESS = { city: 'Berlin', geo: { lat: 52 } };

  it('starts at the field the viewer was opened on', () => {
    render(<NestedDataViewer value={ADDRESS} field="address" />);

    // The header's trail, not the tree row: the tree row reads `address:` with a colon.
    expect(screen.getByText('address', { selector: 'div' })).toBeInTheDocument();
  });

  it('follows the pointer down into a nested value', () => {
    // Split on dots into segments, so a deep document tells you where you are while you move
    // through it — the reason `TreeNode` reports its path on hover at all.
    render(<NestedDataViewer value={ADDRESS} field="address" />);

    fireEvent.mouseEnter(screen.getByText('lat:'));

    for (const segment of ['address', 'geo', 'lat']) {
      expect(screen.getByText(segment, { selector: 'div' })).toBeInTheDocument();
    }
  });
});

describe('NestedDataViewer — a reference inside the expanded object', () => {
  const PRODUCT = { $oid: '66a1c40de4b0a9f3d1c40d07' };

  function withLinks() {
    const follow = vi.fn<ReferenceLinks['follow']>();
    render(
      <ReferenceLinksContext.Provider
        value={{ targets: new Map([['items.productId', 'products']]), follow }}
      >
        <NestedDataViewer
          value={[{ productId: PRODUCT, qty: 2 }]}
          field="items"
          resultActions={fakeResultActions().actions}
        />
      </ReferenceLinksContext.Provider>
    );
    return { follow };
  }

  it("carries the result's link, by the map's path", () => {
    const { follow } = withLinks();
    const links = screen.getAllByRole('button', { name: 'Show the referenced product' });
    expect(links).toHaveLength(1);
    fireEvent.click(links[0]!);
    expect(follow).toHaveBeenCalledWith(
      'items.productId',
      PRODUCT,
      expect.any(Object),
      false,
      links[0]
    );
  });

  it('offers Show Referenced Document on the reference, first', () => {
    const { follow } = withLinks();
    fireEvent.contextMenu(screen.getByText('productId:'));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items[0]).toHaveTextContent('Show Referenced Document');
    fireEvent.click(items[0]!);
    expect(follow).toHaveBeenCalledWith('items.productId', PRODUCT, expect.any(Object), false);

    fireEvent.contextMenu(screen.getByText('qty:'));
    expect(within(screen.getByRole('menu')).queryByText('Show Referenced Document')).toBeNull();
  });
});

describe("a SQL value's node edit and menu", () => {
  const VALUE = { 'a.b': { '[0]': 1 }, items: [{ sku: 'x' }] };

  it('a double-click on a leaf gives its segments, also for a key with a dot or a bracket', () => {
    const onEditNode = vi.fn();
    const onEditValue = vi.fn();
    render(
      <NestedDataViewer
        value={VALUE}
        field="doc"
        onEditNode={onEditNode}
        onEditValue={onEditValue}
      />
    );
    // The first two levels open by themselves: `a.b`'s key `[0]` comes before `items`' item.
    fireEvent.doubleClick(screen.getAllByText('[0]:')[0] as HTMLElement);
    expect(onEditNode).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'doc.a.b.[0]',
        segments: ['a.b', '[0]'],
        key: '[0]',
        value: 1
      })
    );
    fireEvent.click(screen.getAllByText('[0]:')[1] as HTMLElement);
    fireEvent.doubleClick(screen.getByText('sku:'));
    expect(onEditNode).toHaveBeenLastCalledWith(
      expect.objectContaining({ segments: ['items', 0, 'sku'], value: 'x', complex: false })
    );
    // onEditNode wins: MongoDB's call does not come too.
    expect(onEditValue).not.toHaveBeenCalled();
  });

  it('a node menu takes the place of the result actions, with the node', () => {
    const sections = vi.fn(() => [
      { id: 'edit', items: [{ id: 'edit-value', label: 'Edit Value', run: vi.fn() }] }
    ]);
    render(<NestedDataViewer value={VALUE} field="doc" nodeMenu={{ sections } as never} />);
    fireEvent.contextMenu(screen.getByText('a.b:'));
    expect(sections).toHaveBeenCalledWith(
      expect.objectContaining({ segments: ['a.b'], key: 'a.b', complex: true })
    );
    expect(screen.getByText('Edit Value')).toBeInTheDocument();
  });

  it('the node under edit carries the outline; an empty title leaves the leaf with none', () => {
    const { container } = render(
      <NestedDataViewer
        value={{ x: 1, y: 2 }}
        field="doc"
        onEditNode={vi.fn()}
        editingKey={segmentsKey(['y'])}
        editTitle=""
      />
    );
    const editing = container.querySelectorAll('.tv-nested-row--editing');
    expect(editing).toHaveLength(1);
    expect(editing[0]).toHaveTextContent('y:');
    expect(screen.getByText('x:').closest('button')?.getAttribute('title')).toBeNull();
  });
});
