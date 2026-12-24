import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The sidebar tools. Half of them only broadcast — a navigate or an expand is a message to the
 * renderer and leaves nothing behind — but the folder half WRITES the sidebar tree, and that
 * tree is a parent-pointer structure the renderer walks. The interesting assertions are
 * therefore about the shape it is left in, including the one shape it must never be left in.
 */
describe('MCP sidebar tools', () => {
  let app: TestApp;
  let mcp: Client;

  beforeEach(async () => {
    app = await createTestApp('mcp-sidebar-tools');
    // Destructive tools are gated by default (2026-08-24), so an ungated harness is a deliberate
    // choice: this file drives the TOOLS, and a hold window here is a 55s wait for a human who is
    // not there. `approvalFlow.integration.test.ts` owns the gate itself.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
  });

  afterEach(() => app.cleanup());

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = (await mcp.callTool({ name, arguments: args })) as {
      content: Array<{ text?: string }>;
      isError?: boolean;
    };
    return { text: result.content[0]?.text ?? '', isError: result.isError === true };
  }

  async function ok(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const { text, isError } = await call(name, args);
    if (isError) throw new Error(`Tool ${name} refused: ${text}`);
    return text;
  }

  async function json<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    return JSON.parse(await ok(name, args));
  }

  const tree = (section = 'favorites') => json('sidebar_tree_get', { section });

  // The broadcast-only half

  describe('navigation', () => {
    it('answers each navigate and expand tool', async () => {
      const connectionId = seedConnection(app, { name: 'c', uri: 'mongodb://localhost:27025' });

      expect(
        await ok('sidebar_reveal', { connectionId, dbName: 'shop', collectionName: 'o' })
      ).toBe('Navigated to collection');
      expect(await ok('sidebar_reveal', { connectionId, dbName: 'shop' })).toBe(
        'Navigated to database'
      );
      expect(await ok('sidebar_reveal', { connectionId })).toBe('Navigated to connection');
      expect(await ok('sidebar_set_expanded', { connectionId, expanded: true })).toBe(
        'Node expanded'
      );
      expect(
        await ok('sidebar_set_expanded', { connectionId, dbName: 'shop', expanded: true })
      ).toBe('Node expanded');
      expect(
        await ok('sidebar_set_expanded', {
          connectionId,
          dbName: 'shop',
          collectionName: 'o',
          expanded: true
        })
      ).toBe('Node expanded');
      expect(
        await ok('sidebar_set_expanded', { connectionId, dbName: 'shop', expanded: false })
      ).toBe('Node collapsed');
    });

    /**
     * All five look their target up. A fire-and-forget nudge only claims to have sent an event, but
     * a model reading "Navigated to collection" concludes the connection exists and keeps building
     * on it.
     */
    it('refuses a connection that does not exist, and names it', async () => {
      const unknown = 'no-such-connection-id';

      for (const [name, args] of [
        ['sidebar_reveal', { dbName: 'shop', collectionName: 'o' }],
        ['sidebar_reveal', { dbName: 'shop' }],
        ['sidebar_reveal', {}],
        ['sidebar_set_expanded', { expanded: true }],
        ['sidebar_set_expanded', { expanded: false }]
      ] as Array<[string, Record<string, unknown>]>) {
        const { text, isError } = await call(name, { connectionId: unknown, ...args });
        expect(isError).toBe(true);
        expect(text).toContain(unknown);
      }
    });

    /**
     * The check stops at the connection on purpose. A database or collection Monghoul has not
     * synced yet is a legitimate target — revealing it is what these tools are for — so validating
     * the name would refuse the ordinary case.
     */
    it('does not require the database or collection to be known', async () => {
      const connectionId = seedConnection(app, { name: 'c', uri: 'mongodb://localhost:27025' });

      expect(
        await ok('sidebar_reveal', {
          connectionId,
          dbName: 'never-synced',
          collectionName: 'nor-this'
        })
      ).toBe('Navigated to collection');
    });
  });

  describe('sidebar_set_visible', () => {
    it('persists show, hide and a plain toggle', async () => {
      expect(await ok('sidebar_set_visible', { action: 'hide' })).toBe('Sidebar hide');
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(false);

      expect(await ok('sidebar_set_visible', { action: 'show' })).toBe('Sidebar show');
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(true);

      expect(await ok('sidebar_set_visible')).toBe('Sidebar toggled');
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(false);

      await ok('sidebar_set_visible');
      expect((await app.caller.uiState.get()).sidebarVisible).toBe(true);
    });
  });

  // The tree half

  describe('folders', () => {
    it('creates a folder at the root and reads it back', async () => {
      const folder = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'Reports'
      });

      expect(folder.nodeType).toBe('folder');
      expect(folder.name).toBe('Reports');
      expect(folder.parentId).toBeNull();
      expect((await tree()).map((n: any) => n.id)).toEqual([folder.id]);
    });

    it('nests a folder inside another', async () => {
      const parent = await json('sidebar_folder_create', { section: 'favorites', name: 'Parent' });

      const child = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'Child',
        parentId: parent.id
      });

      expect(child.parentId).toBe(parent.id);
      const nodes = await tree();
      expect(nodes.find((n: any) => n.id === child.id).parentId).toBe(parent.id);
    });

    it('renames a folder', async () => {
      const folder = await json('sidebar_folder_create', { section: 'favorites', name: 'Before' });

      expect(await ok('sidebar_folder_rename', { id: folder.id, name: 'After' })).toBe(
        'Folder renamed'
      );

      expect((await tree()).find((n: any) => n.id === folder.id).name).toBe('After');
    });

    it('collapses and expands a folder', async () => {
      const folder = await json('sidebar_folder_create', { section: 'favorites', name: 'F' });

      await ok('sidebar_folder_set_collapsed', { id: folder.id, collapsed: true });
      expect((await tree()).find((n: any) => n.id === folder.id).isCollapsed).toBe(true);

      await ok('sidebar_folder_set_collapsed', { id: folder.id, collapsed: false });
      expect((await tree()).find((n: any) => n.id === folder.id).isCollapsed).toBe(false);
    });

    it('lifts a removed folder’s children to the root rather than deleting them', async () => {
      const parent = await json('sidebar_folder_create', { section: 'favorites', name: 'Parent' });
      const child = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'Child',
        parentId: parent.id
      });

      expect(await ok('sidebar_node_remove', { id: parent.id })).toBe('Node removed');

      const nodes = await tree();
      expect(nodes.map((n: any) => n.id)).toEqual([child.id]);
      expect(nodes[0].parentId).toBeNull();
    });

    it('reorders siblings', async () => {
      const a = await json('sidebar_folder_create', { section: 'favorites', name: 'A' });
      const b = await json('sidebar_folder_create', { section: 'favorites', name: 'B' });
      const c = await json('sidebar_folder_create', { section: 'favorites', name: 'C' });

      await ok('sidebar_node_reorder', { nodeIds: [c.id, a.id, b.id] });

      const nodes = (await tree()).sort((x: any, y: any) => x.sortOrder - y.sortOrder);
      expect(nodes.map((n: any) => n.name)).toEqual(['C', 'A', 'B']);
    });

    it('moves a node into a folder and orders its new siblings', async () => {
      const target = await json('sidebar_folder_create', { section: 'favorites', name: 'Target' });
      const first = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'First',
        parentId: target.id
      });
      const wanderer = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'Wanderer'
      });

      expect(
        await ok('sidebar_node_move', {
          id: wanderer.id,
          parentId: target.id,
          siblingIds: [wanderer.id, first.id]
        })
      ).toBe('Node moved and siblings reordered');

      const nodes = await tree();
      const moved = nodes.find((n: any) => n.id === wanderer.id);
      expect(moved.parentId).toBe(target.id);
      expect(moved.sortOrder).toBeLessThan(nodes.find((n: any) => n.id === first.id).sortOrder);
    });

    it('moves a node back out to the root', async () => {
      const target = await json('sidebar_folder_create', { section: 'favorites', name: 'Target' });
      const child = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'Child',
        parentId: target.id
      });

      await ok('sidebar_node_move', {
        id: child.id,
        parentId: null,
        siblingIds: [target.id, child.id]
      });

      expect((await tree()).find((n: any) => n.id === child.id).parentId).toBeNull();
    });

    /**
     * These writes were bare UPDATEs whose zero-row result nobody read, so a node id that was
     * never there came back as "Folder renamed". An assistant could not tell a write that
     * landed from one that hit nothing, and would report the change either way
     * (fixed 2026-08-19).
     */
    it('reports a node id that does not exist as an error', async () => {
      for (const [tool, args] of [
        ['sidebar_folder_rename', { id: 'nope', name: 'x' }],
        ['sidebar_folder_set_collapsed', { id: 'nope', collapsed: true }],
        ['sidebar_node_remove', { id: 'nope' }],
        ['sidebar_node_move', { id: 'nope', parentId: null, siblingIds: [] }]
      ] as Array<[string, Record<string, unknown>]>) {
        const { text, isError } = await call(tool, args);
        expect(isError).toBe(true);
        expect(text).toContain('Sidebar node nope not found');
      }
    });

    /**
     * `sidebar_node_reorder` is deliberately NOT in that list: it takes a whole sibling list,
     * and a single stale id in one — a node another window just removed — should not fail the
     * reorder of everything else.
     */
    it('ignores an unknown id inside a reorder rather than failing the whole list', async () => {
      const a = await json('sidebar_folder_create', { section: 'favorites', name: 'A' });
      const b = await json('sidebar_folder_create', { section: 'favorites', name: 'B' });

      expect(
        await ok('sidebar_node_reorder', { nodeIds: [b.id, 'nope', 'item:favorites:nope', a.id] })
      ).toBe('Nodes reordered');
      // A placeholder of an item that does not exist stores no node.
      expect(
        app.sqlite
          .query("SELECT count(*) AS n FROM sidebar_tree_nodes WHERE item_id = 'nope'")
          .get()
      ).toEqual({ n: 0 });

      const nodes = (await tree()).sort((x: any, y: any) => x.sortOrder - y.sortOrder);
      expect(nodes.map((n: any) => n.name)).toEqual(['B', 'A']);
    });

    it('lists the projected tree and writes nothing', async () => {
      // A row with no node shows as a placeholder; an orphan node is left out.
      const id = seedConnection(app, { name: 'raw', uri: 'mongodb://h' });
      app.sqlite
        .query(
          `INSERT INTO sidebar_tree_nodes (id, section, node_type, parent_id, sort_order, name, is_collapsed, item_id, created_at)
           VALUES ('orphan', 'connections', 'connection', NULL, 0, NULL, 0, 'gone', 0)`
        )
        .run();

      const listed = await tree('connections');

      expect(listed.map((n: any) => [n.id, n.itemId])).toEqual([[`item:connections:${id}`, id]]);
      expect(app.sqlite.query('SELECT id FROM sidebar_tree_nodes').all()).toEqual([
        { id: 'orphan' }
      ]);
    });

    it('keeps the three sections apart', async () => {
      await ok('sidebar_folder_create', { section: 'favorites', name: 'F' });
      await ok('sidebar_folder_create', { section: 'pinned', name: 'P' });
      await ok('sidebar_folder_create', { section: 'connections', name: 'C' });

      expect((await tree('favorites')).map((n: any) => n.name)).toEqual(['F']);
      expect((await tree('pinned')).map((n: any) => n.name)).toEqual(['P']);
      expect((await tree('connections')).map((n: any) => n.name)).toEqual(['C']);
    });

    /**
     * The cycle guard, from the client most likely to walk past a client-side one. Before
     * 2026-08-19 this move went straight through, leaving BOTH folders in the section with
     * NEITHER reachable from the root — the branch vanished from the sidebar with no way to
     * drag it back, and the renderer's own ancestor walk then spun forever over the bad data.
     */
    it('refuses to move a folder inside its own child', async () => {
      const outer = await json('sidebar_folder_create', { section: 'favorites', name: 'Outer' });
      const inner = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'Inner',
        parentId: outer.id
      });

      const { text, isError } = await call('sidebar_node_move', {
        id: outer.id,
        parentId: inner.id,
        siblingIds: [outer.id]
      });

      expect(isError).toBe(true);
      expect(text).toContain('cannot be moved inside one of its own children');
      const nodes = await tree();
      expect(nodes.find((n: any) => n.id === outer.id).parentId).toBeNull();
      expect(nodes.find((n: any) => n.id === inner.id).parentId).toBe(outer.id);
    });

    it('refuses to move a folder inside itself', async () => {
      const folder = await json('sidebar_folder_create', { section: 'favorites', name: 'Solo' });

      const { text, isError } = await call('sidebar_node_move', {
        id: folder.id,
        parentId: folder.id,
        siblingIds: [folder.id]
      });

      expect(isError).toBe(true);
      expect(text).toContain('cannot be moved inside itself');
      expect((await tree()).find((n: any) => n.id === folder.id).parentId).toBeNull();
    });

    it('refuses a move three levels deep, not just the immediate child', async () => {
      const a = await json('sidebar_folder_create', { section: 'favorites', name: 'A' });
      const b = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'B',
        parentId: a.id
      });
      const c = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'C',
        parentId: b.id
      });

      const { isError } = await call('sidebar_node_move', {
        id: a.id,
        parentId: c.id,
        siblingIds: [a.id]
      });

      expect(isError).toBe(true);
      expect((await tree()).find((n: any) => n.id === a.id).parentId).toBeNull();
    });

    it('still allows a move that does not close a loop', async () => {
      const a = await json('sidebar_folder_create', { section: 'favorites', name: 'A' });
      const b = await json('sidebar_folder_create', {
        section: 'favorites',
        name: 'B',
        parentId: a.id
      });
      const sibling = await json('sidebar_folder_create', { section: 'favorites', name: 'S' });

      await ok('sidebar_node_move', {
        id: sibling.id,
        parentId: b.id,
        siblingIds: [sibling.id]
      });

      expect((await tree()).find((n: any) => n.id === sibling.id).parentId).toBe(b.id);
    });
  });
});
