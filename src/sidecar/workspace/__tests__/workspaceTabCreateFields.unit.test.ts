/**
 * Creating a tab has to store every field UPDATING one can.
 *
 * `WorkspaceRepository.createTab` builds the `data` JSON by naming fields one at a time, and
 * `updateTab` merges into it from its own `dataFields` list. The two lists are hand-kept
 * duplicates, so a name missing from the create half means a tab CREATED with that field stores
 * it nowhere and only starts keeping it from the next update. That is silent data loss on the
 * paths that create a tab from an existing one (a duplicate, a restore, an MCP-created tab
 * carrying a layout).
 *
 * The case therefore creates a tab with every optional query-tab field set and reads the row
 * back, which is the shape that catches the next name to fall out of the list.
 *
 * Every value here is a VALID one for its field. `rowToTab` decodes the column
 * (`tabRowDecoder.ts`), so an off-type value is dropped by design, and a sentinel such as
 * `resultFullscreen: 'result'` would test the decoder rather than `createTab`'s field list.
 * Recognisable NUMBERS do the same job without lying about the shape.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { QueryTab } from '@shared/types';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('createTab stores the whole query tab', () => {
  let dbPath: string;
  let repo: WorkspaceRepository;

  beforeEach(() => {
    const ctx = createTestDatabase('tab-create-fields');
    dbPath = ctx.path;
    repo = new WorkspaceRepository(ctx.db);
    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('keeps the view configuration a created tab arrives with', async () => {
    const tab = {
      id: 'tab-1',
      type: 'query',
      title: 'Orders',
      order: 0,
      panelId: 'p1',
      connectionId: 'c1',
      dbName: 'shop',
      code: "db.collection('orders').find()",
      viewType: 'tree',
      pinnedColumns: ['_id'],
      tableConfig: { columnWidths: { _id: 220 } },
      treeConfig: { keyColWidth: 260 },
      previewDrawer: { open: true, width: 320 },
      editorSplitSize: 42,
      resultFullscreen: 'window',
      editorMode: 'builder',
      builderCollectionName: 'orders',
      pageSize: 50,
      mcpResultLimit: 25
    } as unknown as QueryTab;

    await repo.createTab(tab);
    const stored = (await repo.getTab('tab-1')) as QueryTab | undefined;

    expect(stored).toBeDefined();
    // The three that were being dropped…
    expect(stored?.treeConfig).toEqual({ keyColWidth: 260 });
    expect(stored?.editorSplitSize).toBe(42);
    expect(stored?.resultFullscreen).toBe('window');
    // …and the rest of the row, so a fix that swaps one omission for another is caught.
    expect(stored?.tableConfig).toEqual({ columnWidths: { _id: 220 } });
    expect(stored?.pinnedColumns).toEqual(['_id']);
    expect(stored?.previewDrawer).toEqual({ open: true, width: 320 });
    expect(stored?.editorMode).toBe('builder');
    expect(stored?.pageSize).toBe(50);
    expect(stored?.viewType).toBe('tree');
    expect(stored?.mcpResultLimit).toBe(25);
  });

  /**
   * The cap an MCP caller asked for has to survive the round trip, because the RENDERER is what
   * runs an approved query, through the ordinary user path, which never sees the tool call's
   * arguments. If the cap were dropped on the way to the tab, the run would fall back to the
   * connection cap or 1000: a caller that asked for two documents would get up to a thousand, and
   * the reply would report `resultLimit: 1000` back at it.
   */
  it('keeps an MCP result cap, and leaves it absent when none was asked for', async () => {
    const base = {
      type: 'query',
      title: 'Capped',
      order: 0,
      panelId: 'p1',
      connectionId: 'c1',
      dbName: 'shop',
      code: "db.collection('orders').find()"
    };

    await repo.createTab({ ...base, id: 'capped' } as unknown as QueryTab);
    await repo.createTab({ ...base, id: 'uncapped', mcpResultLimit: 5 } as unknown as QueryTab);

    expect(((await repo.getTab('capped')) as QueryTab | undefined)?.mcpResultLimit).toBeUndefined();
    expect(((await repo.getTab('uncapped')) as QueryTab | undefined)?.mcpResultLimit).toBe(5);
  });
});
