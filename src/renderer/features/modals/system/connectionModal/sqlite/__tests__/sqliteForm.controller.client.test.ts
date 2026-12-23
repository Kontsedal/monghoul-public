import { createTestController } from '@kontsedal/olas-core/testing';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import {
  type SqliteFormProps,
  sqliteFormController
} from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.controller';
import {
  fileBaseName,
  SQLITE_FILE_MISSING,
  seedSqliteDraft,
  sqliteNameOf,
  sqliteRequestOf
} from '@renderer/features/modals/system/connectionModal/sqlite/sqliteForm.draft';
import type { SqliteProfileView } from '@shared/providers/sqlite/sqliteProfile';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/**
 * The SQLite form's controller: the file comes from the host's Open and Save dialogs and goes as a
 * grant, never a path; an edit keeps the saved file until another is chosen; Test uses its own
 * route and names a new file; the name comes from the file.
 */

const MODAL_ID = 'modal-sqlite';

let invalidate: MockInstance;
let refresh: MockInstance;
beforeEach(() => {
  invalidate = vi.spyOn(profilesQuery, 'invalidate').mockImplementation(async () => {});
  refresh = vi.spyOn(sidebarTree, 'refreshSidebarSection').mockImplementation(async () => {});
});
afterEach(() => {
  invalidate.mockRestore();
  refresh.mockRestore();
});

const VIEW: SqliteProfileView = {
  id: 'sq-1',
  providerId: 'sqlite',
  availability: 'available',
  configRevision: 3,
  name: 'Shop',
  color: null,
  config: {
    version: 1,
    path: 'C:\\data\\shop.db',
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'none', sshPassword: 'none' },
  passwordSaved: false,
  hasPassword: false,
  credentialsRequired: false
};

function mount(props: Partial<SqliteFormProps> = {}) {
  const testSqlite = vi.fn(async () => ({
    providerId: 'sqlite',
    newFile: false,
    sqliteVersion: '3.53.4',
    pageSize: 4096,
    journalMode: 'delete',
    fileBytes: 2_621_440,
    connectionTimeMs: 120
  }));
  const create = vi.fn(async () => ({ id: 'sq-new' }));
  const update = vi.fn(async () => ({ id: 'sq-1' }));
  const updateDisplay = vi.fn(async () => undefined);
  const openFileGrant = vi.fn(async () => ({ path: 'C:\\data\\orders.db', grant: 'g-open' }));
  const saveFileGrant = vi.fn(async () => ({ path: 'C:\\data\\fresh.db', grant: 'g-save' }));
  const folderAccess = vi.fn(
    async (): Promise<'granted' | 'cancelled' | 'other-folder'> => 'granted'
  );
  const deps = {
    trpc: {
      providerProfiles: {
        list: { query: async () => [] },
        testSqlite: { mutate: testSqlite },
        create: { mutate: create },
        update: { mutate: update },
        updateDisplay: { mutate: updateDisplay },
        get: { query: vi.fn(async () => VIEW) }
      },
      operations: { cancelTask: { mutate: vi.fn(async () => ({ stopped: true })) } }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    dialog: { openFileGrant, saveFileGrant, folderAccess },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(sqliteFormController, {
    deps: deps as never,
    props: { mode: 'add', modalId: MODAL_ID, ...props }
  });
  providerProfilesListQuery.setData(() => [] as never);
  return {
    c,
    deps,
    testSqlite,
    create,
    update,
    updateDisplay,
    openFileGrant,
    saveFileGrant,
    folderAccess
  };
}

describe('the SQLite form', () => {
  it('a new form has no file; Save without one shows the file error on General', async () => {
    const { c, create } = mount();
    expect(c.api.draft.peek().file).toBeNull();
    c.api.showTab('advanced');
    await c.api.submit();
    expect(create).not.toHaveBeenCalled();
    expect(c.api.errors.peek().file).toBe(SQLITE_FILE_MISSING);
    expect(c.api.activeTab.peek()).toBe('general');
  });

  it('Open file keeps the path and the grant; Save sends the grant, never the path', async () => {
    const { c, create, openFileGrant, deps } = mount();
    await c.api.openFile();
    expect(openFileGrant).toHaveBeenCalledWith('sqlite');
    expect(c.api.draft.peek().file).toEqual({
      path: 'C:\\data\\orders.db',
      grant: 'g-open',
      intent: 'open'
    });
    await c.api.submit();
    const [vars] = create.mock.calls[0] as unknown as [{ profile: Record<string, unknown> }];
    expect(vars.profile).toEqual({
      providerId: 'sqlite',
      // The name comes from the file when none is typed.
      name: 'orders',
      color: null,
      storeResultDocs: 'on',
      writeProtection: { enabled: false },
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant: 'g-open', intent: 'open' }
    });
    expect(JSON.stringify(vars)).not.toContain('orders.db');
    expect(deps.modals.close).toHaveBeenCalledWith(MODAL_ID);
  });

  it('New file asks the save dialog with the typed name and sends a create grant', async () => {
    const { c, create, saveFileGrant } = mount();
    c.api.update({ name: 'Fresh' });
    await c.api.newFile();
    expect(saveFileGrant).toHaveBeenCalledWith('sqlite', 'Fresh');
    await c.api.submit();
    const [vars] = create.mock.calls[0] as unknown as [{ profile: { file: unknown } }];
    expect(vars.profile.file).toEqual({ grant: 'g-save', intent: 'create' });
  });

  it('a cancelled dialog changes nothing', async () => {
    const { c, openFileGrant, folderAccess } = mount();
    openFileGrant.mockResolvedValueOnce(null as never);
    await c.api.openFile();
    expect(c.api.draft.peek().file).toBeNull();
    expect(folderAccess).not.toHaveBeenCalled();
  });

  // The Mac App Store build: SQLite writes `-journal`, `-wal` and `-shm` next to the file, and
  // the sandbox gives the picked file only. Every other build answers `granted` at once.
  describe('the folder of the file', () => {
    it('Open file and New file ask for the folder of the picked file', async () => {
      const { c, folderAccess } = mount();
      await c.api.openFile();
      await c.api.newFile();
      expect(folderAccess.mock.calls).toEqual([['C:\\data\\orders.db'], ['C:\\data\\fresh.db']]);
      expect(c.api.draft.peek().file).toMatchObject({ grant: 'g-save', intent: 'create' });
    });

    it('a cancelled folder dialog keeps no file and says why', async () => {
      const { c, folderAccess } = mount();
      folderAccess.mockResolvedValueOnce('cancelled');
      await c.api.openFile();
      expect(c.api.draft.peek().file).toBeNull();
      expect(c.api.errors.peek().file).toContain('needs access to the folder of the file');
    });

    it('another folder keeps no file and names the folder to allow', async () => {
      const { c, saveFileGrant, folderAccess } = mount();
      saveFileGrant.mockResolvedValueOnce({ path: '/Users/me/data/fresh.db', grant: 'g' });
      folderAccess.mockResolvedValueOnce('other-folder');
      await c.api.newFile();
      expect(c.api.draft.peek().file).toBeNull();
      expect(c.api.errors.peek().file).toBe('Allow the folder that holds the file: /Users/me/data');
    });

    it('a later pick that is allowed clears the error', async () => {
      const { c, folderAccess } = mount();
      folderAccess.mockResolvedValueOnce('cancelled');
      await c.api.openFile();
      await c.api.openFile();
      expect(c.api.draft.peek().file).toMatchObject({ grant: 'g-open', intent: 'open' });
      expect(c.api.errors.peek().file).toBeUndefined();
    });
  });

  it('Test names the version and size; a new file says the save makes it; an edit makes it stale', async () => {
    const { c, testSqlite } = mount();
    await c.api.openFile();
    await c.api.testConnection();
    expect(testSqlite).toHaveBeenCalledTimes(1);
    expect(c.api.testState.peek()).toMatchObject({
      status: 'succeeded',
      text: 'Opened: SQLite 3.53.4, 2.5 MB'
    });
    c.api.update({ accessMode: 'read-only' });
    expect(c.api.testState.peek()).toEqual({ status: 'idle' });
    testSqlite.mockResolvedValueOnce({ providerId: 'sqlite', newFile: true } as never);
    await c.api.newFile();
    await c.api.testConnection();
    expect(c.api.testState.peek()).toMatchObject({
      status: 'succeeded',
      text: 'A new database file is made when you save.'
    });
  });

  it('a failed Test shows the server words', async () => {
    const { c, testSqlite } = mount();
    testSqlite.mockRejectedValueOnce(new Error('This file is not a SQLite database.'));
    await c.api.openFile();
    await c.api.testConnection();
    expect(c.api.testState.peek()).toMatchObject({
      status: 'failed',
      message: 'This file is not a SQLite database.'
    });
  });

  it('an edit keeps the saved file (no grant); a rename alone is a display save', async () => {
    const { c, update, updateDisplay } = mount({ mode: 'edit', profile: VIEW });
    expect(c.api.draft.peek().file).toEqual({
      path: 'C:\\data\\shop.db',
      grant: null,
      intent: 'saved'
    });
    c.api.update({ name: 'Shop 2' });
    await c.api.submit();
    expect(updateDisplay).toHaveBeenCalledWith(
      { connectionId: 'sq-1', name: 'Shop 2', color: null },
      expect.anything()
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('an edit with a new setting saves the profile with file: null (keep the saved file)', async () => {
    const { c, update } = mount({ mode: 'edit', profile: VIEW });
    c.api.update({ writeProtection: true });
    await c.api.submit();
    const [vars] = update.mock.calls[0] as unknown as [
      { connectionId: string; expectedConfigRevision: number; profile: { file: unknown } }
    ];
    expect(vars.connectionId).toBe('sq-1');
    expect(vars.expectedConfigRevision).toBe(3);
    expect(vars.profile.file).toBeNull();
  });

  it('a type switch question comes only after a field other than the name and color changed', async () => {
    const { c } = mount();
    c.api.update({ name: 'Kept', color: '#ff0000' });
    expect(c.api.hasEngineChanges()).toBe(false);
    await c.api.openFile();
    expect(c.api.hasEngineChanges()).toBe(true);
    expect(c.api.carry()).toEqual({ name: 'Kept', color: '#ff0000' });
  });
});

describe('the SQLite Stage edits setting', () => {
  it('is on by default, is stored only when off, and round-trips', () => {
    const draft = seedSqliteDraft(undefined);
    expect(draft.stageEdits).toBe(true);
    expect(sqliteRequestOf(draft, 'n').config).not.toHaveProperty('stageEdits');
    const off = sqliteRequestOf({ ...draft, stageEdits: false }, 'n');
    expect(off.config.stageEdits).toBe(false);
    const view = {
      id: 's1',
      providerId: 'sqlite',
      availability: 'available',
      configRevision: 1,
      name: 'n',
      color: null,
      config: { ...off.config, path: '/x/shop.sqlite' },
      settings: { storeResultDocs: 'on', writeProtection: false }
    } as unknown as SqliteProfileView;
    expect(seedSqliteDraft(view).stageEdits).toBe(false);
  });
});

describe('the SQLite draft rules', () => {
  it('a name from the file, unique among the taken names', () => {
    const draft = {
      ...seedSqliteDraft(undefined),
      file: { path: '/x/shop.sqlite', grant: 'g', intent: 'open' as const }
    };
    expect(fileBaseName('C:\\data\\shop.db')).toBe('shop');
    expect(fileBaseName('/x/.hidden')).toBe('.hidden');
    expect(sqliteNameOf(draft, new Set())).toBe('shop');
    expect(sqliteNameOf(draft, new Set(['shop', 'shop (2)']))).toBe('shop (3)');
    expect(sqliteNameOf({ ...draft, name: ' Typed ' }, new Set(['Typed']))).toBe('Typed');
  });
});
