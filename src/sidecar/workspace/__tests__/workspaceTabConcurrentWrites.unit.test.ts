/**
 * Concurrent tab writes must all land: `updateTab` is serialized per tab.
 *
 * The data write is a read-modify-write of the whole `data` JSON column, and the renderer
 * batches writes: switching the builder back to the editor fires `tab.setCode` and two
 * `tab.setEditorMode` calls in one HTTP batch, which the server resolves concurrently.
 * Unserialized, the mode writes would read the row BEFORE the code write landed, merge their own
 * field into that stale copy, and the last writer would win, silently reverting the formatted
 * code on the row while the editor buffer kept it. The integration suite's `onSwitchToEditor`
 * case pins the same rule end to end over real HTTP.
 *
 * These cases pin the repository-level rule with no HTTP in the way: however many updates start
 * in the same tick, every field mentioned by any of them survives.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('concurrent updateTab writes', () => {
  let dbPath: string;
  let repo: WorkspaceRepository;

  beforeEach(async () => {
    const ctx = createTestDatabase('tab-concurrent-writes');
    dbPath = ctx.path;
    repo = new WorkspaceRepository(ctx.db);

    ctx.sqlite.exec(`
      INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
      VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      VALUES ('tab-1', 'query', 'Orders', 0, 'p1',
        '{"connectionId":"c1","dbName":"shop","code":"unformatted"}',
        ${Date.now()}, ${Date.now()});
      INSERT INTO tabs (id, type, title, "order", panel_id, data, created_at, updated_at)
      VALUES ('tab-2', 'query', 'Invoices', 1, 'p1',
        '{"connectionId":"c1","dbName":"shop","code":"other"}',
        ${Date.now()}, ${Date.now()});
    `);
  });

  afterEach(() => {
    cleanupTestDatabase(dbPath);
  });

  it('keeps every field when writes start in the same tick', async () => {
    // The exact shape the switch-to-editor batch produces: a code write followed by two
    // mode writes, none awaited before the next starts.
    await Promise.all([
      repo.updateTab('tab-1', { code: 'formatted' } as never),
      repo.updateTab('tab-1', { editorMode: 'code' } as never),
      repo.updateTab('tab-1', { editorMode: 'code' } as never)
    ]);

    const row = (await repo.getTab('tab-1')) as { code?: string; editorMode?: string };
    expect(row.code).toBe('formatted');
    expect(row.editorMode).toBe('code');
  });

  it('accumulates distinct fields from racing writers instead of keeping one', async () => {
    await Promise.all([
      repo.updateTab('tab-1', { code: 'a' } as never),
      repo.updateTab('tab-1', { viewType: 'tree' } as never),
      repo.updateTab('tab-1', { pageSize: 25 } as never)
    ]);

    const row = (await repo.getTab('tab-1')) as {
      code?: string;
      viewType?: string;
      pageSize?: number;
      dbName?: string;
    };
    expect(row.code).toBe('a');
    expect(row.viewType).toBe('tree');
    expect(row.pageSize).toBe(25);
    // …and a field nobody mentioned is still there.
    expect(row.dbName).toBe('shop');
  });

  it('serializes per tab, not globally — another tab is not queued behind', async () => {
    // Both tabs written in one tick; each keeps its own field. The chain is keyed by tab id,
    // so this is a correctness pin (no cross-tab bleed), not a throughput one.
    await Promise.all([
      repo.updateTab('tab-1', { code: 'one' } as never),
      repo.updateTab('tab-2', { code: 'two' } as never)
    ]);

    expect(((await repo.getTab('tab-1')) as { code?: string }).code).toBe('one');
    expect(((await repo.getTab('tab-2')) as { code?: string }).code).toBe('two');
  });
});
