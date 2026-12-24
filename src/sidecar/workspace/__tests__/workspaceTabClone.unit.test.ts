/**
 * What a clone carries from its source, and what it must not.
 *
 * `cloneTab` spreads the whole original, which is right for the content and wrong for the one
 * field that is a LINK rather than content: `favoriteId` names the saved favorite the source is
 * bound to, and two tabs claiming the same one would make renaming a cloned tab rename the
 * favorite its original is linked to.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { QueryTab } from '@shared/types';
import { cloneTab } from '@sidecar/workspace/tabs/tabLifecycle';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('cloneTab', () => {
  let dbPath: string;
  let repo: WorkspaceRepository;

  const source = {
    id: 'tab-1',
    type: 'query',
    title: 'Orders',
    order: 0,
    panelId: 'p1',
    connectionId: 'c1',
    dbName: 'shop',
    code: "db.collection('orders').find()",
    favoriteId: 'fav-1',
    viewType: 'tree',
    pageSize: 50
  } as unknown as QueryTab;

  beforeEach(async () => {
    const ctx = createTestDatabase('tab-clone');
    dbPath = ctx.path;
    repo = new WorkspaceRepository(ctx.db);
    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
    `);
    await repo.createTab(source);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('starts the copy unlinked from the original’s favorite', async () => {
    const clone = (await cloneTab(repo, 'tab-1')) as QueryTab;
    const stored = (await repo.getTab(clone.id)) as QueryTab | undefined;

    expect(clone.favoriteId).toBeUndefined();
    expect(stored?.favoriteId).toBeUndefined();
    // The source keeps its own link.
    expect(((await repo.getTab('tab-1')) as QueryTab | undefined)?.favoriteId).toBe('fav-1');
  });

  it('carries the content across', async () => {
    const clone = (await cloneTab(repo, 'tab-1')) as QueryTab;
    const stored = (await repo.getTab(clone.id)) as QueryTab | undefined;

    expect(stored?.code).toBe("db.collection('orders').find()");
    expect(stored?.connectionId).toBe('c1');
    expect(stored?.dbName).toBe('shop');
    expect(stored?.viewType).toBe('tree');
    expect(stored?.pageSize).toBe(50);
    expect(clone.title).toBe('Orders (copy)');
  });
});
