import { createTestController } from '@kontsedal/olas-core/testing';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { TLS_WEAKER_TEXT } from '@renderer/features/modals/system/connectionModal/connectionModal.tlsWeaker';
import { postgresqlFormController } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.controller';
import type { PostgresqlFormProps } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.types';
import type {
  PostgresqlProfileInput,
  PostgresqlProfileView
} from '@shared/providers/postgresql/postgresqlProfile';
import { PROFILE_CONFLICT } from '@shared/providers/providerErrors';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/**
 * The PostgreSQL form's controller: the Test's states and its fingerprint, Cancel, Save with no
 * Test, the display-only save, a stale save and its Reload, and Paste URL.
 */

const MODAL_ID = 'modal-pg';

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

const VIEW: PostgresqlProfileView = {
  id: 'pg-1',
  providerId: 'postgresql',
  availability: 'available',
  configRevision: 3,
  name: 'Analytics',
  color: null,
  config: {
    version: 1,
    host: 'db.example.com',
    port: 5432,
    database: 'sales',
    username: 'ann',
    tls: { mode: 'verify-full' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};

/** A write the case settles by hand: each call waits for its own release. */
function gated<T>() {
  const calls: { vars: unknown; resolve: (value: T) => void; reject: (error: unknown) => void }[] =
    [];
  const mutate = vi.fn(
    (vars: unknown) =>
      new Promise<T>((resolve, reject) => {
        calls.push({ vars, resolve, reject });
      })
  );
  return { mutate, calls };
}

function mount(
  props: Partial<PostgresqlFormProps> = {},
  opts: { confirm?: boolean; tree?: typeof DEFAULT_POSTGRESQL_TREE } = {}
) {
  const test = gated<unknown>();
  const create = gated<unknown>();
  const update = gated<unknown>();
  const updateDisplay = gated<unknown>();
  const getView = { current: VIEW as PostgresqlProfileView | null };
  const providerProfiles = {
    list: { query: async () => [{ id: 'other', name: 'localhost' }] },
    test,
    create,
    update,
    updateDisplay,
    get: {
      query: vi.fn(async () => {
        if (!getView.current)
          throw Object.assign(new Error('gone'), { data: { code: 'NOT_FOUND' } });
        return getView.current;
      })
    },
    forgetHostKey: { mutate: vi.fn(async () => undefined) }
  };
  const cancelTask = { mutate: vi.fn(async () => ({ stopped: true })) };
  const deps = {
    trpc: {
      providerProfiles,
      operations: { cancelTask },
      uiState: {
        getProviderState: {
          query: vi.fn(async () => ({
            tree: opts.tree ?? DEFAULT_POSTGRESQL_TREE,
            navigation: null
          }))
        },
        setProviderTree: { mutate: vi.fn(async () => undefined) }
      },
      providerCatalog: {
        listCachedResources: {
          query: vi.fn(async () => ({ providerId: 'postgresql', items: [], nextCursor: null }))
        }
      }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => opts.confirm ?? true) },
    dialog: { openFile: vi.fn(async () => '/picked/ca.crt') },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(postgresqlFormController, {
    deps: deps as never,
    props: { mode: 'add', modalId: MODAL_ID, ...props }
  });
  providerProfilesListQuery.setData(() => [{ id: 'other', name: 'localhost' }] as never);
  return { c, deps, test, create, update, updateDisplay, getView, cancelTask };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const SUCCESS = {
  providerId: 'postgresql',
  serverVersion: '18.1',
  connectionTimeMs: 12,
  database: 'postgres',
  username: 'ann'
};

describe('Test', () => {
  it('warns when an edit turns TLS off or to require while the saved password stays saved', () => {
    const { c } = mount({ mode: 'edit', profile: VIEW });
    expect(c.api.tlsWeaker.peek()).toBeNull();
    c.api.update({ tlsMode: 'require' });
    expect(c.api.tlsWeaker.peek()).toBe(TLS_WEAKER_TEXT);
    c.api.update({ savePassword: false });
    expect(c.api.tlsWeaker.peek()).toBeNull();
  });

  it('a valid draft goes to the server with its secrets; the success names the version', async () => {
    const { c, test } = mount();
    c.api.update({ username: 'ann', password: 'pw' });
    const running = c.api.testConnection();
    await flush();
    expect(c.api.testState.value.status).toBe('testing');
    expect(c.api.isLoading.value).toBe(true);
    const sent = test.calls[0]!.vars as { profile: PostgresqlProfileInput; operationId: string };
    expect(sent.profile.secrets.password).toEqual({ action: 'set', value: 'pw', persist: true });
    expect(sent.operationId).toMatch(/^[0-9a-f-]{36}$/);
    test.calls[0]!.resolve(SUCCESS);
    await running;
    expect(c.api.testState.value).toMatchObject({
      status: 'succeeded',
      serverVersion: '18.1',
      database: 'postgres'
    });
  });

  it('an invalid draft sends nothing and shows the tab of the first error', async () => {
    const { c, test } = mount();
    c.api.update({ username: 'ann', resultCap: '0' });
    await c.api.testConnection();
    expect(test.mutate).not.toHaveBeenCalled();
    expect(c.api.activeTab.value).toBe('advanced');
    expect(c.api.errors.value.resultCap).toBeDefined();
  });

  it('an edit of a tested field hides the result; an edit of another field keeps it', async () => {
    const { c, test } = mount();
    c.api.update({ username: 'ann' });
    const running = c.api.testConnection();
    await flush();
    test.calls[0]!.resolve(SUCCESS);
    await running;
    c.api.update({ resultCap: '5' });
    expect(c.api.testState.value.status).toBe('succeeded');
    c.api.update({ host: 'other' });
    expect(c.api.testState.value.status).toBe('idle');
    // Back to the tested value: the result belongs to that draft again.
    c.api.update({ host: 'localhost' });
    expect(c.api.testState.value.status).toBe('succeeded');
  });

  it('an answer for a draft the user edited while it ran never shows as current', async () => {
    const { c, test } = mount();
    c.api.update({ username: 'ann' });
    const running = c.api.testConnection();
    await flush();
    c.api.update({ database: 'other' });
    test.calls[0]!.resolve(SUCCESS);
    await running;
    expect(c.api.testState.value.status).toBe('idle');
  });

  it('a failure keeps its message for the draft it tested', async () => {
    const { c, test } = mount();
    c.api.update({ username: 'ann' });
    const running = c.api.testConnection();
    await flush();
    test.calls[0]!.reject(new Error('password authentication failed for user "ann"'));
    await running;
    expect(c.api.testState.value).toMatchObject({
      status: 'failed',
      message: 'password authentication failed for user "ann"'
    });
  });

  it('Cancel stops the server operation, keeps the draft, and a late answer changes nothing', async () => {
    const { c, test, cancelTask } = mount();
    c.api.update({ username: 'ann', password: 'pw' });
    const running = c.api.testConnection();
    await flush();
    const { operationId } = test.calls[0]!.vars as { operationId: string };
    c.api.cancelTest();
    expect(cancelTask.mutate).toHaveBeenCalledWith({ operationId }, expect.anything());
    expect(c.api.testState.value.status).toBe('cancelled');
    expect(c.api.isLoading.value).toBe(false);
    expect(c.api.draft.value.password).toBe('pw');
    test.calls[0]!.resolve(SUCCESS);
    await running;
    expect(c.api.testState.value.status).toBe('cancelled');
  });

  it('a Test in flight blocks Save and a second Test', async () => {
    const { c, test, create } = mount();
    c.api.update({ username: 'ann' });
    void c.api.testConnection();
    await flush();
    await c.api.submit();
    await c.api.testConnection();
    expect(create.mutate).not.toHaveBeenCalled();
    expect(test.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('Save', () => {
  it('a valid offline profile saves with no Test, then the sidebar reads again and the modal closes', async () => {
    const { c, deps, test, create } = mount();
    c.api.update({ username: 'ann', host: 'db.example.com' });
    const saving = c.api.submit();
    await flush();
    expect(test.mutate).not.toHaveBeenCalled();
    const input = create.calls[0]!.vars as { profile: PostgresqlProfileInput };
    expect(input.profile).toMatchObject({
      providerId: 'postgresql',
      name: 'db.example.com',
      config: { host: 'db.example.com', tls: { mode: 'verify-full' } }
    });
    create.calls[0]!.resolve({ id: 'new' });
    await saving;
    expect(invalidate).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledWith(expect.anything(), 'connections');
    expect(deps.modals.close).toHaveBeenCalledWith(MODAL_ID);
  });

  it('a NUL in the name stops the save with the form text, and an edit clears it', async () => {
    const { c, create } = mount();
    c.api.update({ username: 'ann', name: 'a\u0000b' });
    await c.api.submit();
    expect(create.mutate).not.toHaveBeenCalled();
    expect(c.api.errors.value.name).toBe('Connection name must not contain a NUL character.');
    expect(c.api.activeTab.value).toBe('general');
    c.api.update({ name: 'ab' });
    expect(c.api.errors.value.name).toBeUndefined();
  });

  it('an empty name takes the host, with a number when it is taken', async () => {
    const { c, create } = mount();
    c.api.update({ username: 'ann' });
    void c.api.submit();
    await flush();
    expect((create.calls[0]!.vars as { profile: PostgresqlProfileInput }).profile.name).toBe(
      'localhost (2)'
    );
  });

  it('an emptied name on Edit takes the host; the profile own name does not count as taken', async () => {
    const own = { ...VIEW, name: 'db.example.com/sales' };
    const { c, update } = mount({ mode: 'edit', profile: own });
    providerProfilesListQuery.setData(
      () =>
        [
          { id: 'pg-1', name: 'db.example.com/sales' },
          { id: 'other', name: 'localhost' }
        ] as never
    );
    c.api.update({ name: '', resultCap: '50' });
    void c.api.submit();
    await flush();
    expect(update.calls[0]!.vars).toMatchObject({ profile: { name: 'db.example.com/sales' } });
  });

  it('a save error shows in the form and keeps it open', async () => {
    const { c, deps, create } = mount();
    c.api.update({ username: 'ann' });
    const saving = c.api.submit();
    await flush();
    create.calls[0]!.reject(new Error('A connection named "x" already exists.'));
    await saving;
    expect(c.api.formError.value).toBe('A connection named "x" already exists.');
    expect(deps.modals.close).not.toHaveBeenCalled();
  });

  it('a name change alone keeps the revision; another change names the opened one', async () => {
    const first = mount({ mode: 'edit', profile: VIEW });
    first.c.api.update({ name: 'Renamed' });
    void first.c.api.submit();
    await flush();
    expect(first.updateDisplay.calls[0]!.vars).toEqual({
      connectionId: 'pg-1',
      name: 'Renamed',
      color: null
    });
    expect(first.update.mutate).not.toHaveBeenCalled();
    first.c.dispose();

    const second = mount({ mode: 'edit', profile: VIEW });
    second.c.api.update({ resultCap: '50' });
    void second.c.api.submit();
    await flush();
    expect(second.update.calls[0]!.vars).toMatchObject({
      connectionId: 'pg-1',
      expectedConfigRevision: 3,
      profile: { secrets: { password: { action: 'keep' } } }
    });
  });

  it('a name change after a Test that trusted a new SSH host key saves the key too', async () => {
    const offered = {
      host: 'bastion',
      port: 22,
      keyType: 'ssh-ed25519',
      sha256: `SHA256:${'k'.repeat(43)}`
    };
    const withSsh: PostgresqlProfileView = {
      ...VIEW,
      config: {
        ...VIEW.config,
        ssh: { host: 'bastion', port: 22, username: 'ops', authMethod: 'password' }
      },
      secrets: { password: 'stored', sshPassword: 'stored' }
    };
    const { c, test, update, updateDisplay } = mount({ mode: 'edit', profile: withSsh });
    const running = c.api.testConnection();
    await flush();
    test.calls[0]!.reject(
      Object.assign(new Error('The SSH host key of bastion:22 is not trusted yet.'), {
        data: { appCode: 'HOST_KEY_UNTRUSTED', hostKey: { offered, recorded: null } }
      })
    );
    await flush();
    test.calls[1]!.resolve(SUCCESS);
    await running;
    c.api.update({ name: 'Renamed' });
    void c.api.submit();
    await flush();
    expect(updateDisplay.mutate).not.toHaveBeenCalled();
    expect(update.calls[0]!.vars).toMatchObject({ trustedHostKey: offered });
  });

  it('a Trust answered after Cancel test runs no second test', async () => {
    const offered = {
      host: 'bastion',
      port: 22,
      keyType: 'ssh-ed25519',
      sha256: `SHA256:${'k'.repeat(43)}`
    };
    const { c, deps, test } = mount();
    let answer: (value: boolean) => void = () => {};
    deps.confirm.ask.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        })
    );
    c.api.update({ host: 'db.local', username: 'ann' });
    const running = c.api.testConnection();
    await flush();
    test.calls[0]!.reject(
      Object.assign(new Error('The SSH host key of bastion:22 is not trusted yet.'), {
        data: { appCode: 'HOST_KEY_UNTRUSTED', hostKey: { offered, recorded: null } }
      })
    );
    await flush();
    expect(deps.confirm.ask).toHaveBeenCalled();
    c.api.cancelTest();
    answer(true);
    await running;
    await flush();
    expect(test.mutate).toHaveBeenCalledTimes(1);
    expect(c.api.testState.peek().status).toBe('cancelled');
  });

  it('a stale save offers Reload, which keeps the user edits and names the new revision', async () => {
    const { c, update, getView } = mount({ mode: 'edit', profile: VIEW });
    c.api.update({ resultCap: '50' });
    const saving = c.api.submit();
    await flush();
    update.calls[0]!.reject({ data: { appCode: PROFILE_CONFLICT } });
    await saving;
    expect(c.api.staleSave.value).toBe(true);
    getView.current = { ...VIEW, configRevision: 5, config: { ...VIEW.config, database: 'newer' } };
    await c.api.reloadProfile();
    expect(c.api.staleSave.value).toBe(false);
    expect(c.api.draft.value).toMatchObject({ resultCap: '50', database: 'newer' });
    void c.api.submit();
    await flush();
    expect(update.calls[1]!.vars).toMatchObject({ expectedConfigRevision: 5 });
  });

  it('a Reload that finds the profile gone stops the save', async () => {
    const { c, getView } = mount({ mode: 'edit', profile: VIEW });
    getView.current = null;
    await c.api.reloadProfile();
    expect(c.api.profileDeleted.value).toBe(true);
  });
});

describe('secrets', () => {
  it('a stored password shows only its presence; Clear sends clear and Undo keeps it', async () => {
    const { c, update } = mount({ mode: 'edit', profile: VIEW });
    expect(c.api.secrets.value.password).toBe('stored');
    expect(c.api.draft.value.password).toBe('');
    c.api.clearSecret('password');
    expect(c.api.secrets.value.password).toBe('cleared');
    c.api.undoClearSecret('password');
    c.api.clearSecret('password');
    void c.api.submit();
    await flush();
    expect(
      (update.calls[0]!.vars as { profile: PostgresqlProfileInput }).profile.secrets.password
    ).toEqual({ action: 'clear' });
  });
});

describe('Paste URL', () => {
  it('Apply fills the fields, clears the box and shows the endpoint without the password', () => {
    const { c } = mount();
    c.api.openPasteUrl();
    c.api.setPasteUrl('postgresql://bob:Hunter2@db.example.com:6000/sales?sslmode=require');
    c.api.applyPasteUrl();
    expect(c.api.draft.value).toMatchObject({
      host: 'db.example.com',
      port: '6000',
      database: 'sales',
      username: 'bob',
      password: 'Hunter2',
      tlsMode: 'require'
    });
    expect(c.api.pasteUrl.value).toEqual({
      open: false,
      value: '',
      error: null,
      returnFocus: true
    });
    expect(c.api.appliedUrl.value?.summary).toBe(
      'postgresql://bob@db.example.com:6000/sales?sslmode=require'
    );
    expect(JSON.stringify(c.api.appliedUrl.value)).not.toContain('Hunter2');
  });

  it('Apply and Cancel give the focus back to Paste URL, and a tab change ends it', () => {
    const { c } = mount();
    c.api.openPasteUrl();
    expect(c.api.pasteUrl.value.returnFocus).toBe(false);
    c.api.cancelPasteUrl();
    expect(c.api.pasteUrl.value).toMatchObject({ open: false, returnFocus: true });
    // A later return to General does not move the focus.
    c.api.showTab('advanced');
    expect(c.api.activeTab.value).toBe('advanced');
    expect(c.api.pasteUrl.value.returnFocus).toBe(false);
  });

  it('a parse error shows inline and changes no field', () => {
    const { c } = mount();
    const before = c.api.draft.value;
    c.api.openPasteUrl();
    c.api.setPasteUrl('postgresql://bob:Hunter2@h?sslmode=prefer');
    c.api.applyPasteUrl();
    expect(c.api.draft.value).toBe(before);
    expect(c.api.pasteUrl.value.error).toContain('sslmode=prefer');
    expect(c.api.pasteUrl.value.error).not.toContain('Hunter2');
  });
});

describe('the shell questions', () => {
  it('a new form has no engine changes; an edit other than name or color is one', () => {
    const { c } = mount({ carry: { name: 'Kept', color: '#123456' } });
    expect(c.api.draft.value).toMatchObject({ name: 'Kept', color: '#123456' });
    c.api.update({ name: 'Other' });
    expect(c.api.hasEngineChanges()).toBe(false);
    c.api.update({ port: '6000' });
    expect(c.api.hasEngineChanges()).toBe(true);
  });

  it('Browse puts the picked CA file into the draft', async () => {
    const { c } = mount();
    await c.api.browseCaFile();
    expect(c.api.draft.value.caPath).toBe('/picked/ca.crt');
  });
});

describe('Reload, Save and Test interplay', () => {
  it('Reload ends a Test result, which read the old stored password', async () => {
    const { c, test, getView } = mount({ mode: 'edit', profile: VIEW });
    const running = c.api.testConnection();
    await flush();
    test.calls[0]!.resolve(SUCCESS);
    await running;
    expect(c.api.testState.value.status).toBe('succeeded');
    getView.current = { ...VIEW, configRevision: 4 };
    await c.api.reloadProfile();
    expect(c.api.testState.value.status).toBe('idle');
  });

  it('a pasted password ends a Clear of the password', async () => {
    const { c, update } = mount({ mode: 'edit', profile: VIEW });
    c.api.clearSecret('password');
    c.api.setPasteUrl('postgresql://ann:replacement@db.example.com/sales');
    c.api.applyPasteUrl();
    expect(c.api.secrets.value.password).toBe('stored');
    void c.api.submit();
    await flush();
    expect(update.calls[0]!.vars).toMatchObject({
      profile: { secrets: { password: { action: 'set', value: 'replacement' } } }
    });
  });

  /** Save with the profiles' and the sidebar's reads held, released in the order given. */
  async function saveReleasing(order: ('profiles' | 'sidebar')[]) {
    const gates = {
      profiles: Promise.withResolvers<void>(),
      sidebar: Promise.withResolvers<void>()
    };
    invalidate.mockImplementation(() => gates.profiles.promise);
    refresh.mockImplementation(() => gates.sidebar.promise);
    const { c, deps, create } = mount();
    c.api.update({ username: 'ann' });
    const saving = c.api.submit();
    await flush();
    create.calls[0]!.resolve({ id: 'new' });
    await flush();
    const closedAfter: boolean[] = [];
    for (const read of order) {
      gates[read].resolve();
      await flush();
      closedAfter.push(deps.modals.close.mock.calls.length > 0);
    }
    await saving;
    return closedAfter;
  }

  it('Save closes only after the profiles read again', async () => {
    expect(await saveReleasing(['sidebar', 'profiles'])).toEqual([false, true]);
  });

  it('Save closes only after the sidebar reads again', async () => {
    expect(await saveReleasing(['profiles', 'sidebar'])).toEqual([false, true]);
  });

  it('Reload keeps a Clear press', async () => {
    const { c, update, getView } = mount({ mode: 'edit', profile: VIEW });
    c.api.clearSecret('password');
    getView.current = { ...VIEW, configRevision: 5 };
    await c.api.reloadProfile();
    expect(c.api.secrets.value.password).toBe('cleared');
    void c.api.submit();
    await flush();
    expect(update.calls[0]!.vars).toMatchObject({
      expectedConfigRevision: 5,
      profile: { secrets: { password: { action: 'clear' } } }
    });
  });

  it('a Save in flight blocks a Test', async () => {
    const { c, test } = mount();
    c.api.update({ username: 'ann' });
    void c.api.submit();
    await flush();
    await c.api.testConnection();
    expect(test.mutate).not.toHaveBeenCalled();
  });

  it('Reload takes the recorded host key of the newer profile', async () => {
    const ssh = { host: 'bastion', port: 22, username: 'ops', authMethod: 'password' as const };
    const key = { keyType: 'ssh-ed25519', sha256: `SHA256:${'n'.repeat(43)}` };
    const withSsh = { ...VIEW, config: { ...VIEW.config, ssh } };
    const { c, getView } = mount({ mode: 'edit', profile: withSsh });
    expect(c.api.recordedHostKey.value).toBeNull();
    getView.current = {
      ...withSsh,
      configRevision: 4,
      config: { ...withSsh.config, ssh: { ...ssh, hostKey: key } }
    } as never;
    await c.api.reloadProfile();
    expect(c.api.recordedHostKey.value).toMatchObject(key);
  });

  it('a close while a Test runs stops the server operation', async () => {
    const { c, test, cancelTask } = mount();
    c.api.update({ username: 'ann' });
    void c.api.testConnection();
    await flush();
    const { operationId } = test.calls[0]!.vars as { operationId: string };
    c.dispose();
    expect(cancelTask.mutate).toHaveBeenCalledWith({ operationId });
  });

  it('Apply clears the field errors of the last check', async () => {
    const { c } = mount();
    c.api.update({ resultCap: '0' });
    await c.api.submit();
    expect(c.api.errors.value.username).toBeDefined();
    c.api.setPasteUrl('postgresql://ann@db.example.com/sales');
    c.api.applyPasteUrl();
    expect(c.api.errors.value).toEqual({});
  });
});

describe('the tree options', () => {
  const treeRoutes = (deps: ReturnType<typeof mount>['deps']) =>
    deps.trpc.uiState as unknown as {
      getProviderState: { query: MockInstance };
      setProviderTree: { mutate: MockInstance };
    };

  it('a new connection hides postgres whatever its own database, as MongoDB hides admin', async () => {
    const { c } = mount();
    c.api.update({ database: 'shop' });
    expect(c.api.tree.peek().filteredDatabases).toEqual(['postgres']);
    // The listing connects through postgres; the tree still hides it.
    c.api.update({ database: 'postgres' });
    expect(c.api.tree.peek().filteredDatabases).toEqual(['postgres']);
    // An edit of the list is the user's.
    c.api.updateTree({ filteredDatabases: ['archive'] });
    c.api.update({ database: 'shop' });
    expect(c.api.tree.peek().filteredDatabases).toEqual(['archive']);
    c.dispose();
  });

  it('Add writes the options for the new profile, after the profile', async () => {
    const { c, deps, create } = mount();
    c.api.update({ username: 'ann', database: 'shop' });
    c.api.updateTree({ alwaysShowSchemas: true });
    const saving = c.api.submit();
    await flush();
    const { setProviderTree } = treeRoutes(deps);
    expect(setProviderTree.mutate).not.toHaveBeenCalled();
    create.calls[0]!.resolve({ id: 'new' });
    await saving;
    expect(setProviderTree.mutate).toHaveBeenCalledWith({
      connectionId: 'new',
      tree: {
        ...DEFAULT_POSTGRESQL_TREE,
        filteredDatabases: ['postgres'],
        alwaysShowSchemas: true,
        childFilters: []
      }
    });
    expect(deps.toast.success).toHaveBeenCalled();
  });

  it('Edit reads the stored options and writes them back with a display-only save', async () => {
    const stored = {
      ...DEFAULT_POSTGRESQL_TREE,
      showSystemSchemas: true,
      filteredDatabases: ['a']
    };
    const { c, deps, updateDisplay } = mount({ mode: 'edit', profile: VIEW }, { tree: stored });
    await flush();
    expect(c.api.tree.peek()).toEqual(stored);
    c.api.update({ name: 'Renamed' });
    const saving = c.api.submit();
    await flush();
    updateDisplay.calls[0]?.resolve({ configRevision: VIEW.configRevision });
    await saving;
    expect(updateDisplay.mutate).toHaveBeenCalled();
    expect(treeRoutes(deps).setProviderTree.mutate).toHaveBeenCalledWith({
      connectionId: VIEW.id,
      tree: { ...stored, childFilters: [] }
    });
  });

  it('a failed options write keeps the profile saved, says so, and shows no success', async () => {
    const { c, deps, create } = mount();
    c.api.update({ username: 'ann', database: 'shop' });
    treeRoutes(deps).setProviderTree.mutate.mockRejectedValue(new Error('disk full'));
    const saving = c.api.submit();
    await flush();
    create.calls[0]!.resolve({ id: 'new' });
    await saving;
    expect(deps.toast.error).toHaveBeenCalledWith(
      'The connection was saved, but not its tree options',
      { detail: 'disk full' }
    );
    expect(deps.toast.success).not.toHaveBeenCalled();
    expect(deps.modals.close).toHaveBeenCalledWith(MODAL_ID);
  });
});
