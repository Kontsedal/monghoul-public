import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SidebarTreeModel } from '@sidecar/sidebar/sidebarTreeModel';
import { SidebarTreeRepository } from '@sidecar/sidebar/sidebarTreeRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * Folder-only operations, applied to a node that is not a folder.
 *
 * An ITEM node is a pointer at a connection, a saved query or a pinned collection: it has no name
 * of its own (`toolSubjects.ts` reads `name` as `null` for one) and it draws no children. So:
 *
 * - renaming one would write a name onto a node whose name must be null, with no way back: every
 *   input into `rename` requires a non-empty string, so the field could not be cleared again.
 * - nesting under one would produce a folder the sidebar can never render, because items draw no
 *   children. It would be created and counted, and invisible.
 *
 * The MCP surface is the one client that names nodes by raw id, so it is the one that can send
 * either.
 */
describe('SidebarTreeModel — folder-only writes reject a non-folder node', () => {
  let dbPath: string;
  let model: SidebarTreeModel;
  let folderId: string;
  let itemId: string;

  beforeEach(async () => {
    const ctx = createTestDatabase('sidebar-tree-node-types');
    dbPath = ctx.path;
    model = new SidebarTreeModel(new SidebarTreeRepository(ctx.db));

    folderId = (await model.createFolder('favorites', 'Reports')).id;
    // The node's item must exist: a node of nothing is never stored.
    ctx.sqlite
      .query(
        "INSERT INTO favorite_queries (id, type, name, code, sort_order, created_at, updated_at) VALUES ('fav-1', 'query', 'Q', 'x', 0, 0, 0)"
      )
      .run();
    itemId = ctx.db.transaction((tx) => model.addItemNodeIn(tx, 'favorites', 'fav-1'));
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('refuses to rename an item node, and leaves its null name alone', async () => {
    const error = await rejection(model.renameFolder(itemId, 'renaming a non-folder'));
    expect(error.message).toContain('is a favorite_query, not a folder');

    expect((await model.getById(itemId))?.name).toBeNull();
  });

  it('still renames a real folder', async () => {
    await model.renameFolder(folderId, 'Quarterly');
    expect((await model.getById(folderId))?.name).toBe('Quarterly');
  });

  it('refuses to create a folder inside an item node', async () => {
    const error = await rejection(model.createFolder('favorites', 'Nested', itemId));
    expect(error.message).toContain('not a folder');

    // The whole point: nothing was created. A folder parented to an item is unreachable.
    expect(await model.getBySection('favorites')).toHaveLength(2);
  });

  it('refuses to move a node under an item node', async () => {
    expect((await model.getById(folderId))?.parentId).toBeNull();

    const reorderError = await rejection(model.moveAndReorder(folderId, itemId, [folderId]));
    expect(reorderError.message).toContain('not a folder');
  });

  it('still nests inside a real folder, and still refuses an unknown parent', async () => {
    const nested = await model.createFolder('favorites', 'Nested', folderId);
    expect(nested.parentId).toBe(folderId);

    const error = await rejection(model.createFolder('favorites', 'Orphan', 'no-such-node'));
    expect(error.message).toContain('not found');
  });
});
