import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDefaultWorkspace } from '@sidecar/platform/storage/defaultWorkspace';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The default workspace on a store that has no workspace row (`defaultWorkspace.ts`). The
 * `AppDatabase` constructor calls it on an existing store, outside any transaction of its own.
 */
describe('ensureDefaultWorkspace', () => {
  let opened: ReturnType<typeof createTestDatabase> | undefined;

  afterEach(() => {
    if (!opened) return;
    opened.sqlite.close();
    cleanupTestDatabase(opened.path);
    opened = undefined;
  });

  it('writes the workspace row and the panel it names', () => {
    opened = createTestDatabase('default-workspace');
    const panelId = ensureDefaultWorkspace(opened.sqlite);
    expect(panelId).not.toBeNull();
    const row = opened.sqlite.query('SELECT active_panel_id AS active FROM workspace').get() as {
      active: string;
    };
    expect(row.active).toBe(panelId!);
    expect(opened.sqlite.query('SELECT id FROM panels').all()).toEqual([{ id: panelId }]);
    expect(ensureDefaultWorkspace(opened.sqlite)).toBeNull();
  });

  it('writes no workspace row when the panel insert fails', () => {
    opened = createTestDatabase('default-workspace-fail');
    opened.sqlite.exec(
      "CREATE TRIGGER refuse_panel BEFORE INSERT ON panels BEGIN SELECT RAISE(ABORT, 'no panel'); END;"
    );
    expect(() => ensureDefaultWorkspace(opened!.sqlite)).toThrow('no panel');
    expect(opened.sqlite.query('SELECT COUNT(*) AS n FROM workspace').get()).toEqual({ n: 0 });
  });
});
