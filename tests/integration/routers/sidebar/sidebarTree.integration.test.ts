import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { addConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * `sidebarTree.getBySection` projects the stored nodes over the items of the section (connections,
 * favorite queries or pinned collections) and writes nothing. It leaves out a node whose item is
 * gone and a second node of one item, and adds a placeholder for an item with no node. A move of a
 * placeholder stores its node. Those rules are what the tests below drive, with the CRUD around
 * them.
 */
describe('sidebarTree router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('sidebar-tree');
  });

  afterEach(() => app.cleanup());

  const favorites = { section: 'favorites' } as const;
  const connections = { section: 'connections' } as const;

  async function addFavorite(name: string) {
    return app.caller.favoriteQueries.add({ name, code: "db.collection('x').find({})" });
  }

  describe('getBySection projection', () => {
    it('returns an empty tree when the section has no items', async () => {
      expect(await app.caller.sidebarTree.getBySection(favorites)).toEqual([]);
    });

    it('shows a placeholder for an item that has no node', async () => {
      // A favorite row with no node, as a v1 store can hold: the add would store one.
      const fav = await addFavorite('Q1');
      app.sqlite.query('DELETE FROM sidebar_tree_nodes').run();

      const nodes = await app.caller.sidebarTree.getBySection(favorites);

      expect(nodes.length).toBe(1);
      expect(nodes[0]!.id).toBe(`item:favorites:${fav.id}`);
      expect(nodes[0]!.itemId).toBe(fav.id);
      expect(nodes[0]!.nodeType).toBe('favorite_query');
      expect(nodes[0]!.parentId).toBeNull();
    });

    it('uses the node type matching the section', async () => {
      seedConnection(app, { name: 'conn-a', uri: 'mongodb://localhost:27025' });

      const nodes = await app.caller.sidebarTree.getBySection(connections);

      expect(nodes[0]!.nodeType).toBe('connection');
    });

    it('orders placeholders by the connections order, not by ID', async () => {
      const ids = ['x', 'y', 'z'].map((name) => seedConnection(app, { name, uri: 'mongodb://h' }));
      // The middle ID first, then the lowest, then the highest: neither ID order.
      const [low, mid, high] = [...ids].sort() as [string, string, string];
      for (const [id, order] of [
        [mid, 0],
        [low, 1],
        [high, 2]
      ] as const) {
        app.sqlite.query('UPDATE connections SET sort_order = ? WHERE id = ?').run(order, id);
      }

      const shown = (await app.caller.sidebarTree.getBySection(connections))
        .sort((p, q) => p.sortOrder - q.sortOrder)
        .map((n) => n.itemId);

      expect(shown).toEqual([mid, low, high]);
    });

    it('gives the same placeholder on a second read', async () => {
      seedConnection(app, { name: 'raw', uri: 'mongodb://h' });

      const first = await app.caller.sidebarTree.getBySection(connections);
      const second = await app.caller.sidebarTree.getBySection(connections);

      expect(second.length).toBe(first.length);
      expect(second[0]!.id).toBe(first[0]!.id);
    });

    it('leaves out the node of a deleted item', async () => {
      const fav = await addFavorite('Q1');
      // The row goes and its node stays, as in a v1 store (the remove would take both).
      app.sqlite.query('DELETE FROM favorite_queries WHERE id = ?').run(fav.id);

      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      expect(nodes.some((n) => n.itemId === fav.id)).toBe(false);
    });

    it('keeps folders while it leaves out orphan item nodes', async () => {
      const fav = await addFavorite('Q1');
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Keep Me'
      });
      app.sqlite.query('DELETE FROM favorite_queries WHERE id = ?').run(fav.id);

      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      // A folder has no itemId, so the orphan sweep must not mistake it for a dead item node.
      expect(nodes.map((n) => n.id)).toEqual([folder.id]);
    });

    it('shows one node of an item with two, and the read writes nothing', async () => {
      // The add stores the favorite's node.
      const fav = await addFavorite('Q1');
      const original = (await app.caller.sidebarTree.getBySection(favorites))[0]!;
      expect(original.id.startsWith('item:')).toBe(false);

      // Forge a second node for the same item, bypassing addItemNode's dedupe guard.
      app.sqlite
        .query(
          `INSERT INTO sidebar_tree_nodes (id, section, node_type, parent_id, sort_order, name, is_collapsed, item_id, created_at)
           VALUES (?, 'favorites', 'favorite_query', NULL, 99, NULL, 0, ?, ?)`
        )
        // created_at is a drizzle `timestamp` column — whole seconds, not milliseconds.
        .run('forged-duplicate', fav.id, Math.floor(Date.now() / 1000));

      const repaired = await app.caller.sidebarTree.getBySection(favorites);

      expect(repaired.length).toBe(1);
      // The first node by sortOrder wins; the later duplicate is left out of the read.
      expect(repaired[0]!.id).toBe(original.id);
      // The read wrote nothing: both rows are still stored.
      expect(
        app.sqlite
          .query("SELECT count(*) AS n FROM sidebar_tree_nodes WHERE section = 'favorites'")
          .get()
      ).toEqual({ n: 2 });
    });

    it('keeps sections independent', async () => {
      await addFavorite('Q1');
      seedConnection(app, { name: 'conn-a', uri: 'mongodb://localhost:27025' });

      const favNodes = await app.caller.sidebarTree.getBySection(favorites);
      const connNodes = await app.caller.sidebarTree.getBySection(connections);

      expect(favNodes.length).toBe(1);
      expect(connNodes.length).toBe(1);
      expect(favNodes[0]!.id).not.toBe(connNodes[0]!.id);
    });

    it('concurrent reads of one section give the same tree', async () => {
      await addFavorite('Q1');
      await addFavorite('Q2');

      // v1 held a per-section lock so two reads could not both insert a node. A read writes
      // nothing now, so concurrent reads cannot add a duplicate.
      const results = await Promise.all([
        app.caller.sidebarTree.getBySection(favorites),
        app.caller.sidebarTree.getBySection(favorites),
        app.caller.sidebarTree.getBySection(favorites)
      ]);

      for (const nodes of results) {
        expect(nodes.length).toBe(2);
      }
      const finalNodes = await app.caller.sidebarTree.getBySection(favorites);
      expect(finalNodes.length).toBe(2);
      expect(new Set(finalNodes.map((n) => n.itemId)).size).toBe(2);
    });
  });

  describe('createFolder', () => {
    it('creates a root folder', async () => {
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Root Folder'
      });

      expect(folder.nodeType).toBe('folder');
      expect(folder.name).toBe('Root Folder');
      expect(folder.parentId).toBeNull();
      expect(folder.itemId).toBeNull();
    });

    it('nests a folder under a parent', async () => {
      const parent = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Parent'
      });
      const child = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Child',
        parentId: parent.id
      });

      expect(child.parentId).toBe(parent.id);
    });

    it('numbers sortOrder per parent, not per section', async () => {
      const parent = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Parent'
      });
      const rootSecond = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Root 2'
      });
      const nested = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Nested',
        parentId: parent.id
      });

      expect(parent.sortOrder).toBe(0);
      expect(rootSecond.sortOrder).toBe(1);
      // First child of `parent` — a fresh counter, not 2.
      expect(nested.sortOrder).toBe(0);
    });

    it('rejects an empty name', async () => {
      await rejection(app.caller.sidebarTree.createFolder({ section: 'favorites', name: '' }));
    });
  });

  describe('renameFolder / toggleCollapsed', () => {
    it('renames a folder', async () => {
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Before'
      });

      await app.caller.sidebarTree.renameFolder({ id: folder.id, name: 'After' });

      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      expect(nodes.find((n) => n.id === folder.id)?.name).toBe('After');
    });

    it('persists the collapsed flag', async () => {
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'F'
      });

      await app.caller.sidebarTree.toggleCollapsed({ id: folder.id, collapsed: true });
      let nodes = await app.caller.sidebarTree.getBySection(favorites);
      expect(nodes.find((n) => n.id === folder.id)?.isCollapsed).toBe(true);

      await app.caller.sidebarTree.toggleCollapsed({ id: folder.id, collapsed: false });
      nodes = await app.caller.sidebarTree.getBySection(favorites);
      expect(nodes.find((n) => n.id === folder.id)?.isCollapsed).toBe(false);
    });
  });

  describe('removeNode', () => {
    it('re-parents children to the root instead of cascading them away', async () => {
      const parent = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Parent'
      });
      const child = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Child',
        parentId: parent.id
      });

      await app.caller.sidebarTree.removeNode({ id: parent.id });

      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      // The table cascades on parent_id, so deleting a folder would take its subtree — and any
      // item nodes in it — with it. The repository re-parents first to prevent that.
      const survivor = nodes.find((n) => n.id === child.id);
      expect(survivor).toBeDefined();
      expect(survivor!.parentId).toBeNull();
    });

    it('does not delete the underlying item when its node is removed', async () => {
      const fav = await addFavorite('Q1');
      const nodes = await app.caller.sidebarTree.getBySection(favorites);

      await app.caller.sidebarTree.removeNode({ id: nodes[0]!.id });

      const stillThere = await app.caller.favoriteQueries.getAll();
      expect(stillThere.some((f) => f.id === fav.id)).toBe(true);
    });

    it('shows the item again on the next read, because the item still exists', async () => {
      await addFavorite('Q1');
      const nodes = await app.caller.sidebarTree.getBySection(favorites);

      await app.caller.sidebarTree.removeNode({ id: nodes[0]!.id });

      const resynced = await app.caller.sidebarTree.getBySection(favorites);
      expect(resynced.length).toBe(1);
    });
  });

  describe('moveNode', () => {
    it('moves a node under a folder and applies the sibling order atomically', async () => {
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Folder'
      });
      const a = await addFavorite('A');
      const b = await addFavorite('B');
      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      const nodeA = nodes.find((n) => n.itemId === a.id)!;
      const nodeB = nodes.find((n) => n.itemId === b.id)!;

      await app.caller.sidebarTree.moveNode({
        id: nodeA.id,
        parentId: folder.id,
        siblingIds: [nodeA.id]
      });
      await app.caller.sidebarTree.moveNode({
        id: nodeB.id,
        parentId: folder.id,
        siblingIds: [nodeB.id, nodeA.id]
      });

      const after = await app.caller.sidebarTree.getBySection(favorites);
      const children = after
        .filter((n) => n.parentId === folder.id)
        .sort((x, y) => x.sortOrder - y.sortOrder);
      expect(children.map((n) => n.itemId)).toEqual([b.id, a.id]);
    });

    it('moves a node back to the root', async () => {
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Folder'
      });
      const fav = await addFavorite('A');
      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      const node = nodes.find((n) => n.itemId === fav.id)!;

      await app.caller.sidebarTree.moveNode({
        id: node.id,
        parentId: folder.id,
        siblingIds: [node.id]
      });
      await app.caller.sidebarTree.moveNode({ id: node.id, parentId: null, siblingIds: [node.id] });

      const after = await app.caller.sidebarTree.getBySection(favorites);
      // The first move stored the placeholder's node under a new ID; find it by its item.
      expect(after.find((n) => n.itemId === fav.id)!.parentId).toBeNull();
    });

    it('gives concurrent moves distinct sortOrders', async () => {
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Folder'
      });
      const a = await addFavorite('A');
      const b = await addFavorite('B');
      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      const nodeA = nodes.find((n) => n.itemId === a.id)!;
      const nodeB = nodes.find((n) => n.itemId === b.id)!;

      // The move and its reorder are one transaction precisely so two quick drops cannot
      // interleave into a shared sortOrder.
      await Promise.all([
        app.caller.sidebarTree.moveNode({
          id: nodeA.id,
          parentId: folder.id,
          siblingIds: [nodeA.id, nodeB.id]
        }),
        app.caller.sidebarTree.moveNode({
          id: nodeB.id,
          parentId: folder.id,
          siblingIds: [nodeA.id, nodeB.id]
        })
      ]);

      const after = await app.caller.sidebarTree.getBySection(favorites);
      const children = after.filter((n) => n.parentId === folder.id);
      expect(children.length).toBe(2);
      expect(new Set(children.map((n) => n.sortOrder)).size).toBe(2);
    });
  });

  describe('moveNode — the cycle guard', () => {
    /**
     * The tree is a parent-pointer structure the renderer WALKS, so a cycle is not cosmetic:
     * A→B→A leaves both nodes in the section with neither reachable from the root, the branch
     * disappears from the sidebar, and the drag layer's ancestor walk spins forever over it.
     * The client checked this before offering the drop; it was the only thing that did, so a
     * second window or an MCP client could write the cycle anyway (fixed 2026-08-19).
     */
    it('refuses to move a folder inside its own child, and writes nothing', async () => {
      const outer = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Outer'
      });
      const inner = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Inner',
        parentId: outer.id
      });

      const error = await rejection(
        app.caller.sidebarTree.moveNode({
          id: outer.id,
          parentId: inner.id,
          siblingIds: [outer.id]
        })
      );
      expect(error.message).toContain('cannot be moved inside one of its own children');

      const after = await app.caller.sidebarTree.getBySection(favorites);
      expect(after.find((n) => n.id === outer.id)?.parentId).toBeNull();
      expect(after.find((n) => n.id === inner.id)?.parentId).toBe(outer.id);
    });

    it('refuses to move a folder inside itself', async () => {
      const folder = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Solo'
      });

      const error = await rejection(
        app.caller.sidebarTree.moveNode({
          id: folder.id,
          parentId: folder.id,
          siblingIds: [folder.id]
        })
      );

      expect(error.message).toContain('cannot be moved inside itself');
      const after = await app.caller.sidebarTree.getBySection(favorites);
      expect(after.find((n) => n.id === folder.id)?.parentId).toBeNull();
    });

    it('leaves the sibling order untouched when it refuses', async () => {
      const outer = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Outer'
      });
      const inner = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Inner',
        parentId: outer.id
      });
      const other = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Other'
      });
      const before = await app.caller.sidebarTree.getBySection(favorites);

      await rejection(
        app.caller.sidebarTree.moveNode({
          id: outer.id,
          parentId: inner.id,
          // A reorder that would otherwise land: the whole write has to be refused, not half.
          siblingIds: [other.id, outer.id]
        })
      );

      const after = await app.caller.sidebarTree.getBySection(favorites);
      expect(after.map((n) => [n.id, n.sortOrder])).toEqual(before.map((n) => [n.id, n.sortOrder]));
    });
  });

  describe('reorderChildren', () => {
    it('assigns sortOrder by position in the given list', async () => {
      const a = await addFavorite('A');
      const b = await addFavorite('B');
      const c = await addFavorite('C');
      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      const byItem = (id: string) => nodes.find((n) => n.itemId === id)!.id;

      // The route went; the model method stays for MCP sidebar_node_reorder.
      await app.mcpModels.sidebarTreeModel.reorderChildren([
        byItem(c.id),
        byItem(a.id),
        byItem(b.id)
      ]);

      const after = await app.caller.sidebarTree.getBySection(favorites);
      expect(after.map((n) => n.itemId)).toEqual([c.id, a.id, b.id]);
    });

    it('accepts an empty list without touching anything', async () => {
      await addFavorite('A');
      // Compared on the fields reorder can actually write. `createdAt` is excluded on purpose:
      // the sync that CREATES a node returns the in-memory Date (millisecond precision), while
      // every later read comes back from a column drizzle stores in whole seconds, so the two
      // differ by sub-second digits for reasons that have nothing to do with reordering.
      const shape = (nodes: Awaited<ReturnType<typeof app.caller.sidebarTree.getBySection>>) =>
        nodes.map((n) => ({ id: n.id, parentId: n.parentId, sortOrder: n.sortOrder }));
      const before = shape(await app.caller.sidebarTree.getBySection(favorites));

      await app.mcpModels.sidebarTreeModel.reorderChildren([]);

      expect(shape(await app.caller.sidebarTree.getBySection(favorites))).toEqual(before);
    });
  });

  /**
   * Data written BEFORE the guard existed, or by a direct edit of the file. The guard stops new
   * cycles; it cannot un-write an old one, so what matters here is that the app degrades instead
   * of hanging, and that there is still a way out.
   */
  describe('a cycle that is already in the database', () => {
    /** Write the loop straight to SQLite — the router will not do it any more. */
    function seedCycle(): { a: string; b: string } {
      const a = 'cycle-a';
      const b = 'cycle-b';
      const now = Date.now();
      // Both rows first, then the links: the FK on `parent_id` will not accept a parent that
      // does not exist yet, which is also why no single INSERT can create the loop.
      for (const id of [a, b]) {
        app.sqlite
          .query(
            'INSERT INTO sidebar_tree_nodes (id, section, node_type, parent_id, sort_order, name, is_collapsed, created_at) VALUES (?, ?, ?, NULL, 0, ?, 0, ?)'
          )
          .run(id, 'favorites', 'folder', id, now);
      }
      app.sqlite.query('UPDATE sidebar_tree_nodes SET parent_id = ? WHERE id = ?').run(b, a);
      app.sqlite.query('UPDATE sidebar_tree_nodes SET parent_id = ? WHERE id = ?').run(a, b);
      return { a, b };
    }

    it('reads back without hanging, and reports the loop as it stands', async () => {
      const { a, b } = seedCycle();

      const nodes = await app.caller.sidebarTree.getBySection(favorites);

      expect(nodes).toHaveLength(2);
      expect(nodes.find((n) => n.id === a)?.parentId).toBe(b);
      expect(nodes.find((n) => n.id === b)?.parentId).toBe(a);
      // Nothing is reachable from a root, which is why the branch is invisible in the sidebar.
      expect(nodes.filter((n) => (n.parentId ?? null) === null)).toEqual([]);
    });

    it('does not spin when the guard walks over it', async () => {
      const { a } = seedCycle();
      const loose = await app.caller.sidebarTree.createFolder({
        section: 'favorites',
        name: 'Loose'
      });

      // The walk up from `a` never reaches `loose`, so the visited set is the only thing that
      // ends it. Whatever the verdict, this call has to return.
      await app.caller.sidebarTree.moveNode({
        id: loose.id,
        parentId: a,
        siblingIds: [loose.id]
      });

      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      expect(nodes.find((n) => n.id === loose.id)?.parentId).toBe(a);
    });

    /** `removeNode` re-parents children to the root, so deleting one link breaks the cycle. */
    it('can still be broken by removing one of the folders in it', async () => {
      const { a, b } = seedCycle();

      await app.caller.sidebarTree.removeNode({ id: b });

      const nodes = await app.caller.sidebarTree.getBySection(favorites);
      expect(nodes).toHaveLength(1);
      expect(nodes[0]!.id).toBe(a);
      expect(nodes[0]!.parentId ?? null).toBeNull();
    });
  });

  describe('every item writer keeps its node', () => {
    const stored = (section: string) =>
      app.sqlite
        .query(
          'SELECT item_id AS itemId, sort_order AS sortOrder FROM sidebar_tree_nodes WHERE section = ? AND item_id IS NOT NULL ORDER BY sort_order'
        )
        .all(section) as Array<{ itemId: string; sortOrder: number }>;

    it('a profile create stores its node: connections show in creation order whatever their IDs', async () => {
      const created: string[] = [];
      for (const name of ['e', 'd', 'c', 'b', 'a']) {
        created.push((await addConnection(app, { name, uri: 'mongodb://h' })).id);
      }

      expect(stored('connections').map((n) => n.itemId)).toEqual(created);
      const shown = (await app.caller.sidebarTree.getBySection(connections))
        .sort((x, y) => x.sortOrder - y.sortOrder)
        .map((n) => n.itemId);
      expect(shown).toEqual(created);
    });

    it('a folder created after an item shows below it', async () => {
      const first = await addConnection(app, { name: 'first', uri: 'mongodb://h' });
      const folder = await app.caller.sidebarTree.createFolder({ ...connections, name: 'Later' });

      const shown = (await app.caller.sidebarTree.getBySection(connections)).sort(
        (x, y) => x.sortOrder - y.sortOrder
      );

      expect(shown.map((n) => n.itemId ?? n.id)).toEqual([first.id, folder.id]);
    });

    it('a favorite add stores its node, and its remove deletes it', async () => {
      const fav = await addFavorite('Q1');
      expect(stored('favorites').map((n) => n.itemId)).toEqual([fav.id]);

      await app.caller.favoriteQueries.remove({ id: fav.id });

      expect(stored('favorites')).toEqual([]);
    });
  });

  describe('a move of a placeholder', () => {
    it('refuses an item that does not exist, and stores nothing', async () => {
      const error = await rejection(
        app.caller.sidebarTree.moveNode({
          id: 'item:pinned:nope',
          parentId: null,
          siblingIds: ['item:pinned:nope']
        })
      );

      expect(error.message).toContain('not found');
      expect(app.sqlite.query('SELECT count(*) AS n FROM sidebar_tree_nodes').get()).toEqual({
        n: 0
      });
    });

    it('a second move by the same placeholder, from a window that has not refreshed, stores one node', async () => {
      const id = seedConnection(app, { name: 'raw', uri: 'mongodb://h' });
      const placeholder = `item:connections:${id}`;
      const folder = await app.caller.sidebarTree.createFolder({ ...connections, name: 'F' });

      await app.caller.sidebarTree.moveNode({
        id: placeholder,
        parentId: null,
        siblingIds: [placeholder]
      });
      await app.caller.sidebarTree.moveNode({
        id: placeholder,
        parentId: folder.id,
        siblingIds: [placeholder]
      });

      const rows = app.sqlite
        .query('SELECT parent_id AS parentId FROM sidebar_tree_nodes WHERE item_id = ?')
        .all(id);
      expect(rows).toEqual([{ parentId: folder.id }]);
    });

    it('refuses a folder of another section, for a placeholder and a stored node', async () => {
      // A row with no node, as a v1 store can hold: it shows as a placeholder.
      const id = seedConnection(app, { name: 'raw', uri: 'mongodb://h' });
      const [placeholder] = await app.caller.sidebarTree.getBySection(connections);
      expect(placeholder!.id).toBe(`item:connections:${id}`);
      const other = await app.caller.sidebarTree.createFolder({ ...favorites, name: 'F' });
      const own = await app.caller.sidebarTree.createFolder({ ...connections, name: 'C' });

      for (const moved of [placeholder!.id, own.id]) {
        const error = await rejection(
          app.caller.sidebarTree.moveNode({ id: moved, parentId: other.id, siblingIds: [moved] })
        );
        expect(error.message).toContain('another section');
      }
      const nested = await rejection(
        app.caller.sidebarTree.createFolder({ ...favorites, name: 'N', parentId: own.id })
      );
      expect(nested.message).toContain('another section');
    });
  });
});
