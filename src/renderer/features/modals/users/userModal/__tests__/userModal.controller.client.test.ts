/**
 * Controller tests for the user modal.
 *
 * There is no `renderHook`, no `@testing-library` and no `vi.mock('@renderer/trpc-client')`. The
 * controller is a plain function over `ctx.deps`, so the test hands it a typed fake, and a missing
 * procedure is a compile error rather than a runtime crash.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { userQuery, usersListQuery } from '@renderer/data/queries/connections/users';
import { userModalController } from '@renderer/features/modals/users/userModal/userModal.controller';
import type { MongoUser } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

function makeDeps(overrides?: {
  createUser?: (input: unknown) => Promise<unknown>;
  changePassword?: (input: unknown) => Promise<unknown>;
  setUserRoles?: (input: unknown) => Promise<unknown>;
  updateUserProfile?: (input: unknown) => Promise<unknown>;
  capability?: unknown;
  roles?: unknown[];
  clipboardRejects?: boolean;
}) {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const written: string[] = [];
  const record = (procedure: string, impl?: (input: unknown) => Promise<unknown>) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input });
      return impl ? await impl(input) : undefined;
    }
  });

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const clipboard = {
    writeText: vi.fn(async (text: string) => {
      if (overrides?.clipboardRejects) throw new Error('denied');
      written.push(text);
    })
  };

  const deps = {
    trpc: {
      users: {
        getCapability: {
          query: async () => overrides?.capability ?? { mode: 'self-managed' }
        },
        listRoles: { query: async () => overrides?.roles ?? [] },
        createUser: record('createUser', overrides?.createUser),
        changePassword: record('changePassword', overrides?.changePassword),
        setUserRoles: record('setUserRoles', overrides?.setUserRoles),
        updateUserProfile: record('updateUserProfile', overrides?.updateUserProfile)
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    clipboard,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals, clipboard, written };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

/**
 * `users.listUsers` / `users.getUser` are olas queries, so the submit path refreshes them with a
 * direct `invalidateAll()`. They are spied rather than observed through a refetch (the
 * `AtlasApiKeysModal` precedent), because this controller subscribes neither query, so there is
 * nothing here to refetch.
 */
let invalidateUsersList: MockInstance;
let invalidateUser: MockInstance;

beforeEach(() => {
  invalidateUsersList = vi.spyOn(usersListQuery, 'invalidateAll').mockResolvedValue(undefined);
  invalidateUser = vi.spyOn(userQuery, 'invalidateAll').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const existingUser: MongoUser = {
  user: 'app_user',
  db: 'admin',
  roles: [
    { role: 'read', db: 'shop' },
    { role: 'readWrite', db: 'logs' }
  ]
} as MongoUser;

describe('userModalController — initial state', () => {
  it('create mode starts empty with authDb admin', () => {
    const { deps } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    expect(c.api.form.fields.username.value).toBe('');
    expect(c.api.form.fields.authDb.value).toBe('admin');
    expect(c.api.wantsRoles).toBe(true);
    c.dispose();
  });

  it('edit mode seeds identity and roles from the user', () => {
    const { deps } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'edit', user: existingUser, modalId: 'm1' }
    });
    expect(c.api.form.fields.username.value).toBe('app_user');
    expect(c.api.form.fields.authDb.value).toBe('admin');
    expect(c.api.roles.value).toHaveLength(2);
    c.dispose();
  });

  it('password mode does not want roles', () => {
    const { deps } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'password', user: existingUser, modalId: 'm1' }
    });
    expect(c.api.wantsRoles).toBe(false);
    c.dispose();
  });
});

describe('userModalController — canSubmit', () => {
  const make = (mode: 'create' | 'edit' | 'password') => {
    const { deps } = makeDeps();
    return createTestController(userModalController, {
      deps: deps as never,
      props: {
        connectionId: 'c1',
        mode,
        user: mode === 'create' ? undefined : existingUser,
        modalId: 'm1'
      }
    });
  };

  it('create needs a username AND a password', () => {
    const c = make('create');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.form.fields.username.set('bob');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.form.fields.password.set('pw');
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  it('create against $external needs no password', () => {
    const c = make('create');
    c.api.form.fields.username.set('bob');
    c.api.form.fields.authDb.set('$external');
    expect(c.api.canSubmit.value).toBe(true);
    c.dispose();
  });

  it('whitespace-only username does not count', () => {
    const c = make('create');
    c.api.form.fields.username.set('   ');
    c.api.form.fields.password.set('pw');
    expect(c.api.canSubmit.value).toBe(false);
    c.dispose();
  });

  it('password mode needs a password; edit mode is always submittable', () => {
    const pw = make('password');
    expect(pw.api.canSubmit.value).toBe(false);
    pw.api.form.fields.password.set('x');
    expect(pw.api.canSubmit.value).toBe(true);
    pw.dispose();

    const edit = make('edit');
    expect(edit.api.canSubmit.value).toBe(true);
    edit.dispose();
  });
});

describe('userModalController — derived state', () => {
  it('flags password characters that need percent-encoding', () => {
    const { deps } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    expect(c.api.hasSpecialChars.value).toBe(false);
    c.api.form.fields.password.set('plain123');
    expect(c.api.hasSpecialChars.value).toBe(false);
    c.api.form.fields.password.set('has@at');
    expect(c.api.hasSpecialChars.value).toBe(true);
    c.dispose();
  });

  it('generatePassword fills the field and reveals it', () => {
    const { deps } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    expect(c.api.revealPassword.value).toBe(false);
    c.api.generatePassword();
    expect(c.api.form.fields.password.value).toHaveLength(20);
    expect(c.api.revealPassword.value).toBe(true);
    c.dispose();
  });

  it('roleDiff reports added and removed roles in edit mode only', () => {
    const { deps } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'edit', user: existingUser, modalId: 'm1' }
    });
    expect(c.api.roleDiff.value).toEqual({ added: [], removed: [] });

    // drop `read@shop`, add `dbAdmin@shop`
    c.api.roles.set([
      { role: 'readWrite', db: 'logs' },
      { role: 'dbAdmin', db: 'shop' }
    ]);
    expect(c.api.roleDiff.value.added).toEqual([{ role: 'dbAdmin', db: 'shop' }]);
    expect(c.api.roleDiff.value.removed).toEqual([{ role: 'read', db: 'shop' }]);
    c.dispose();
  });

  it('roleDiff stays empty in create mode', () => {
    const { deps } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    c.api.roles.set([{ role: 'read', db: 'shop' }]);
    expect(c.api.roleDiff.value).toEqual({ added: [], removed: [] });
    c.dispose();
  });
});

describe('userModalController — submit', () => {
  it('create: calls createUser, toasts, refreshes both user reads, closes', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    c.api.form.fields.username.set('  bob  ');
    c.api.form.fields.password.set('secret');
    await c.api.submit();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.procedure).toBe('createUser');
    // username is trimmed; description/deleteAfterDate omitted on non-Atlas
    expect(calls[0]?.input).toMatchObject({
      connectionId: 'c1',
      db: 'admin',
      username: 'bob',
      password: 'secret'
    });
    expect(toast.success).toHaveBeenCalledWith('User "admin.bob" created');
    // Both the list AND the self-only single read refresh.
    expect(invalidateUsersList).toHaveBeenCalledTimes(1);
    expect(invalidateUser).toHaveBeenCalledTimes(1);
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('create: omits the password entirely for $external', async () => {
    const { deps, calls } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    c.api.form.fields.username.set('x509user');
    c.api.form.fields.authDb.set('$external');
    await c.api.submit();
    expect(calls[0]?.input).toMatchObject({ db: '$external', password: undefined });
    c.dispose();
  });

  it('password mode: only changes the password', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'password', user: existingUser, modalId: 'm1' }
    });
    c.api.form.fields.password.set('newpw');
    await c.api.submit();
    expect(calls.map((x) => x.procedure)).toEqual(['changePassword']);
    expect(toast.success).toHaveBeenCalledWith('Password changed');
    c.dispose();
  });

  it('edit: sets roles, and only changes the password when one was typed', async () => {
    const { deps, calls } = makeDeps();
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'edit', user: existingUser, modalId: 'm1' }
    });
    await c.api.submit();
    expect(calls.map((x) => x.procedure)).toEqual(['setUserRoles']);
    c.dispose();

    const second = makeDeps();
    const c2 = createTestController(userModalController, {
      deps: second.deps as never,
      props: { connectionId: 'c1', mode: 'edit', user: existingUser, modalId: 'm1' }
    });
    c2.api.form.fields.password.set('rotated');
    await c2.api.submit();
    expect(second.calls.map((x) => x.procedure)).toEqual(['setUserRoles', 'changePassword']);
    c2.dispose();
  });

  it('edit on Atlas: also pushes the profile fields', async () => {
    const { deps, calls } = makeDeps({ capability: { mode: 'atlas-managed' } });
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'edit', user: existingUser, modalId: 'm1' }
    });
    await flush(); // let the capability query resolve so isAtlas flips
    expect(c.api.isAtlas.value).toBe(true);

    c.api.form.fields.description.set('CI account');
    await c.api.submit();
    expect(calls.map((x) => x.procedure)).toEqual(['setUserRoles', 'updateUserProfile']);
    expect(calls[1]?.input).toMatchObject({ description: 'CI account' });
    c.dispose();
  });

  /**
   * Atlas SCOPES. Three behaviours, each with its own reason:
   *
   * - a row the user added and left blank is not a scope, and is dropped rather than blocking
   *   submit: an empty row is an unfinished thought, not an error to report;
   * - CREATE omits the field entirely when there is nothing to send, because Atlas reads absence
   *   as "every cluster in the project" and an empty array would say the same thing more loudly;
   * - EDIT always sends the array, INCLUDING empty, because that is the only way to clear a user's
   *   scopes: `undefined` there means "leave them alone".
   */
  it('create on Atlas: sends only the named scopes', async () => {
    const { deps, calls } = makeDeps({ capability: { mode: 'atlas-managed' } });
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    await flush();

    c.api.form.fields.username.set('bob');
    c.api.addScope();
    c.api.setScope(0, { name: '  Cluster0  ', type: 'CLUSTER' });
    c.api.addScope(); // left blank
    await c.api.submit();

    expect(calls[0]?.input).toMatchObject({
      scopes: [{ name: 'Cluster0', type: 'CLUSTER' }]
    });
    c.dispose();
  });

  it('create on Atlas: omits scopes entirely when every row is blank', async () => {
    const { deps, calls } = makeDeps({ capability: { mode: 'atlas-managed' } });
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    await flush();

    c.api.form.fields.username.set('bob');
    c.api.addScope();
    await c.api.submit();

    expect((calls[0]!.input as { scopes?: unknown }).scopes).toBeUndefined();
    c.dispose();
  });

  it('edit on Atlas: sends an EMPTY scopes array, which is how they are cleared', async () => {
    const { deps, calls } = makeDeps({ capability: { mode: 'atlas-managed' } });
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: {
        connectionId: 'c1',
        mode: 'edit',
        user: { ...existingUser, scopes: [{ name: 'Cluster0', type: 'CLUSTER' }] },
        modalId: 'm1'
      }
    });
    await flush();

    // Seeded from the user, then removed.
    expect(c.api.scopes.value).toEqual([{ name: 'Cluster0', type: 'CLUSTER' }]);
    c.api.removeScope(0);
    await c.api.submit();

    expect((calls[1]!.input as { scopes?: unknown }).scopes).toEqual([]);
    c.dispose();
  });

  it('a failing mutation toasts the error and does NOT close the modal', async () => {
    const { deps, toast, modals } = makeDeps({
      createUser: async () => {
        throw new Error('user already exists');
      }
    });
    const c = createTestController(userModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    c.api.form.fields.username.set('dupe');
    c.api.form.fields.password.set('pw');
    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('user already exists');
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateUsersList).not.toHaveBeenCalled();
    expect(invalidateUser).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('userModalController — shell command preview', () => {
  const create = (opts?: Parameters<typeof makeDeps>[0]) => {
    const h = makeDeps(opts);
    const c = createTestController(userModalController, {
      deps: h.deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    return { h, c };
  };

  it('is null until the form has a username, then tracks it live', () => {
    const { c } = create();
    expect(c.api.shellCommand.value).toBeNull();

    c.api.form.fields.username.set('  alice  ');
    // Trimmed, because that is what `submit` sends.
    expect(c.api.shellCommand.value).toContain('user: "alice"');
    expect(c.api.shellCommand.value).toContain('use admin');
  });

  it('prompts for the password only once one has been typed', () => {
    const { c } = create();
    c.api.form.fields.username.set('alice');
    expect(c.api.shellCommand.value).not.toContain('pwd');

    c.api.form.fields.password.set('hunter2');
    expect(c.api.shellCommand.value).toContain('pwd: passwordPrompt()');
    // The typed password is never in the command: that is the whole point.
    expect(c.api.shellCommand.value).not.toContain('hunter2');
  });

  it('omits the password for an $external user, who cannot have one', () => {
    const { c } = create();
    c.api.form.fields.username.set('CN=alice');
    c.api.form.fields.password.set('hunter2');
    c.api.form.fields.authDb.set('$external');
    expect(c.api.shellCommand.value).toContain('use $external');
    expect(c.api.shellCommand.value).not.toContain('pwd');
  });

  it('follows the role picker', () => {
    const { c } = create();
    c.api.form.fields.username.set('alice');
    c.api.roles.set([{ role: 'readWrite', db: 'shop' }]);
    expect(c.api.shellCommand.value).toContain('{ role: "readWrite", db: "shop" }');
  });

  it('shows nothing on an atlas-managed connection, whose fields have no shell form', async () => {
    const { c } = create({ capability: { mode: 'atlas-managed' } });
    c.api.form.fields.username.set('alice');
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(c.api.isAtlas.value).toBe(true);
    expect(c.api.shellCommand.value).toBeNull();
  });

  it('shows nothing outside create mode', () => {
    const h = makeDeps();
    for (const mode of ['edit', 'password'] as const) {
      const c = createTestController(userModalController, {
        deps: h.deps as never,
        props: { connectionId: 'c1', mode, user: existingUser, modalId: 'm1' }
      });
      expect(c.api.shellCommand.value).toBeNull();
      c.dispose();
    }
  });

  it('copies the command and reports success', async () => {
    const { h, c } = create();
    c.api.form.fields.username.set('alice');
    await c.api.copyShellCommand();
    expect(h.written).toEqual([c.api.shellCommand.value]);
    expect(h.toast.success).toHaveBeenCalledWith('Command copied to clipboard');
  });

  it('reports a clipboard failure instead of claiming success', async () => {
    const { h, c } = create({ clipboardRejects: true });
    c.api.form.fields.username.set('alice');
    await c.api.copyShellCommand();
    expect(h.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    expect(h.toast.success).not.toHaveBeenCalled();
  });

  it('does not touch the clipboard when there is no command', async () => {
    const { h, c } = create();
    await c.api.copyShellCommand();
    expect(h.clipboard.writeText).not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
  });
});
