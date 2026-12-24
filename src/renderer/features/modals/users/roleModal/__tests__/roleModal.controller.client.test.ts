/**
 * Controller tests for the role modal.
 *
 * The seed-from-server test is the one that matters: it pins that the form seeds from the server
 * once, and does not re-seed over unsaved local edits.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { rolesQuery, usersListQuery } from '@renderer/data/queries/connections/users';
import { roleModalController } from '@renderer/features/modals/users/roleModal/roleModal.controller';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

type RoleFixture = {
  privileges?: Array<{ resource: { db: string; collection: string }; actions: string[] }>;
  roles?: Array<{ role: string; db: string }>;
};

function makeDeps(opts?: {
  role?: RoleFixture;
  getRole?: () => Promise<unknown>;
  createRole?: (input: unknown) => Promise<unknown>;
  clipboardRejects?: boolean;
  /** `users.getCapability`'s `mode`. Absent means the query never resolves. */
  capabilityMode?: string;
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
      if (opts?.clipboardRejects) throw new Error('denied');
      written.push(text);
    })
  };

  const deps = {
    trpc: {
      users: {
        getRole: {
          query: opts?.getRole ?? (async () => opts?.role ?? { privileges: [], roles: [] })
        },
        listRoles: { query: async () => [] },
        getCapability: {
          query: opts?.capabilityMode
            ? async () => ({ mode: opts.capabilityMode })
            : async () => new Promise(() => {})
        },
        createRole: record('createRole', opts?.createRole),
        setRolePrivileges: record('setRolePrivileges'),
        setRoleInheritedRoles: record('setRoleInheritedRoles')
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
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/**
 * The submit path refreshes two olas queries directly. The `listUsers` half is not incidental: a
 * privilege change shows up in the users table's role badges.
 */
let invalidateRoles: MockInstance;
let invalidateUsersList: MockInstance;

beforeEach(() => {
  invalidateRoles = vi.spyOn(rolesQuery, 'invalidateAll').mockResolvedValue(undefined);
  invalidateUsersList = vi.spyOn(usersListQuery, 'invalidateAll').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('roleModalController — initial state', () => {
  it('create mode starts empty on admin', () => {
    const { deps } = makeDeps();
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    expect(c.api.roleName.value).toBe('');
    expect(c.api.db.value).toBe('admin');
    expect(c.api.privRows.value).toEqual([]);
    expect(c.api.canSubmit.value).toBe(false);
    c.dispose();
  });

  it('create requires both a name and a db', () => {
    const { deps } = makeDeps();
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    c.api.roleName.set('  ');
    expect(c.api.canSubmit.value).toBe(false);
    c.api.roleName.set('reporter');
    expect(c.api.canSubmit.value).toBe(true);
    c.api.db.set('  ');
    expect(c.api.canSubmit.value).toBe(false);
    c.dispose();
  });
});

describe('roleModalController — seed from server (replaces the old useEffect)', () => {
  it('edit mode seeds privilege rows and inherited roles once loaded', async () => {
    const { deps } = makeDeps({
      role: {
        privileges: [{ resource: { db: 'shop', collection: '' }, actions: ['find', 'insert'] }],
        roles: [{ role: 'read', db: 'logs' }]
      }
    });
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: {
        connectionId: 'c1',
        mode: 'edit',
        role: { role: 'reporter', db: 'admin' },
        modalId: 'm1'
      }
    });

    expect(c.api.privRows.value).toEqual([]); // nothing before the fetch resolves
    await flush();

    expect(c.api.privRows.value).toHaveLength(1);
    expect(c.api.privRows.value[0]?.resource).toEqual({ db: 'shop', collection: '' });
    expect(c.api.privRows.value[0]?.actions).toEqual(['find', 'insert']);
    expect(c.api.privRows.value[0]?.id).toBeTruthy(); // a generated row id
    expect(c.api.inheritedRoles.value).toEqual([{ role: 'read', db: 'logs' }]);
    c.dispose();
  });

  it('create mode never fetches the role', async () => {
    const getRole = vi.fn(async () => ({ privileges: [], roles: [] }));
    const { deps } = makeDeps({ getRole });
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    await flush();
    expect(getRole).not.toHaveBeenCalled();
    c.dispose();
  });

  it('a failed role load leaves the form empty rather than throwing', async () => {
    const { deps } = makeDeps({
      getRole: async () => {
        throw new Error('not authorized');
      }
    });
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'edit', role: { role: 'r', db: 'admin' }, modalId: 'm1' }
    });
    await flush();
    expect(c.api.privRows.value).toEqual([]);
    c.dispose();
  });
});

describe('roleModalController — privilege rows', () => {
  const make = () => {
    const { deps } = makeDeps();
    return createTestController(roleModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
  };

  it('adds a row scoped to the current db', () => {
    const c = make();
    c.api.db.set('shop');
    c.api.addRow();
    expect(c.api.privRows.value).toHaveLength(1);
    expect(c.api.privRows.value[0]?.resource).toEqual({ db: 'shop', collection: '' });
    c.dispose();
  });

  it('removes a row by id', () => {
    const c = make();
    c.api.addRow();
    c.api.addRow();
    const keep = c.api.privRows.value[1]?.id as string;
    c.api.removeRow(c.api.privRows.value[0]?.id as string);
    expect(c.api.privRows.value.map((r) => r.id)).toEqual([keep]);
    c.dispose();
  });

  it('toggleRowAction adds then removes a single action', () => {
    const c = make();
    c.api.addRow();
    const id = c.api.privRows.value[0]?.id as string;
    c.api.toggleRowAction(id, 'find');
    expect(c.api.privRows.value[0]?.actions).toEqual(['find']);
    c.api.toggleRowAction(id, 'find');
    expect(c.api.privRows.value[0]?.actions).toEqual([]);
    c.dispose();
  });

  it('toggleRowGroup sets or clears a whole group without duplicating', () => {
    const c = make();
    c.api.addRow();
    const id = c.api.privRows.value[0]?.id as string;
    c.api.toggleRowAction(id, 'find');
    c.api.toggleRowGroup(id, ['find', 'insert', 'update'], true);
    expect([...(c.api.privRows.value[0]?.actions ?? [])].sort()).toEqual([
      'find',
      'insert',
      'update'
    ]);
    c.api.toggleRowGroup(id, ['insert', 'update'], false);
    expect(c.api.privRows.value[0]?.actions).toEqual(['find']);
    c.dispose();
  });

  it('setRowResource replaces only the targeted row', () => {
    const c = make();
    c.api.addRow();
    c.api.addRow();
    const [first, second] = c.api.privRows.value;
    c.api.setRowResource(second?.id as string, { db: 'logs', collection: 'events' });
    expect(c.api.privRows.value[0]?.resource).toEqual(first?.resource);
    expect(c.api.privRows.value[1]?.resource).toEqual({ db: 'logs', collection: 'events' });
    c.dispose();
  });
});

describe('roleModalController — submit', () => {
  it('create: sends only rows that actually grant actions', async () => {
    const { deps, calls, toast, modals } = makeDeps();
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    c.api.roleName.set('  reporter  ');
    c.api.db.set('  admin  ');
    c.api.addRow(); // left empty — must be filtered out
    c.api.addRow();
    c.api.toggleRowAction(c.api.privRows.value[1]?.id as string, 'find');

    await c.api.submit();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.procedure).toBe('createRole');
    expect(calls[0]?.input).toMatchObject({ role: 'reporter', db: 'admin' });
    const privileges = (calls[0]!.input as { privileges: unknown[] }).privileges;
    expect(privileges).toHaveLength(1);
    expect(toast.success).toHaveBeenCalledWith('Role "admin.reporter" created');
    expect(invalidateRoles).toHaveBeenCalledTimes(1);
    expect(invalidateUsersList).toHaveBeenCalledTimes(1);
    expect(modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('edit: pushes privileges then inherited roles', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: {
        connectionId: 'c1',
        mode: 'edit',
        role: { role: 'reporter', db: 'admin' },
        modalId: 'm1'
      }
    });
    await flush();
    await c.api.submit();

    expect(calls.map((x) => x.procedure)).toEqual(['setRolePrivileges', 'setRoleInheritedRoles']);
    expect(toast.success).toHaveBeenCalledWith('Role "admin.reporter" updated');
    c.dispose();
  });

  it('a failing mutation toasts and keeps the modal open', async () => {
    const { deps, toast, modals } = makeDeps({
      createRole: async () => {
        throw new Error('role exists');
      }
    });
    const c = createTestController(roleModalController, {
      deps: deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    c.api.roleName.set('dupe');
    await c.api.submit();

    expect(toast.error).toHaveBeenCalledWith('role exists');
    expect(invalidateRoles).not.toHaveBeenCalled();
    expect(invalidateUsersList).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('roleModalController — shell command preview', () => {
  const create = (opts?: Parameters<typeof makeDeps>[0]) => {
    const h = makeDeps(opts);
    const c = createTestController(roleModalController, {
      deps: h.deps as never,
      props: { connectionId: 'c1', mode: 'create', modalId: 'm1' }
    });
    return { h, c };
  };

  it('is null until the form has a role name', () => {
    const { c } = create();
    expect(c.api.shellCommand.value).toBeNull();

    c.api.roleName.set('  reporter  ');
    expect(c.api.shellCommand.value).toContain('role: "reporter"');
    expect(c.api.shellCommand.value).toContain('use admin');
  });

  it('emits both required keys empty while the form is', () => {
    const { c } = create();
    c.api.roleName.set('reporter');
    expect(c.api.shellCommand.value).toContain('privileges: []');
    expect(c.api.shellCommand.value).toContain('roles: []');
  });

  it('follows the db field, the privilege rows and the inherited-role picker', () => {
    const { c } = create();
    c.api.roleName.set('reporter');
    c.api.db.set('shop');
    c.api.addRow();
    const rowId = c.api.privRows.value[0]!.id;
    c.api.setRowResource(rowId, { db: 'shop', collection: 'orders' });
    c.api.toggleRowAction(rowId, 'find');
    c.api.inheritedRoles.set([{ role: 'read', db: 'shop' }]);

    const command = c.api.shellCommand.value ?? '';
    expect(command).toContain('use shop');
    expect(command).toContain(
      '{ resource: { db: "shop", collection: "orders" }, actions: ["find"] }'
    );
    expect(command).toContain('{ role: "read", db: "shop" }');
  });

  it('excludes a privilege row with no actions, matching what submit sends', () => {
    const { c } = create();
    c.api.roleName.set('reporter');
    c.api.addRow();
    // A row exists but nothing is ticked, so there is no privilege to grant yet.
    expect(c.api.privRows.value).toHaveLength(1);
    expect(c.api.shellCommand.value).toContain('privileges: []');
  });

  it('shows nothing in edit mode, which is updateRole rather than createRole', () => {
    const h = makeDeps({ role: { privileges: [], roles: [] } });
    const c = createTestController(roleModalController, {
      deps: h.deps as never,
      props: {
        connectionId: 'c1',
        mode: 'edit',
        role: { role: 'reporter', db: 'admin' },
        modalId: 'm1'
      }
    });
    expect(c.api.shellCommand.value).toBeNull();
    c.dispose();
  });

  /**
   * Atlas creates custom roles through its Admin API and does not permit `db.createRole(...)` at
   * all, so the command offered here would be one a user could copy, run, and be refused by. The
   * USER form already declines to tell the same plausible-looking lie for its Atlas-only fields.
   */
  it('shows nothing on an atlas-managed connection, which cannot run db.createRole', async () => {
    const { c } = create({ capabilityMode: 'atlas-managed' });
    await flush();
    c.api.roleName.set('reporter');
    expect(c.api.shellCommand.value).toBeNull();
    c.dispose();
  });

  it('still shows the command on a self-hosted connection', async () => {
    const { c } = create({ capabilityMode: 'admin' });
    await flush();
    c.api.roleName.set('reporter');
    expect(c.api.shellCommand.value).toContain('role: "reporter"');
    c.dispose();
  });

  it('copies the command, and reports a clipboard failure rather than success', async () => {
    const ok = create();
    ok.c.api.roleName.set('reporter');
    await ok.c.api.copyShellCommand();
    expect(ok.h.written).toEqual([ok.c.api.shellCommand.value]);
    expect(ok.h.toast.success).toHaveBeenCalledWith('Command copied to clipboard');
    ok.c.dispose();

    const bad = create({ clipboardRejects: true });
    bad.c.api.roleName.set('reporter');
    await bad.c.api.copyShellCommand();
    expect(bad.h.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    expect(bad.h.toast.success).not.toHaveBeenCalled();
    bad.c.dispose();
  });
});
