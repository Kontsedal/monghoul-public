/**
 * A profile delete and its tabs, on the model over a real store: the open monitor, user-management
 * and map tabs close, a detached one with its window row, their rows then go, closed ones too, and
 * query tabs and other profiles' tabs stay.
 */

import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('WorkspaceModel.closeProfileTabs', () => {
  let dbPath: string;
  let sqlite: Database;
  let model: WorkspaceModel;
  let events: { type: string; payload?: unknown }[];
  let unsubscribe: () => void;

  const now = Date.now();
  const tab = (
    id: string,
    type: string,
    panel: string | null,
    connectionId: string,
    closed = false
  ) =>
    `('${id}', '${type}', '${id}', 0, ${panel ? `'${panel}'` : 'NULL'}, '{"connectionId":"${connectionId}"}', ${closed ? Math.floor(now / 1000) - 10 : 'NULL'}, ${now}, ${now})`;
  const ids = (sql: string) =>
    (sqlite.query(sql).all() as { id: string }[]).map((r) => r.id).sort();

  beforeEach(() => {
    const ctx = createTestDatabase('profile-tabs');
    dbPath = ctx.path;
    sqlite = ctx.sqlite;
    model = new WorkspaceModel(new WorkspaceRepository(ctx.db));
    sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, 'query-1', ${now}, ${now});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES
        ${tab('query-1', 'query', 'p1', 'c1')},
        ${tab('monitor-1', 'cluster-monitor', 'p1', 'c1')},
        ${tab('map-1', 'database-map', 'p1', 'c1')},
        ${tab('users-1', 'user-management', null, 'c1')},
        ${tab('monitor-closed', 'cluster-monitor', null, 'c1', true)},
        ${tab('monitor-2', 'cluster-monitor', 'p1', 'c2')};
      INSERT INTO detached_windows (id, tab_id, bounds, created_at, updated_at)
      VALUES ('w1', 'users-1', '{"x":0,"y":0,"width":800,"height":600}', ${now}, ${now});
    `);
    events = [];
    unsubscribe = subscribe((event) => events.push(event as { type: string; payload?: unknown }));
  });

  afterEach(() => {
    unsubscribe();
    cleanupTestDatabase(dbPath);
  });

  it("closes the profile's bound tabs, removes their rows, and keeps its query tab and other profiles' tabs", async () => {
    await model.closeProfileTabs('c1');

    expect(ids('SELECT id FROM tabs')).toEqual(['monitor-2', 'query-1']);
    expect(ids('SELECT id FROM detached_windows')).toEqual([]);
    expect(ids('SELECT id FROM tabs WHERE closed_at IS NULL')).toEqual(['monitor-2', 'query-1']);
    // The detached close names its tab; the closed row that went tells the windows too.
    expect(events).toContainEqual({
      type: 'workspace:invalidate',
      payload: { closedTabId: 'users-1' }
    });
    expect(events).toContainEqual({ type: 'workspace:invalidate' });
  });

  it('sends no extra invalidate when only open tabs went', async () => {
    sqlite.exec(`DELETE FROM tabs WHERE id = 'monitor-closed'`);

    await model.closeProfileTabs('c1');

    expect(
      events.filter((e) => e.type === 'workspace:invalidate' && e.payload === undefined)
    ).toEqual([]);
  });

  it('does nothing for a profile with no tabs', async () => {
    await model.closeProfileTabs('c3');

    expect(ids('SELECT id FROM tabs')).toHaveLength(6);
    expect(events).toEqual([]);
  });
});
