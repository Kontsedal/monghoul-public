/**
 * Closing a tab stops the work that tab started.
 *
 * The operations registry is keyed by operation id, so without a record of WHICH TAB an id
 * belongs to, `removeTab` has nothing to ask: a query would keep running on the sidecar after
 * its tab is gone, with a footer row titled after a closed tab and a result written back into a
 * closed row when it finished.
 *
 * Two halves are pinned together: the sidecar records the tab via `RegisterOptions.tabId` when
 * it registers a query (`queryRunCoordinator.ts`), and `removeTab` cancels by tab before it
 * soft-deletes the row.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('closing a tab cancels its operations', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  let repository: WorkspaceRepository;
  let operations: OperationsModel;

  beforeEach(() => {
    const ctx = createTestDatabase('tab-close-cancels');
    dbPath = ctx.path;
    operations = new OperationsModel();
    repository = new WorkspaceRepository(ctx.db);
    model = new WorkspaceModel(repository, operations);

    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'tab-1', ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      VALUES
        ('tab-1', 'query', 'Orders', 0, 'p1',
          '{"connectionId":"c1","dbName":"shop","code":"db.orders.find()"}',
          ${Date.now()}, ${Date.now()}),
        ('tab-2', 'query', 'Users', 1, 'p1',
          '{"connectionId":"c1","dbName":"shop","code":"db.users.find()"}',
          ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('aborts the query the closed tab was running', async () => {
    let aborted = false;
    operations.register(
      'op-1',
      () => {
        aborted = true;
      },
      { kind: 'query', title: 'Query on shop', tabId: 'tab-1', quiet: true }
    );

    await model.removeTab('tab-1');

    expect(aborted).toBe(true);
  });

  it('leaves another tab’s query running', async () => {
    let otherAborted = false;
    operations.register(
      'op-2',
      () => {
        otherAborted = true;
      },
      { kind: 'query', title: 'Query on shop', tabId: 'tab-2', quiet: true }
    );

    await model.removeTab('tab-1');

    expect(otherAborted).toBe(false);
  });

  it('closes a tab with nothing running, and one that does not exist', async () => {
    // The registry is optional wiring — six test files and `testApp.ts` build the model without
    // it — so neither an absent operation nor an absent tab may throw.
    await model.removeTab('tab-1');
    await model.removeTab('tab-1');

    const remaining = await repository.getPanelTabs('p1');
    expect(remaining.map((t) => t.id)).toEqual(['tab-2']);
  });
});
