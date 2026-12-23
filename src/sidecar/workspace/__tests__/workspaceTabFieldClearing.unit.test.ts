/**
 * Clearing an optional tab field, which is not the same thing as not writing it.
 *
 * `WorkspaceRepository.updateTab` takes a `Partial<Tab>` and merges it into the `data` JSON, so
 * `undefined` has to mean "this caller did not mention the field": a one-field setter would
 * otherwise wipe everything it did not name. `null` is the way to say "unset this", which the
 * toolbar's blank read-preference option needs: otherwise every following execution would still
 * ask the node the user had just deselected (`mongoKernel.ts` only skips the driver option
 * when the stored value is falsy).
 *
 * These cases pin both halves of the rule.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('clearing an optional query-tab field', () => {
  let dbPath: string;
  let model: WorkspaceModel;
  let repo: WorkspaceRepository;

  beforeEach(async () => {
    const ctx = createTestDatabase('tab-field-clearing');
    dbPath = ctx.path;
    repo = new WorkspaceRepository(ctx.db);
    model = new WorkspaceModel(repo);

    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      VALUES ('tab-1', 'query', 'Orders', 0, 'p1',
        '{"connectionId":"c1","dbName":"shop","code":"db.collection(''orders'').find()"}',
        ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('stores a read preference and clears it again', async () => {
    await model.updateTabReadPreference('tab-1', 'secondaryPreferred');
    const set = await repo.getTab('tab-1');
    expect(set?.type).toBe('query');
    expect((set as { readPreference?: string }).readPreference).toBe('secondaryPreferred');

    // The blank option in the toolbar's dropdown.
    await model.updateTabReadPreference('tab-1');
    const cleared = await repo.getTab('tab-1');
    expect((cleared as { readPreference?: string }).readPreference).toBeUndefined();
    // …and the fields nobody mentioned are still there.
    expect((cleared as { code?: string }).code).toContain('find()');
    expect((cleared as { dbName?: string }).dbName).toBe('shop');
  });

  it('leaves an unmentioned field alone — `undefined` is not a clear', async () => {
    await model.updateTabReadPreference('tab-1', 'nearest');
    await model.updateTabCode('tab-1', "db.collection('orders').countDocuments({})");

    const after = await repo.getTab('tab-1');
    expect((after as { code?: string }).code).toContain('countDocuments');
    expect((after as { readPreference?: string }).readPreference).toBe('nearest');
  });

  it('clears result fullscreen the same way', async () => {
    await model.setResultFullscreen('tab-1', 'window');
    const set = await repo.getTab('tab-1');
    expect((set as { resultFullscreen?: string }).resultFullscreen).toBe('window');

    await model.setResultFullscreen('tab-1', null);
    const cleared = await repo.getTab('tab-1');
    expect((cleared as { resultFullscreen?: string }).resultFullscreen).toBeUndefined();
  });
});
